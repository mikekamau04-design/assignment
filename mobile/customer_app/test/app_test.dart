import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support.dart';

/// Scrolls the form until a lazily built widget exists and is on screen.
Future<void> reveal(WidgetTester tester, Finder finder) async {
  await tester.scrollUntilVisible(finder, 200, scrollable: find.byType(Scrollable).first);
  await tester.pumpAndSettle();
}

void main() {
  osmTilesEnabled = false; // no network in tests: maps draw pins only
  group('signing in', () {
    testWidgets('a new visitor sees the welcome screen, and sign-in errors are explained', (tester) async {
      final api = await startApp(tester, {
        'POST /auth/login': (_) => (401, refuse('INVALID_CREDENTIALS', 'Incorrect email/phone or password.')),
      }, signedIn: false);
      expect(find.text('Shops near you, delivered in one trip'), findsOneWidget);

      await tester.tap(find.text('I already have an account'));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(FilledButton, 'Sign in'));
      await tester.pumpAndSettle();
      expect(find.text('Enter your email or phone number'), findsOneWidget);
      expect(api.calls('POST', '/auth/login'), isEmpty); // nothing sent while the form is invalid

      await tester.enterText(find.widgetWithText(TextFormField, 'Email or phone'), '0712345678');
      await tester.enterText(find.widgetWithText(TextFormField, 'Password'), 'wrong-pass-1');
      await tester.tap(find.widgetWithText(FilledButton, 'Sign in'));
      await tester.pumpAndSettle();
      expect(find.textContaining('Incorrect email/phone or password.'), findsOneWidget);
      expect(api.calls('POST', '/auth/login').single.data, {'identifier': '0712345678', 'password': 'wrong-pass-1', 'app': 'CUSTOMER'});
    });

    testWidgets('registration checks the form like the API, then asks to verify the email', (tester) async {
      final api = await startApp(tester, {
        'GET /locations/counties': (_) => (
          200,
          ok([
            {'id': 47, 'name': 'Nairobi'},
            {'id': 1, 'name': 'Mombasa'},
          ]),
        ),
        'GET /locations/counties/:id/sub-counties': (_) => (200, ok([])),
        'POST /auth/register/customer': (_) => (
          201,
          ok({
            'user': userJson(emailVerified: false),
            'tokens': {'accessToken': 'a', 'refreshToken': 'r'},
          }),
        ),
        ...signedInRoutes(emailVerified: false),
      }, signedIn: false);
      await tester.tap(find.text('Create an account'));
      await tester.pumpAndSettle();

      await tester.enterText(find.widgetWithText(TextFormField, 'Full name'), 'Wanjiku Kamau');
      await tester.enterText(find.widgetWithText(TextFormField, 'Email'), 'wanjiku@example.com');
      await tester.enterText(find.widgetWithText(TextFormField, 'Phone number (M-Pesa)'), '0812 345 678');
      await tester.enterText(find.widgetWithText(TextFormField, 'Password'), 'password1');
      await reveal(tester, find.text('Create account'));
      await tester.tap(find.text('Create account'));
      await tester.pumpAndSettle();
      expect(find.text('Enter a valid Kenyan mobile number, e.g. 0712 345 678'), findsOneWidget);
      expect(find.text('This password is too common. Choose another.'), findsOneWidget);
      expect(find.text('Choose your county'), findsOneWidget);
      expect(api.calls('POST', '/auth/register/customer'), isEmpty);

      await tester.enterText(find.widgetWithText(TextFormField, 'Phone number (M-Pesa)'), '0712 345 678');
      await tester.enterText(find.widgetWithText(TextFormField, 'Password'), 'Safari2026pass');
      await tester.tap(find.byType(DropdownButtonFormField<int>).first);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Nairobi').last);
      await tester.pumpAndSettle();
      await reveal(tester, find.text('I accept the AfriCart Terms and Privacy Policy'));
      await tester.tap(find.text('I accept the AfriCart Terms and Privacy Policy'));
      await reveal(tester, find.text('Create account'));
      await tester.tap(find.text('Create account'));
      await tester.pumpAndSettle();

      final sent = api.calls('POST', '/auth/register/customer').single.data as Map;
      expect(sent, containsPair('countyId', 47));
      expect(sent, containsPair('acceptTerms', true));
      expect(sent, containsPair('locationConsent', true));
      expect(find.text('Verify your email'), findsOneWidget);
    });
  });

  group('shopping', () {
    testWidgets('home shows shops near the default address', (tester) async {
      final api = await startApp(tester, {
        ...signedInRoutes(),
        'GET /vendors/nearby': (_) => (
          200,
          ok([
            {
              'id': 's1',
              'name': 'Mama Njeri Groceries',
              'slug': 'mama-njeri',
              'category': {'id': 2, 'name': 'Groceries'},
              'rating': {'average': 4.6, 'count': 18},
              'distanceKm': 2.4,
              'openNow': true,
            },
          ]),
        ),
      });
      expect(find.text('Habari, Wanjiku!'), findsOneWidget);
      expect(find.text('Home'), findsWidgets); // the delivery address label
      expect(find.text('Mama Njeri Groceries'), findsOneWidget);
      expect(find.text('Open now'), findsOneWidget);
      expect(api.calls('GET', '/vendors/nearby').single.uri.queryParameters['addressId'], 'a1');
    });

    testWidgets('a cart problem blocks checkout and says why', (tester) async {
      await startApp(tester, {
        ...signedInRoutes(),
        'GET /cart': (_) => (200, ok(cartJson(shopIssues: ['SHOP_CLOSED'], canCheckout: false))),
      });
      await tester.tap(find.byType(FloatingActionButton)); // the floating cart button
      await tester.pumpAndSettle();
      expect(find.text('Closed right now'), findsOneWidget);
      expect(find.text('Fix the items marked above to continue.'), findsOneWidget);
      expect(find.text('Go to checkout'), findsNothing);
    });

    testWidgets('checkout needs a verified email', (tester) async {
      await startApp(tester, {
        ...signedInRoutes(emailVerified: false),
        'GET /cart': (_) => (200, ok(cartJson())),
        'POST /orders/quote': (_) => (
          200,
          ok({
            'itemsSubtotalCents': 10000,
            'deliveryFeeCents': 24500,
            'serviceFeeCents': 0,
            'totalCents': 34500,
            'delivery': {'distanceKm': 3.2, 'shopCount': 1},
          }),
        ),
      });
      await tester.tap(find.byType(FloatingActionButton)); // the floating cart button
      await tester.pumpAndSettle();
      await tester.tap(find.text('Go to checkout'));
      await tester.pumpAndSettle();
      expect(find.text('Verify your email to place an order'), findsOneWidget);
      expect(find.text('KES 345'), findsOneWidget);
      final place = tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Place order'));
      expect(place.onPressed, isNull);
    });

    testWidgets('placing an order sends one idempotency key, then opens M-Pesa payment', (tester) async {
      final api = await startApp(tester, {
        ...signedInRoutes(),
        'GET /cart': (_) => (200, ok(cartJson())),
        'POST /orders/quote': (_) => (
          200,
          ok({
            'itemsSubtotalCents': 10000,
            'deliveryFeeCents': 24500,
            'serviceFeeCents': 0,
            'totalCents': 34500,
            'delivery': {'distanceKm': 3.2, 'shopCount': 1},
          }),
        ),
        'POST /orders/checkout': (_) => (
          201,
          ok({
            'id': 'o1',
            'orderNumber': 'AFC-2610-TEST01',
            'status': 'PENDING_PAYMENT',
            'paymentStatus': 'PENDING',
            'totals': {'totalCents': 34500},
          }),
        ),
        'GET /orders/o1': (_) => (
          200,
          ok({
            'id': 'o1',
            'orderNumber': 'AFC-2610-TEST01',
            'status': 'PENDING_PAYMENT',
            'paymentStatus': 'PENDING',
            'placedAt': '2026-10-05T10:00:00Z',
            'paymentDueAt': '2026-10-05T10:10:00Z',
            'totals': {'itemsSubtotalCents': 10000, 'deliveryFeeCents': 24500, 'totalCents': 34500},
            'shops': [],
            'timeline': [],
          }),
        ),
      });
      await tester.tap(find.byType(FloatingActionButton)); // the floating cart button
      await tester.pumpAndSettle();
      await tester.tap(find.text('Go to checkout'));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(FilledButton, 'Place order'));
      await tester.pumpAndSettle();

      final checkout = api.calls('POST', '/orders/checkout').single;
      expect(checkout.headers['Idempotency-Key'], matches(RegExp(r'^[0-9a-f-]{36}$')));
      expect(checkout.data, {'addressId': 'a1'});
      expect(find.text('Pay for your order'), findsOneWidget);
      expect(find.text('Order AFC-2610-TEST01'), findsOneWidget);
      expect(find.text('Pay KES 345'), findsOneWidget);
    });
  });

  testWidgets('tapping a phone notification about an order opens it', (tester) async {
    final push = FakePush(allowed: PushPermission.granted);
    await startApp(tester, {
      ...signedInRoutes(),
      'POST /users/me/device-tokens': (_) => (200, ok(null)),
      'GET /orders/o1': (_) => (
        200,
        ok({
          'id': 'o1',
          'orderNumber': 'AFC-2610-TEST01',
          'status': 'OUT_FOR_DELIVERY',
          'paymentStatus': 'PAID',
          'placedAt': '2026-10-05T10:00:00Z',
          'totals': {'itemsSubtotalCents': 10000, 'deliveryFeeCents': 24500, 'totalCents': 34500},
          'shops': [],
          'timeline': [],
        }),
      ),
    }, push: push);
    push.tap(const PushMessage(type: 'OUT_FOR_DELIVERY', data: {'orderId': 'o1'}));
    await tester.pumpAndSettle();
    expect(find.textContaining('AFC-2610-TEST01'), findsWidgets);
  });

  testWidgets('a shop page shows the shop’s own colours; a shop without them keeps AfriCart’s', (tester) async {
    Map<String, Object?> shop(String slug, String name, Map<String, Object?>? theme) => {
      'id': slug,
      'name': name,
      'slug': slug,
      'category': {'id': 2, 'name': 'Groceries'},
      'rating': {'average': 4.6, 'count': 18},
      'distanceKm': 2.4,
      'openNow': true,
      'theme': theme,
    };
    final purple = shop('zawadi', 'Zawadi Boutique', {
      'primaryColor': '#7B1FA2',
      'secondaryColor': '#F3E5F5',
      'accentColor': '#F5A623',
      'buttonColor': '#7B1FA2',
      'textColor': '#111111',
      'backgroundColor': '#FFF8E1',
      'isPlatformDefault': false,
    });
    final plain = shop('plain', 'Plain Shop', null);
    await startApp(tester, {
      ...signedInRoutes(),
      'GET /vendors/nearby': (_) => (200, ok([purple, plain])),
      'GET /vendors/zawadi': (_) => (200, ok(purple)),
      'GET /vendors/plain': (_) => (200, ok(plain)),
      'GET /vendors/:slug/products': (_) => (200, ok([], meta: {'page': 1, 'limit': 50, 'total': 0})),
      'GET /vendors/:slug/reviews': (_) => (
        200,
        ok({
          'summary': {'average': 0, 'count': 0},
          'items': [],
        }),
      ),
    });

    Future<ThemeData> openShop(String name) async {
      await tester.tap(find.text(name));
      await tester.pumpAndSettle();
      return Theme.of(tester.element(find.text('No products to show')));
    }

    final themed = await openShop('Zawadi Boutique');
    expect(themed.colorScheme.primary, const Color(0xFF7B1FA2));
    expect(themed.scaffoldBackgroundColor, const Color(0xFFFFF8E1));
    expect(tester.widget<SliverAppBar>(find.byType(SliverAppBar)).backgroundColor, const Color(0xFF7B1FA2));

    await tester.pageBack();
    await tester.pumpAndSettle();
    final standard = await openShop('Plain Shop');
    expect(standard.colorScheme.primary, AfriCartColors.brand);
  });
}
