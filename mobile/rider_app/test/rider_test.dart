import 'dart:async';

import 'package:africart_core/africart_core.dart';
import 'package:africart_core/testing.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rider_app/data/location_reporter.dart';
import 'package:rider_app/main.dart';

const riderUser = {
  'id': 'u3',
  'fullName': 'Otieno Ouma',
  'email': 'otieno@example.com',
  'phone': '+254720920123',
  'emailVerified': true,
  'phoneVerified': false,
  'status': 'ACTIVE',
  'roles': ['RIDER'],
};

Map<String, Object?> riderJson({String status = 'ACTIVE', String availability = 'OFFLINE', String? rejectionReason}) => {
  'status': status,
  'availability': availability,
  'rejectionReason': rejectionReason,
  'photoUrl': null,
  'vehicle': {'type': 'MOTORBIKE', 'plateNumber': 'KMXY 123Q', 'make': 'Boxer', 'color': 'Blue', 'drivingLicenceNo': 'DL123456'},
  'county': {'id': 47, 'name': 'Nairobi'},
  'rating': {'average': 4.8, 'count': 31},
  'locationSharing': {
    'active': availability != 'OFFLINE',
    'reportEverySeconds': switch (availability) {
      'ON_DELIVERY' => 15,
      'ONLINE' => 60,
      _ => null,
    },
  },
  'documents': [],
};

Map<String, Object?> offerJson() => {
  'offerId': 'of1',
  'deliveryId': 'd1',
  'orderNumber': 'AFC-2610-RIDE01',
  'expiresAt': DateTime.now().toUtc().add(const Duration(minutes: 5)).toIso8601String(),
  'pickups': ['Mama Njeri Groceries', 'Kamau Electronics'],
  'dropoffArea': 'Westlands, Nairobi',
  'routeKm': 3.2,
  'distanceToFirstPickupKm': 0.4,
  'earningCents': 19600,
};

/// A delivery with two shops. [collected] = how many shops are done; [status] the delivery status.
Map<String, Object?> deliveryJson({String status = 'EN_ROUTE_TO_PICKUP', int collected = 0, bool arrivedFirst = false, bool ready = true}) {
  final revealed = collected >= 2;
  return {
    'deliveryId': 'd1',
    'orderNumber': 'AFC-2610-RIDE01',
    'status': status,
    'routeKm': 3.2,
    'earningCents': 19600,
    'stops': [
      {
        'stopId': 's1',
        'sequence': 1,
        'type': 'PICKUP',
        'status': collected >= 1 ? 'COMPLETED' : (arrivedFirst ? 'ARRIVED' : 'PENDING'),
        'shop': {'name': 'Mama Njeri Groceries', 'address': 'Westlands Market, stall 12', 'phone': '+254711223344'},
        'location': {'lat': -1.2676, 'lng': 36.8108},
        'shopReady': ready,
        'items': [
          {'name': 'Tomatoes 1kg', 'quantity': 2},
        ],
      },
      {
        'stopId': 's2',
        'sequence': 2,
        'type': 'PICKUP',
        'status': collected >= 2 ? 'COMPLETED' : 'PENDING',
        'shop': {'name': 'Kamau Electronics', 'address': 'Moi Avenue', 'phone': null},
        'location': {'lat': -1.2864, 'lng': 36.8219},
        'shopReady': true,
        'items': [
          {'name': 'Phone charger', 'quantity': 1},
        ],
      },
      {
        'stopId': 's3',
        'sequence': 3,
        'type': 'DROPOFF',
        'status': 'PENDING',
        'area': 'Westlands, Nairobi',
        // No phone number: calls to the customer are masked (UPDATE-11).
        'customer': revealed ? {'firstName': 'Wanjiku'} : null,
        'address': revealed ? 'Rhapta Road, Apartment 4B' : null,
        'instructions': revealed ? 'Call at the gate' : null,
        'location': revealed ? {'lat': -1.2650, 'lng': 36.8050} : null,
      },
    ],
  };
}

const walletJson = {
  'balanceCents': 58800,
  'pendingWithdrawalsCents': 0,
  'availableCents': 58800,
  'minimumWithdrawalCents': 10000,
  'earnings': {'todayCents': 39200, 'last7DaysCents': 58800, 'allTimeCents': 58800},
  'entries': [],
};

Map<String, FakeHandler> riderRoutes({Map<String, Object?>? rider, Object? offer, Object? delivery}) => {
  ...sessionRoutes(riderUser),
  'GET /riders/me': (_) => (200, ok(rider ?? riderJson())),
  'GET /deliveries/offer': (_) => (200, ok(offer)),
  'GET /deliveries/current': (_) => (200, ok(delivery)),
  'GET /wallets/me': (_) => (200, ok(walletJson)),
  'POST /riders/me/location': (r) => (200, ok({'accepted': (r.data['points'] as List).length, 'rejected': 0, 'reportEverySeconds': 60})),
};

/// A phone whose GPS says it is in Nairobi CBD. [allowed]: whether location is already allowed.
class FakeGps implements PositionSource {
  FakeGps({this.allowed = true});
  bool allowed;
  int prompts = 0;
  final _fixes = StreamController<Fix>.broadcast();

  @override
  Future<bool> hasPermission() async => allowed;

  @override
  Future<Fix> current() async {
    if (!allowed) prompts++; // the operating system's prompt; the person allows it
    allowed = true;
    return Fix(const GeoPoint(-1.2864, 36.8172), DateTime.now(), accuracy: 8, heading: -1, speed: 0);
  }

  @override
  Stream<Fix> watch() => _fixes.stream;
}

Future<FakeApi> startRiderApp(WidgetTester tester, Map<String, FakeHandler> routes, {FakeGps? gps, FakePush? push}) async {
  final fake = FakeApi(routes);
  tester.view.physicalSize = const Size(1080, 2340);
  tester.view.devicePixelRatio = 2.6;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        ...fakeApiOverrides(fake, AppKind.rider, push: push),
        positionSourceProvider.overrideWithValue(gps ?? FakeGps()),
      ],
      retry: (_, _) => null,
      child: const RiderApp(),
    ),
  );
  await tester.pumpAndSettle();
  return fake;
}

void main() {
  osmTilesEnabled = false; // no network in tests: maps draw pins only
  testWidgets('a rider being verified cannot go online, and sees why', (tester) async {
    await startRiderApp(tester, riderRoutes(rider: riderJson(status: 'PENDING_VERIFICATION')));
    expect(find.text('Your documents are being checked'), findsOneWidget);
    expect(find.text('You can go online once you are verified.'), findsOneWidget);
    expect(tester.widget<SwitchListTile>(find.byType(SwitchListTile)).onChanged, isNull);
  });

  testWidgets('going online explains the location first, then shares it; offline nothing is sent', (tester) async {
    final gps = FakeGps(allowed: false);
    var availability = 'OFFLINE';
    final api = await startRiderApp(tester, {
      ...riderRoutes(),
      'GET /riders/me': (_) => (200, ok(riderJson(availability: availability))),
      'POST /riders/me/online': (_) {
        availability = 'ONLINE';
        return (200, ok(riderJson(availability: availability), message: 'You are ONLINE.'));
      },
    }, gps: gps);
    expect(find.text('You are offline'), findsOneWidget);
    expect(api.calls('POST', '/riders/me/location'), isEmpty);

    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();
    expect(find.text('Share your location while online'), findsOneWidget); // our explanation…
    expect(gps.prompts, 0); // …before the phone's prompt
    await tester.tap(find.text('Continue'));
    await tester.pumpAndSettle();

    expect(gps.prompts, 1);
    final online = api.calls('POST', '/riders/me/online').single.data as Map;
    expect(online['lat'], -1.2864);
    expect(online['lng'], 36.8172);
    expect(find.text('You are online'), findsOneWidget);
    expect(find.text('Looking for deliveries near you'), findsOneWidget);

    // The first point goes at once; unknown heading (-1) is left out, as the API requires.
    final sent = api.calls('POST', '/riders/me/location');
    expect(sent, isNotEmpty);
    final point = (sent.first.data['points'] as List).single as Map;
    expect(point.containsKey('heading'), isFalse);
    expect(point['accuracy'], 8);
    expect(find.textContaining('Sharing your location every 60 s'), findsOneWidget);
  });

  testWidgets('a delivery request shows the pay and the area (not the address), and can be accepted', (tester) async {
    Object? current;
    var availability = 'ONLINE';
    final api = await startRiderApp(tester, {
      ...riderRoutes(),
      'GET /riders/me': (_) => (200, ok(riderJson(availability: availability))),
      'GET /deliveries/offer': (_) => (200, ok(current == null ? offerJson() : null)),
      'GET /deliveries/current': (_) => (200, ok(current)),
      'POST /deliveries/offers/of1/accept': (_) {
        current = deliveryJson(status: 'ASSIGNED');
        availability = 'ON_DELIVERY';
        return (200, ok(current, message: 'Delivery accepted. Head to the first shop.'));
      },
    });
    expect(find.text('New delivery request'), findsOneWidget);
    expect(find.text('KES 196'), findsOneWidget);
    expect(find.text('Mama Njeri Groceries'), findsOneWidget);
    expect(find.text('Kamau Electronics'), findsOneWidget);
    expect(find.text('Westlands, Nairobi'), findsOneWidget);

    await tester.tap(find.text('Accept'));
    await tester.pumpAndSettle();
    expect(api.calls('POST', '/deliveries/offers/of1/accept'), hasLength(1));
    expect(find.text('Start: head to Mama Njeri Groceries'), findsOneWidget);
    expect(find.textContaining('address and phone appear once you have collected everything'), findsOneWidget);
    expect(find.text('Rhapta Road, Apartment 4B'), findsNothing);
  });

  testWidgets('each shop needs its pickup code; a wrong code is refused', (tester) async {
    var arrived = false;
    var collected = 0;
    final api = await startRiderApp(tester, {
      ...riderRoutes(rider: riderJson(availability: 'ON_DELIVERY')),
      'GET /deliveries/current': (_) => (200, ok(deliveryJson(arrivedFirst: arrived, collected: collected))),
      'POST /deliveries/d1/stops/s1/arrived': (_) {
        arrived = true;
        return (200, ok(deliveryJson(arrivedFirst: true)));
      },
      'POST /deliveries/d1/stops/s1/picked-up': (r) {
        if (r.data['pickupCode'] != '4821') return (422, refuse('WRONG_CODE', 'That code is not correct. 4 tries left.'));
        collected = 1;
        return (200, ok(deliveryJson(collected: 1), message: 'Collected.'));
      },
    });
    await tester.tap(find.textContaining('AFC-2610-RIDE01'));
    await tester.pumpAndSettle();
    expect(find.text('2 × Tomatoes 1kg'), findsOneWidget);

    await tester.tap(find.text('I have arrived at the shop'));
    await tester.pumpAndSettle();
    expect(api.calls('POST', '/deliveries/d1/stops/s1/arrived'), hasLength(1));

    Future<void> enterCode(String code) async {
      await tester.tap(find.text('Collect: enter pickup code'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField).last, code);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Confirm'));
      await tester.pumpAndSettle();
    }

    await enterCode('1111');
    expect(find.text('That code is not correct. 4 tries left.'), findsOneWidget);
    await tester.pump(const Duration(seconds: 5)); // let the message go
    await tester.pumpAndSettle();

    await enterCode('4821');
    expect(api.calls('POST', '/deliveries/d1/stops/s1/picked-up').last.data, {'pickupCode': '4821'});
    expect(find.text('Collected'), findsWidgets);
    expect(find.text('I have arrived at the shop'), findsOneWidget); // now for the second shop
  });

  testWidgets('a shop that is not ready blocks collecting; the page checks again by itself', (tester) async {
    var ready = false;
    await startRiderApp(tester, {
      ...riderRoutes(rider: riderJson(availability: 'ON_DELIVERY')),
      'GET /deliveries/current': (_) => (200, ok(deliveryJson(status: 'PICKING_UP', arrivedFirst: true, ready: ready))),
    });
    await tester.tap(find.textContaining('AFC-2610-RIDE01'));
    await tester.pumpAndSettle();
    expect(find.textContaining('has not marked the order ready yet'), findsOneWidget);
    Finder collect() => find.widgetWithText(FilledButton, 'Collect: enter pickup code');
    expect(tester.widget<FilledButton>(collect()).onPressed, isNull);

    ready = true; // the shop marks it ready; even without a live update, the page re-checks
    await tester.pump(const Duration(seconds: 21));
    await tester.pumpAndSettle();
    expect(find.textContaining('has not marked the order ready yet'), findsNothing);
    expect(tester.widget<FilledButton>(collect()).onPressed, isNotNull);
  });

  testWidgets('after collecting everything the address appears; the customer’s PIN completes it', (tester) async {
    var status = 'ALL_COLLECTED';
    var delivered = false;
    final api = await startRiderApp(tester, {
      ...riderRoutes(rider: riderJson(availability: 'ON_DELIVERY')),
      'GET /deliveries/current': (_) => (200, ok(delivered ? null : deliveryJson(status: status, collected: 2))),
      'POST /deliveries/d1/depart': (_) {
        status = 'OUT_FOR_DELIVERY';
        return (200, ok(deliveryJson(status: status, collected: 2), message: 'On the way to the customer.'));
      },
      'POST /deliveries/d1/complete': (r) {
        delivered = true;
        return (200, ok({'deliveryId': 'd1', 'status': 'DELIVERED'}, message: 'Delivered. Well done!'));
      },
      'GET /deliveries/d1/messages': (_) => (
        200,
        ok({
          'open': true,
          'canCall': true,
          'with': {'name': 'Wanjiku', 'role': 'CUSTOMER'},
          'messages': [],
        }),
      ),
      'POST /deliveries/d1/call': (_) => (
        201,
        ok({
          'callId': 'c1',
          'status': 'CALLING_YOU',
        }, message: 'We are calling your phone now. Answer, and we will connect you to Wanjiku.'),
      ),
    });
    await tester.tap(find.textContaining('AFC-2610-RIDE01'));
    await tester.pumpAndSettle();
    expect(find.text('Rhapta Road, Apartment 4B'), findsOneWidget);
    expect(find.text('Note: Call at the gate'), findsOneWidget);
    expect(find.textContaining('+2547'), findsNothing); // the customer's number is never shown

    // A masked call: AfriCart rings the rider's own phone, then connects the customer.
    await tester.ensureVisible(find.text('Call the customer'));
    await tester.tap(find.text('Call the customer'));
    await tester.pumpAndSettle();
    expect(api.calls('POST', '/deliveries/d1/call'), hasLength(1));
    expect(find.text('Calling you now'), findsOneWidget);
    await tester.tap(find.text('OK'));
    await tester.pumpAndSettle();

    await tester.ensureVisible(find.text('Start the delivery to the customer'));
    await tester.tap(find.text('Start the delivery to the customer'));
    await tester.pumpAndSettle();
    expect(api.calls('POST', '/deliveries/d1/depart'), hasLength(1));
    await tester.pump(const Duration(seconds: 5)); // the "On the way" message closes
    await tester.pumpAndSettle();

    await tester.ensureVisible(find.text('Hand over: enter customer’s PIN'));
    await tester.tap(find.text('Hand over: enter customer’s PIN'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).last, '7319');
    await tester.pumpAndSettle();
    await tester.tap(find.text('Confirm'));
    await tester.pumpAndSettle();
    expect(api.calls('POST', '/deliveries/d1/complete').single.data, {'pin': '7319'});
    expect(find.text('Delivered. Well done!'), findsWidgets);
    await tester.tap(find.text('Done'));
    await tester.pumpAndSettle();
    expect(find.text('No delivery in progress'), findsNothing); // back on the home screen
    expect(find.text('Earned today'), findsOneWidget);
  });

  testWidgets('handing a delivery back needs a reason of at least 5 characters', (tester) async {
    final api = await startRiderApp(tester, {
      ...riderRoutes(rider: riderJson(availability: 'ON_DELIVERY')),
      'GET /deliveries/current': (_) => (200, ok(deliveryJson())),
      'POST /deliveries/d1/withdraw': (_) => (200, ok(null, message: 'Delivery handed back. It will be offered to another rider.')),
    });
    await tester.tap(find.textContaining('AFC-2610-RIDE01'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('More'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Hand back this delivery'));
    await tester.pumpAndSettle();

    final handBack = find.widgetWithText(FilledButton, 'Hand back');
    await tester.enterText(find.byType(TextField).last, 'Flat');
    await tester.pumpAndSettle();
    expect(tester.widget<FilledButton>(handBack).onPressed, isNull);
    await tester.enterText(find.byType(TextField).last, 'Flat tyre on Waiyaki Way');
    await tester.pumpAndSettle();
    await tester.tap(handBack);
    await tester.pumpAndSettle();
    expect(api.calls('POST', '/deliveries/d1/withdraw').single.data, {'reason': 'Flat tyre on Waiyaki Way'});
    expect(find.text('Delivery handed back. It will be offered to another rider.'), findsOneWidget);
    expect(find.text('Earned today'), findsOneWidget); // back home
  });

  group('phone notifications', () {
    Map<String, FakeHandler> withDevices(Map<String, FakeHandler> routes) => {
      ...routes,
      'POST /users/me/device-tokens': (_) => (200, ok(null, message: 'Device registered for notifications.')),
      'DELETE /users/me/device-tokens': (_) => (200, ok(null, message: 'Device removed.')),
      'POST /auth/logout': (_) => (200, ok(null)),
    };

    testWidgets('explains first, then asks the phone, then registers it', (tester) async {
      final push = FakePush();
      final api = await startRiderApp(tester, withDevices(riderRoutes()), push: push);
      expect(find.text('Turn on notifications'), findsOneWidget);
      expect(push.prompts, 0); // nothing asked before the explanation
      expect(api.calls('POST', '/users/me/device-tokens'), isEmpty);

      await tester.tap(find.text('Turn on'));
      await tester.pumpAndSettle();
      expect(push.prompts, 1);
      expect(api.calls('POST', '/users/me/device-tokens').single.data, {'token': 'fcm-test-token-0123456789abcdef', 'platform': 'ANDROID'});
      expect(find.text('Turn on notifications'), findsNothing);
    });

    testWidgets('a phone that already allows notifications registers without asking', (tester) async {
      final push = FakePush(allowed: PushPermission.granted);
      final api = await startRiderApp(tester, withDevices(riderRoutes()), push: push);
      expect(push.prompts, 0);
      expect(api.calls('POST', '/users/me/device-tokens'), hasLength(1));
      expect(find.text('Turn on notifications'), findsNothing);
    });

    testWidgets('no card when this build has no Firebase (web, development)', (tester) async {
      await startRiderApp(tester, withDevices(riderRoutes()), push: FakePush(available: false));
      expect(find.text('Turn on notifications'), findsNothing);
    });

    testWidgets('with the app open, a delivery request still rings; other news does not', (tester) async {
      final push = FakePush(allowed: PushPermission.granted);
      await startRiderApp(
        tester,
        withDevices(riderRoutes(rider: riderJson(availability: 'ONLINE'))),
        push: push,
      );
      push.arrive(const PushMessage(type: 'DELIVERY_OFFER', title: 'New delivery request', data: {'deliveryId': 'd1'}));
      push.arrive(const PushMessage(type: 'EARNINGS_CREDITED', title: 'KES 196 added'));
      await tester.pumpAndSettle();
      expect(push.shown.map((m) => m.type), ['DELIVERY_OFFER']);
    });

    testWidgets('tapping a notification about the delivery opens it', (tester) async {
      final push = FakePush(allowed: PushPermission.granted);
      await startRiderApp(
        tester,
        withDevices({
          ...riderRoutes(rider: riderJson(availability: 'ON_DELIVERY')),
          'GET /deliveries/current': (_) => (200, ok(deliveryJson())),
        }),
        push: push,
      );
      await tester.tap(find.text('History'));
      await tester.pumpAndSettle();
      push.tap(const PushMessage(type: 'PICKUP_REMINDER', data: {'deliveryId': 'd1'}));
      await tester.pumpAndSettle();
      expect(find.text('I have arrived at the shop'), findsOneWidget);
    });

    testWidgets('signing out removes this phone before ending the session', (tester) async {
      final push = FakePush(allowed: PushPermission.granted);
      final api = await startRiderApp(tester, withDevices(riderRoutes()), push: push);
      await tester.tap(find.text('Account'));
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(find.text('Sign out'), 200);
      await tester.tap(find.text('Sign out'));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(FilledButton, 'Sign out'));
      await tester.pumpAndSettle();

      final order = api.requests
          .map((r) => '${r.method} ${r.uri.path}')
          .where((c) => c.contains('device-tokens') || c.contains('logout'))
          .toList();
      expect(order, ['POST /api/v1/users/me/device-tokens', 'DELETE /api/v1/users/me/device-tokens', 'POST /api/v1/auth/logout']);
      expect(api.calls('DELETE', '/users/me/device-tokens').single.data, {'token': 'fcm-test-token-0123456789abcdef'});
    });
  });

  testWidgets('Help & support shows unread replies and opens the conversation', (tester) async {
    final conv = {
      'id': 'rc1',
      'app': 'RIDER',
      'topic': 'DELIVERY',
      'subject': 'Customer not answering',
      'status': 'OPEN',
      'lastMessage': {'from': 'SUPPORT', 'body': 'We called them; they are coming down.'},
      'lastMessageAt': '2026-10-10T08:00:00Z',
      'unread': 1,
      'createdAt': '2026-10-10T07:50:00Z',
    };
    final api = await startRiderApp(tester, {
      ...riderRoutes(),
      'GET /support/conversations': (_) => (200, ok([conv])),
      'GET /support/conversations/rc1': (_) => (
        200,
        ok({
          ...conv,
          'unread': 0,
          'messages': [
            {'id': 'm1', 'from': 'USER', 'agentName': null, 'body': 'I am at the gate, no answer.', 'createdAt': '2026-10-10T07:50:00Z'},
            {
              'id': 'm2',
              'from': 'SUPPORT',
              'agentName': 'Otieno',
              'body': 'We called them; they are coming down.',
              'createdAt': '2026-10-10T08:00:00Z',
            },
          ],
        }),
      ),
    });
    await tester.tap(find.text('Account'));
    await tester.pumpAndSettle();
    final tile = find.ancestor(of: find.text('Help & support'), matching: find.byType(ListTile));
    expect(find.descendant(of: tile, matching: find.text('1')), findsOneWidget); // unread badge

    await tester.tap(find.text('Help & support'));
    await tester.pumpAndSettle();
    expect(find.text('AfriCart: We called them; they are coming down.'), findsOneWidget);
    await tester.tap(find.text('Customer not answering'));
    await tester.pumpAndSettle();
    expect(find.text('I am at the gate, no answer.'), findsOneWidget);
    expect(find.text('Otieno · AfriCart support'), findsOneWidget);
    expect(api.calls('GET', '/support/conversations/rc1'), hasLength(1));
  });
}
