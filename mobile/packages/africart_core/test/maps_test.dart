import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  osmTilesEnabled = false; // no network in tests: maps draw pins only

  test('shops and delivery stops carry their map location', () {
    final shop = Shop.fromJson({
      'id': 's1',
      'name': 'Mama Njeri',
      'slug': 'mama-njeri',
      'location': {'lat': -1.2648, 'lng': 36.8065},
    });
    expect(shop.location?.lat, -1.2648);
    expect(Shop.fromJson({'id': 's2', 'name': 'X', 'slug': 'x'}).location, isNull);

    final t = Tracking.fromJson({
      'orderId': 'o1',
      'status': 'ASSIGNED',
      'stops': [
        {
          'sequence': 1,
          'type': 'PICKUP',
          'status': 'PENDING',
          'shopName': 'Mama Njeri',
          'location': {'lat': -1.2648, 'lng': 36.8065},
        },
      ],
      'dropoff': {'lat': -1.29, 'lng': 36.79},
    });
    expect(t.stops.single.location?.lng, 36.8065);
    expect(t.dropoff?.lat, -1.29);
  });

  testWidgets('the map shows a pin per place, tappable, with the OpenStreetMap credit', (tester) async {
    var tapped = 0;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: OsmMap(
            pins: [
              MapPin(point: const GeoPoint(-1.2648, 36.8065), kind: PinKind.shop, label: 'Mama Njeri', onTap: () => tapped++),
              const MapPin(point: GeoPoint(-1.29, 36.79), kind: PinKind.pickup, label: '2. Kamau Electronics', badge: '2'),
            ],
            path: const [GeoPoint(-1.2648, 36.8065), GeoPoint(-1.29, 36.79)],
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byTooltip('Mama Njeri'), findsOneWidget);
    expect(find.byTooltip('2. Kamau Electronics'), findsOneWidget);
    expect(find.text('2'), findsOneWidget); // the stop number in its pin
    expect(find.text('© OpenStreetMap contributors'), findsOneWidget);
    await tester.tap(find.byIcon(Icons.storefront_rounded));
    expect(tapped, 1);
  });

  testWidgets('choosing a place on the map returns the tapped point', (tester) async {
    GeoPoint? chosen;
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => TextButton(
            onPressed: () async =>
                chosen = await Navigator.of(context).push<GeoPoint>(MaterialPageRoute(builder: (_) => const MapPickerScreen())),
            child: const Text('open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    final use = find.widgetWithText(FilledButton, 'Use this place');
    expect(tester.widget<FilledButton>(use).onPressed, isNull); // nothing chosen yet
    await tester.tapAt(tester.getCenter(find.byType(OsmMap)));
    await tester.pump(const Duration(milliseconds: 600)); // the map waits to rule out a double tap
    await tester.pumpAndSettle();
    expect(find.text('Pin placed. Tap again to move it.'), findsOneWidget);
    await tester.tap(use);
    await tester.pumpAndSettle();
    expect(chosen, isNotNull);
    expect(chosen!.lat, closeTo(nairobi.lat, 0.5));
  });
}
