import 'dart:async';

import 'package:africart_core/africart_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'location_reporter.dart';
import 'models.dart';

/// The rider's account, vehicle, verification and online state.
final riderProvider = AsyncNotifierProvider<RiderController, RiderProfile>(RiderController.new);

class RiderController extends AsyncNotifier<RiderProfile> {
  ApiClient get _api => ref.read(apiClientProvider);

  @override
  Future<RiderProfile> build() async {
    // Verification, suspension and admin assignments arrive as notifications: reload then.
    final sub = ref.watch(liveClientProvider).notifications.listen((n) {
      if (n.type.startsWith('RIDER_') || n.type.startsWith('DELIVERY_') || n.type.startsWith('ACCOUNT_')) ref.invalidateSelf();
    });
    ref.onDispose(sub.cancel);
    return RiderProfile.fromJson((await ref.watch(apiClientProvider).get('/riders/me')).data);
  }

  /// Goes online at the current position. The caller explains the location use first.
  Future<String?> goOnline() async {
    final fix = await ref.read(positionSourceProvider).current();
    final res = await _api.post('/riders/me/online', {
      'lat': fix.point.lat,
      'lng': fix.point.lng,
      'recordedAt': fix.at.toUtc().toIso8601String(),
    });
    state = AsyncData(RiderProfile.fromJson(res.data));
    return res.message;
  }

  /// Stops delivery requests and location sharing. Refused while on a delivery.
  Future<String?> goOffline() async {
    final res = await _api.post('/riders/me/offline', const {});
    state = AsyncData(RiderProfile.fromJson(res.data));
    return res.message;
  }

  Future<String?> updateVehicle({String? make, String? color}) async {
    final res = await _api.patch('/riders/me/vehicle', {'vehicleMake': ?make, 'vehicleColor': ?color});
    state = AsyncData(RiderProfile.fromJson(res.data));
    return res.message;
  }

  /// New documents (after a rejection, or a renewed licence/insurance).
  Future<String?> sendDocuments(Map<String, Upload> files) async {
    final res = await _api.upload(
      'POST',
      '/riders/me/documents',
      files: {
        for (final e in files.entries) e.key: [(e.value.bytes, e.value.name)],
      },
    );
    ref.invalidateSelf();
    return res.message;
  }
}

/// Rider registration: account, vehicle, area and documents in one multipart request.
Future<Json> registerRider(ApiClient api, {required Map<String, String> fields, required Map<String, Upload> files}) async {
  final res = await api.upload(
    'POST',
    '/auth/register/rider',
    fields: {...fields, 'acceptTerms': 'true', 'locationConsent': 'true'},
    files: {
      for (final e in files.entries) e.key: [(e.value.bytes, e.value.name)],
    },
  );
  return res.json;
}

// ---- Delivery requests ------------------------------------------------------------------

/// The request waiting for this rider's answer, if any. A new one arrives as a live
/// notification; while online the app also checks every 15 s in case one was missed.
final offerProvider = FutureProvider.autoDispose<DeliveryOffer?>((ref) async {
  final live = ref.watch(liveClientProvider).notifications.listen((n) {
    if (n.type == 'DELIVERY_OFFER') ref.invalidateSelf();
  });
  final poll = Timer(const Duration(seconds: 15), ref.invalidateSelf);
  ref.onDispose(() {
    unawaited(live.cancel());
    poll.cancel();
  });
  final data = (await ref.watch(apiClientProvider).get('/deliveries/offer')).data;
  return data == null ? null : DeliveryOffer.fromJson(asJson(data));
});

// ---- The current delivery -----------------------------------------------------------------

/// Refreshed when a shop marks its part ready, an admin reassigns, or the order changes.
final currentDeliveryProvider = FutureProvider.autoDispose<Delivery?>((ref) async {
  final live = ref.watch(liveClientProvider);
  final subs = [live.notifications.listen((_) => ref.invalidateSelf()), live.orderStatus.listen((_) => ref.invalidateSelf())];
  ref.onDispose(() {
    for (final s in subs) {
      unawaited(s.cancel());
    }
  });
  final data = (await ref.watch(apiClientProvider).get('/deliveries/current')).data;
  final delivery = data == null ? null : Delivery.fromJson(asJson(data));
  // Waiting at a shop: also check every 20 s, in case a live update was missed (bad network).
  if (delivery != null && delivery.waitingForShop) {
    final t = Timer(const Duration(seconds: 20), ref.invalidateSelf);
    ref.onDispose(t.cancel);
  }
  return delivery;
});

/// Joins the current order's live updates while there is one (watch this from screens that show it).
final followDeliveryProvider = Provider.autoDispose<void>((ref) {
  final live = ref.watch(liveClientProvider);
  String? following;
  ref.listen(currentDeliveryProvider.select((d) => d.value?.orderId), (_, orderId) {
    if (orderId == following) return;
    if (following != null) live.unwatchOrder(following!);
    following = orderId;
    if (orderId != null) live.watchOrder(orderId);
  }, fireImmediately: true);
  ref.onDispose(() {
    if (following != null) live.unwatchOrder(following!);
  });
});

/// Every step of a delivery, in order: accept, (head to the shop), arrived, pickup code at
/// each shop, depart, arrived, the customer's PIN. The API enforces the order; the app
/// only offers the next step.
class DeliveryActions {
  DeliveryActions(this.ref);
  final Ref ref;
  ApiClient get _api => ref.read(apiClientProvider);

  void _changed({bool availability = false}) {
    ref.invalidate(currentDeliveryProvider);
    ref.invalidate(offerProvider);
    if (availability) ref.invalidate(riderProvider);
  }

  Future<String?> accept(String offerId) async {
    final res = await _api.post('/deliveries/offers/$offerId/accept', const {});
    _changed(availability: true);
    unawaited(ref.read(locationReporterProvider.notifier).sendNow()); // the customer can see us from now on
    return res.message;
  }

  Future<void> decline(String offerId, {String? reason}) async {
    await _api.post('/deliveries/offers/$offerId/decline', {if (reason != null && reason.isNotEmpty) 'reason': reason});
    _changed();
  }

  Future<String?> _step(String path, [Json body = const {}]) async {
    final res = await _api.post(path, body);
    _changed();
    return res.message;
  }

  Future<String?> start(String deliveryId) => _step('/deliveries/$deliveryId/start');

  Future<String?> arrived(String deliveryId, String stopId) => _step('/deliveries/$deliveryId/stops/$stopId/arrived');

  /// The shop's 4-digit code, given by the shop when handing over its part.
  Future<String?> pickedUp(String deliveryId, String stopId, String code) =>
      _step('/deliveries/$deliveryId/stops/$stopId/picked-up', {'pickupCode': code});

  Future<String?> depart(String deliveryId) => _step('/deliveries/$deliveryId/depart');

  /// The customer's 4-digit PIN (shown in their app) proves the hand-over.
  Future<String?> complete(String deliveryId, String pin) async {
    final res = await _api.post('/deliveries/$deliveryId/complete', {'pin': pin});
    _changed(availability: true);
    ref.invalidate(walletProvider);
    ref.invalidate(historyProvider);
    return res.message;
  }

  /// Could not hand over (customer unreachable, refused, unsafe). Support takes it from here.
  Future<String?> fail(String deliveryId, String reason) async {
    final res = await _api.post('/deliveries/$deliveryId/fail', {'reason': reason});
    _changed(availability: true);
    ref.invalidate(historyProvider);
    return res.message;
  }

  /// Gives the delivery back before reaching the first shop; it is offered to another rider.
  Future<String?> handBack(String deliveryId, String reason) async {
    final res = await _api.post('/deliveries/$deliveryId/withdraw', {'reason': reason});
    _changed(availability: true);
    return res.message;
  }
}

final deliveryActionsProvider = Provider<DeliveryActions>(DeliveryActions.new);

// ---- History -------------------------------------------------------------------------------

final historyProvider = FutureProvider.autoDispose<List<PastDelivery>>((ref) async {
  final res = await ref.watch(apiClientProvider).get('/deliveries/history', query: {'limit': 50});
  return res.list.map(PastDelivery.fromJson).toList();
});
