import 'dart:async';

import 'package:africart_core/africart_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';

import 'rider.dart';

/// One GPS reading.
class Fix {
  const Fix(this.point, this.at, {this.heading, this.speed, this.accuracy});
  final GeoPoint point;
  final DateTime at;
  final double? heading;
  final double? speed;
  final double? accuracy;

  /// The API's point format. Values the phone does not know (reported as negative) are left out.
  Json toJson() => {
    'lat': point.lat,
    'lng': point.lng,
    'recordedAt': at.toUtc().toIso8601String(),
    if (heading != null && heading! >= 0 && heading! < 360) 'heading': heading,
    if (speed != null && speed! >= 0 && speed! <= 80) 'speed': speed,
    if (accuracy != null && accuracy! >= 0 && accuracy! <= 10000) 'accuracy': accuracy,
  };
}

/// Where positions come from: the phone's GPS (replaced in tests).
abstract class PositionSource {
  /// Whether the app may already use the location (no prompt is shown).
  Future<bool> hasPermission();

  /// One reading. May show the operating system's prompt: explain first ([explainLocation]).
  Future<Fix> current();

  /// Readings while the rider is online. Ends when the subscription is cancelled.
  Stream<Fix> watch();
}

class GpsPositionSource implements PositionSource {
  @override
  Future<bool> hasPermission() async {
    if (!await Geolocator.isLocationServiceEnabled()) return false;
    final p = await Geolocator.checkPermission();
    return p == LocationPermission.whileInUse || p == LocationPermission.always;
  }

  @override
  Future<Fix> current() async {
    final p = await currentPosition(); // asks for permission if needed
    return Fix(p, DateTime.now());
  }

  @override
  Stream<Fix> watch() =>
      Geolocator.getPositionStream(locationSettings: _settings())
          .map((p) => Fix(GeoPoint(p.latitude, p.longitude), p.timestamp, heading: p.heading, speed: p.speed, accuracy: p.accuracy));

  /// Keeps reporting while the phone is in a pocket, but only while the rider is online:
  /// Android shows a permanent notification for as long as it runs; iPhones show the blue
  /// location indicator. Going offline stops it.
  LocationSettings _settings() {
    if (kIsWeb) return const LocationSettings(accuracy: LocationAccuracy.high);
    return switch (defaultTargetPlatform) {
      TargetPlatform.android => AndroidSettings(
        accuracy: LocationAccuracy.high,
        intervalDuration: const Duration(seconds: 10),
        foregroundNotificationConfig: const ForegroundNotificationConfig(
          notificationTitle: 'You are online',
          notificationText: 'AfriCart Rider is sharing your location. Go offline in the app to stop.',
          notificationChannelName: 'Location while online',
          enableWakeLock: true,
          setOngoing: true,
        ),
      ),
      TargetPlatform.iOS => AppleSettings(
        accuracy: LocationAccuracy.high,
        activityType: ActivityType.automotiveNavigation,
        pauseLocationUpdatesAutomatically: false,
        allowBackgroundLocationUpdates: true,
        showBackgroundLocationIndicator: true,
      ),
      _ => const LocationSettings(accuracy: LocationAccuracy.high),
    };
  }
}

final positionSourceProvider = Provider<PositionSource>((ref) => GpsPositionSource());

/// What the location sharing is doing, for the dashboard.
class SharingState {
  const SharingState({this.active = false, this.everySeconds, this.lastSentAt, this.lastPoint, this.problem});
  final bool active;
  final int? everySeconds;
  final DateTime? lastSentAt;

  /// Where the rider was last sent from (shown on the rider's own delivery map).
  final GeoPoint? lastPoint;

  /// Why sharing is paused while the rider is online (location off or not allowed).
  final String? problem;
}

/// Sends the rider's position while online: every 60 s waiting for requests, every 15 s on a
/// delivery (the API says which in `reportEverySeconds`). Offline, nothing is read or sent.
/// Points that could not be sent (no network) are kept and sent together later, up to 20.
class LocationReporter extends Notifier<SharingState> {
  static const _maxBatch = 20; // the API's limit per request
  static const _maxAge = Duration(minutes: 9); // the API drops points older than 10 minutes

  StreamSubscription<Fix>? _sub;
  Timer? _timer;
  Fix? _latest;
  final _unsent = <Fix>[];
  bool _sending = false;

  @override
  SharingState build() {
    ref.onDispose(_stop);
    ref.listen(riderProvider, (_, next) {
      final rider = next.value;
      if (rider != null && rider.isOnline) {
        unawaited(_start(rider.reportEverySeconds ?? (rider.onDelivery ? 15 : 60)));
      } else if (next.hasValue) {
        _stop();
        state = const SharingState();
      }
    }, fireImmediately: true);
    return const SharingState();
  }

  Future<void> _start(int everySeconds) async {
    final source = ref.read(positionSourceProvider);
    if (!await source.hasPermission()) {
      _stop();
      state = const SharingState(problem: 'Location is off or not allowed, so you will not get delivery requests. Tap to allow.');
      return;
    }
    _sub ??= source.watch().listen(
      (f) => _latest = f,
      onError: (Object e) {
        state = SharingState(
          active: false,
          everySeconds: everySeconds,
          problem: e is LocationUnavailable ? e.message : 'Cannot read your location.',
        );
      },
    );
    if (_timer == null || state.everySeconds != everySeconds) {
      _timer?.cancel();
      _timer = Timer.periodic(Duration(seconds: everySeconds), (_) => unawaited(sendNow()));
    }
    state = SharingState(active: true, everySeconds: everySeconds, lastSentAt: state.lastSentAt, lastPoint: state.lastPoint);
    unawaited(sendNow());
  }

  void _stop() {
    unawaited(_sub?.cancel());
    _sub = null;
    _timer?.cancel();
    _timer = null;
    _latest = null;
    _unsent.clear();
  }

  /// Sends the newest reading now (also used right after accepting a delivery).
  Future<void> sendNow() async {
    if (_sending || _sub == null) return;
    _sending = true;
    try {
      var fix = _latest;
      // Standing still, some phones send no new reading: take a fresh one so the API knows we're here.
      final every = Duration(seconds: state.everySeconds ?? 60);
      if (fix == null || DateTime.now().difference(fix.at) > every * 2) {
        fix = await ref.read(positionSourceProvider).current().timeout(const Duration(seconds: 20));
        _latest = fix;
      }
      if (_unsent.isEmpty || _unsent.last.at != fix.at) _unsent.add(fix);
      _unsent.removeWhere((f) => DateTime.now().difference(f.at) > _maxAge);
      while (_unsent.length > _maxBatch) {
        _unsent.removeAt(0);
      }
      final res = await ref.read(apiClientProvider).post('/riders/me/location', {
        'points': [for (final f in _unsent) f.toJson()],
      });
      _unsent.clear();
      final next = asIntOrNull(res.json['reportEverySeconds']);
      state = SharingState(active: true, everySeconds: state.everySeconds, lastSentAt: DateTime.now(), lastPoint: fix.point);
      if (next != null && next != state.everySeconds) await _start(next);
    } on ApiException catch (e) {
      if (e.errorCode == 'RIDER_OFFLINE') {
        // The API has us offline (e.g. an admin, or another phone): show the real state.
        _stop();
        ref.invalidate(riderProvider);
      } else if (e.isClientError) {
        _unsent.clear(); // refused points will never be accepted; keep only new ones
      }
      // Network problems: the points stay queued for the next try.
    } on LocationUnavailable catch (e) {
      state = SharingState(active: false, everySeconds: state.everySeconds, lastSentAt: state.lastSentAt, problem: e.message);
    } on TimeoutException {
      // No GPS reading this time; try again on the next tick.
    } finally {
      _sending = false;
    }
  }

  /// After the rider allowed the location (from the dashboard's problem banner).
  void retry() => ref.invalidate(riderProvider);
}

final locationReporterProvider = NotifierProvider<LocationReporter, SharingState>(LocationReporter.new);
