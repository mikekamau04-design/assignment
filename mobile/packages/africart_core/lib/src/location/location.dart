import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';

import '../auth/auth_controller.dart';
import '../api/api_client.dart';
import '../models/account.dart';
import '../models/catalog.dart';
import '../theme/africart_theme.dart';

enum LocationProblem { serviceOff, denied, deniedForever }

class LocationUnavailable implements Exception {
  const LocationUnavailable(this.problem);
  final LocationProblem problem;

  String get message => switch (problem) {
    LocationProblem.serviceOff => 'Location is switched off on this phone. Turn it on and try again.',
    LocationProblem.denied => 'AfriCart was not allowed to use your location.',
    LocationProblem.deniedForever => 'Location access is blocked for AfriCart. Allow it in the phone settings.',
  };
}

/// Asks the OS for the current position. Call this only after [explainLocation]:
/// the operating system's prompt must never come first (spec Section 32).
Future<GeoPoint> currentPosition() async {
  if (!await Geolocator.isLocationServiceEnabled()) throw const LocationUnavailable(LocationProblem.serviceOff);
  var permission = await Geolocator.checkPermission();
  if (permission == LocationPermission.denied) permission = await Geolocator.requestPermission();
  if (permission == LocationPermission.denied) throw const LocationUnavailable(LocationProblem.denied);
  if (permission == LocationPermission.deniedForever) throw const LocationUnavailable(LocationProblem.deniedForever);
  final p = await Geolocator.getCurrentPosition(
    locationSettings: const LocationSettings(accuracy: LocationAccuracy.high, timeLimit: Duration(seconds: 20)),
  );
  return GeoPoint(p.latitude, p.longitude);
}

/// Explains why the app wants the location, BEFORE the phone asks. Returns true to go ahead.
Future<bool> explainLocation(BuildContext context, {required String title, required String message}) async {
  final ok = await showModalBottomSheet<bool>(
    context: context,
    showDragHandle: true,
    // As tall as the explanation needs (a sheet is otherwise capped at about half the screen),
    // and scrollable on small phones or with large text, so "Continue" is always reachable.
    isScrollControlled: true,
    builder: (c) => SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(24, 0, 24, 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.location_on_rounded, size: 48, color: AfriCartColors.brand),
            Gap.m,
            Text(title, style: Theme.of(c).textTheme.titleLarge, textAlign: TextAlign.center),
            Gap.s,
            Text(message, textAlign: TextAlign.center),
            Gap.l,
            FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('Continue')),
            TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Not now')),
          ],
        ),
      ),
    ),
  );
  return ok ?? false;
}

/// Counties and sub-counties (Kenya only).
final countiesProvider = FutureProvider<List<County>>((ref) async {
  final res = await ref.watch(apiClientProvider).get('/locations/counties');
  return res.list.map(County.fromJson).toList()..sort((a, b) => a.name.compareTo(b.name));
});

final subCountiesProvider = FutureProvider.autoDispose.family<List<County>, int>((ref, countyId) async {
  final res = await ref.watch(apiClientProvider).get('/locations/counties/$countyId/sub-counties');
  return res.list.map(County.fromJson).toList()..sort((a, b) => a.name.compareTo(b.name));
});

/// Checks a point is in Kenya and in service, and which county it is in.
Future<({bool inServiceArea, IdName? county})> resolvePoint(ApiClient api, GeoPoint p) async {
  final r = (await api.post('/locations/resolve', {'lat': p.lat, 'lng': p.lng})).json;
  return (inServiceArea: r['inServiceArea'] == true, county: IdName.fromJson(r['county']));
}
