import 'dart:async';

import 'package:africart_core/africart_core.dart';
import 'package:customer_app/data/google_sign_in.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import 'package:customer_app/features/checkout/payment_screen.dart';

import 'support.dart';

/// Hot right now, recent searches, the Categories tab, the floating cart,
/// Light/Dark/System and Sign in with Google (with the phone step).
void main() {
  osmTilesEnabled = false; // no network in tests: maps draw pins only
  Map<String, Object?> hot(String id, String name, int sold) => {...productJson(id: id, name: name), 'soldLast30Days': sold};

  testWidgets('home shows what is hot near you, with how many sold', (tester) async {
    final api = await startApp(tester, {
      ...signedInRoutes(),
      'GET /products/search': (r) =>
          (200, ok(r.uri.queryParameters['sort'] == 'popular' ? [hot('p1', 'Tomatoes 1kg', 120), hot('p2', 'Unga 2kg', 0)] : [])),
    });
    expect(find.text('Hot right now'), findsOneWidget);
    expect(find.text('120 sold'), findsOneWidget);
    expect(find.text('Unga 2kg'), findsNothing); // nothing sold yet: not "hot"
    expect(api.calls('GET', '/products/search').single.uri.queryParameters, containsPair('sort', 'popular'));
  });

  testWidgets('no "Hot right now" when nothing has sold yet', (tester) async {
    await startApp(tester, {
      ...signedInRoutes(),
      'GET /products/search': (_) => (200, ok([hot('p2', 'Unga 2kg', 0)])),
    });
    expect(find.text('Hot right now'), findsNothing);
  });

  testWidgets('searches are remembered on the phone, shown on Home, and can be removed', (tester) async {
    final prefs = MemoryPreferenceStore();
    await startApp(tester, {
      ...signedInRoutes(),
      'GET /products/search': (_) => (200, ok([productJson()])),
      'GET /vendors/nearby': (_) => (200, ok([])),
    }, prefs: prefs);
    await tester.tap(find.text('Search'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).first, 'sukuma wiki');
    await tester.testTextInput.receiveAction(TextInputAction.search);
    await tester.pumpAndSettle();
    expect(prefs.values['recent_searches'], contains('sukuma wiki'));

    await tester.tap(find.text('Home'));
    await tester.pumpAndSettle();
    expect(find.text('Your recent searches'), findsOneWidget);
    expect(find.widgetWithText(InputChip, 'sukuma wiki'), findsOneWidget);

    await tester.tap(find.byTooltip('Remove "sukuma wiki"'));
    await tester.pumpAndSettle();
    expect(find.text('Your recent searches'), findsNothing);
    expect(prefs.values.containsKey('recent_searches'), isFalse);
  });

  testWidgets('Categories has its own tab', (tester) async {
    await startApp(tester, signedInRoutes());
    await tester.tap(find.text('Categories').last);
    await tester.pumpAndSettle();
    expect(find.text('Browse categories'), findsOneWidget);
    expect(find.widgetWithText(ListTile, 'Groceries'), findsOneWidget);
  });

  testWidgets('the floating cart shows items and subtotal and opens the cart', (tester) async {
    await startApp(tester, {...signedInRoutes(), 'GET /cart': (_) => (200, ok(cartJson(qty: 3)))});
    expect(find.text('KES 150'), findsWidgets); // 3 x KES 50
    await tester.tap(find.byType(FloatingActionButton));
    await tester.pumpAndSettle();
    expect(find.text('Go to checkout'), findsOneWidget);
  });

  testWidgets('Appearance: Dark is applied and remembered', (tester) async {
    final prefs = MemoryPreferenceStore();
    await startApp(tester, signedInRoutes(), prefs: prefs);
    await tester.tap(find.text('Account'));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(find.text('Dark'), 200, scrollable: find.byType(Scrollable).first);
    await tester.tap(find.text('Dark'));
    await tester.pumpAndSettle();
    expect(tester.widget<MaterialApp>(find.byType(MaterialApp)).themeMode, ThemeMode.dark);
    expect(Theme.of(tester.element(find.text('Account').first)).brightness, Brightness.dark);
    expect(prefs.values['theme_mode'], 'dark');
  });

  group('Sign in with Google', () {
    Map<String, Object?> googleUser({String phone = ''}) => {...userJson(), 'phone': phone.isEmpty ? null : phone};

    testWidgets('a new customer accepts the Terms, then adds a phone before ordering', (tester) async {
      var phone = '';
      final api = await startApp(
        tester,
        {
          ...signedInRoutes(),
          'GET /auth/me': (_) => (200, ok(googleUser(phone: phone))),
          'POST /auth/google': (r) => (r.data as Map)['acceptTerms'] == true
              ? (
                  201,
                  ok({
                    'user': googleUser(),
                    'tokens': {'accessToken': 'a', 'refreshToken': 'refresh-g'},
                    'created': true,
                    'phoneRequired': true,
                  }),
                )
              : (422, refuse('TERMS_REQUIRED', 'Please accept the Terms')),
          'POST /users/me/phone': (r) {
            phone = (r.data as Map)['phone'] as String;
            return (200, ok(googleUser(phone: phone)));
          },
        },
        signedIn: false,
        google: FakeGoogle(),
      );
      await tester.tap(find.text('Continue with Google'));
      await tester.pumpAndSettle();
      expect(find.text('Create your AfriCart account'), findsOneWidget);
      await tester.tap(find.text('Accept and continue'));
      await tester.pumpAndSettle();
      expect(api.calls('POST', '/auth/google').map((c) => (c.data as Map)['acceptTerms']).toList(), [null, true]);

      // Signed in; the phone is still missing.
      expect(find.text('Add your phone number'), findsOneWidget);
      await tester.tap(find.widgetWithText(TextButton, 'Add'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextFormField), '0722 334 455');
      await tester.tap(find.text('Save phone number'));
      await tester.pumpAndSettle();
      expect((api.calls('POST', '/users/me/phone').single.data as Map)['phone'], '0722 334 455');
      expect(find.text('Add your phone number'), findsNothing);
    });

    testWidgets('closing the Google picker changes nothing', (tester) async {
      final api = await startApp(tester, signedInRoutes(), signedIn: false, google: FakeGoogle(token: null));
      await tester.tap(find.text('Continue with Google'));
      await tester.pumpAndSettle();
      expect(api.calls('POST', '/auth/google'), isEmpty);
      expect(find.text('Continue with Google'), findsOneWidget);
    });

    testWidgets('is hidden when this build has no Google sign-in', (tester) async {
      await startApp(tester, signedInRoutes(), signedIn: false);
      expect(find.text('Continue with Google'), findsNothing);
    });

    testWidgets('checkout cannot be placed without a phone', (tester) async {
      await startApp(tester, {
        ...signedInRoutes(),
        'GET /auth/me': (_) => (200, ok(googleUser())),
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
      await tester.tap(find.byType(FloatingActionButton));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Go to checkout'));
      await tester.pumpAndSettle();
      expect(find.text('Add your phone number to place an order'), findsOneWidget);
      expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Place order')).onPressed, isNull);
    });
  });

  test('Google sign-in is off without a client ID in the build', () {
    expect(DeviceGoogleIdTokens().available, isFalse);
  });

  testWidgets('a shop that sells many things filters by only the categories it has', (tester) async {
    final shop = {
      'id': 's1',
      'name': 'Mama Mboga Supermarket',
      'slug': 'mama',
      'category': {'id': 2, 'name': 'Groceries'},
      'rating': {'average': 4.5, 'count': 9},
      'distanceKm': 1.2,
      'openNow': true,
      'categories': [
        {'id': 2, 'name': 'Groceries', 'slug': 'groceries', 'productCount': 12},
        {'id': 5, 'name': 'Electronics', 'slug': 'electronics', 'productCount': 3},
      ],
    };
    final api = await startApp(tester, {
      ...signedInRoutes(),
      'GET /vendors/nearby': (_) => (200, ok([shop])),
      'GET /vendors/mama': (_) => (200, ok(shop)),
      'GET /vendors/:slug/products': (c) => (
        200,
        ok(
          [c.uri.queryParameters['categoryId'] == '5' ? productJson(id: 'p9', name: 'Phone charger') : productJson()],
          meta: {'page': 1, 'limit': 50, 'total': 1},
        ),
      ),
      'GET /vendors/:slug/reviews': (_) => (
        200,
        ok({
          'summary': {'average': 0, 'count': 0},
          'items': [],
        }),
      ),
    });
    await tester.tap(find.text('Mama Mboga Supermarket'));
    await tester.pumpAndSettle();

    expect(find.widgetWithText(ChoiceChip, 'All'), findsOneWidget);
    expect(find.widgetWithText(ChoiceChip, 'Groceries (12)'), findsOneWidget);
    expect(find.widgetWithText(ChoiceChip, 'Furniture'), findsNothing); // not sold here
    expect(find.text('Sukuma wiki'), findsOneWidget);

    await tester.ensureVisible(find.widgetWithText(ChoiceChip, 'Electronics (3)'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(ChoiceChip, 'Electronics (3)'));
    await tester.pumpAndSettle();
    expect(find.text('Phone charger'), findsOneWidget);
    expect(find.text('Sukuma wiki'), findsNothing);
    expect(api.calls('GET', '/vendors/mama/products').last.uri.queryParameters['categoryId'], '5');
  });

  testWidgets('pays by card on the secure card page, then waits for the server to confirm', (tester) async {
    final opened = <String>[];
    var paid = false;
    Map<String, Object?> order({required bool paid}) => {
      'id': 'o1',
      'orderNumber': 'AFC-2610-CARD01',
      'status': paid ? 'PAYMENT_CONFIRMED' : 'PENDING_PAYMENT',
      'paymentStatus': paid ? 'SUCCESSFUL' : 'PENDING',
      'paidWith': paid ? {'method': 'CARD', 'label': 'Visa •••• 4242'} : null,
      'placedAt': '2026-10-13T10:00:00Z',
      'paymentDueAt': '2026-10-13T10:20:00Z',
      'totals': {'itemsSubtotalCents': 10000, 'deliveryFeeCents': 6000, 'totalCents': 16000},
      'shops': [],
      'timeline': [],
    };
    Map<String, Object?> payment(String status) => {
      'paymentId': 'p1',
      'orderId': 'o1',
      'method': 'CARD',
      'status': status,
      'amountCents': 16000,
      'card': status == 'SUCCESSFUL' ? 'Visa •••• 4242' : null,
      'checkoutUrl': status == 'INITIATED' ? 'https://checkout.flutterwave.test/pay/abc' : null,
    };
    final api = await startApp(
      tester,
      {
        ...signedInRoutes(),
        'GET /orders/o1': (_) => (200, ok(order(paid: paid))),
        'GET /payments/methods': (_) => (
          200,
          ok({
            'mpesa': {'enabled': true},
            'card': {
              'enabled': true,
              'brands': ['VISA', 'MASTERCARD'],
            },
          }),
        ),
        'POST /payments/card': (_) => (201, ok(payment('INITIATED'))),
        'GET /payments/p1': (_) => (200, ok(payment(paid ? 'SUCCESSFUL' : 'INITIATED'))),
      },
      overrides: [
        cardPageOpenerProvider.overrideWithValue((url) async {
          opened.add(url);
          return true;
        }),
      ],
    );
    unawaited(GoRouter.of(tester.element(find.byType(Scaffold).first)).push('/pay/o1'));
    await tester.pumpAndSettle();

    // M-Pesa is the default; the card option names the brands.
    expect(find.text('How would you like to pay?'), findsOneWidget);
    expect(find.text('M-Pesa number'), findsOneWidget);
    expect(find.text('Visa'), findsOneWidget);
    expect(find.text('Mastercard'), findsOneWidget);

    await tester.tap(find.text('Card'));
    await tester.pumpAndSettle();
    expect(find.text('M-Pesa number'), findsNothing);
    expect(find.textContaining('AfriCart never sees your card number'), findsOneWidget);
    await tester.tap(find.text('Pay KES 160 by card'));
    // The waiting spinner never stops, so time is pumped in steps instead of "settle".
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pump(const Duration(milliseconds: 500));

    final call = api.calls('POST', '/payments/card').single;
    expect(call.data, {'orderId': 'o1'});
    expect(call.headers['Idempotency-Key'], matches(RegExp(r'^[0-9a-f-]{36}$')));
    expect(opened, ['https://checkout.flutterwave.test/pay/abc']);
    expect(find.text('Finish paying on the card page'), findsOneWidget);
    await tester.tap(find.text('Open the card page again'));
    await tester.pump(const Duration(milliseconds: 500));
    expect(opened, hasLength(2));

    // The server confirms (after verifying with the card company): the order opens, paid by card.
    paid = true;
    await tester.pump(const Duration(seconds: 3));
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pumpAndSettle();
    expect(find.text('Visa •••• 4242: Successful'), findsOneWidget);
  });
}
