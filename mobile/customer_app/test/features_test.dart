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

  testWidgets('a product sold in sizes: the customer picks one, and its price goes to the cart', (tester) async {
    final api = await startApp(tester, {
      ...signedInRoutes(),
      'GET /products/p9': (_) => (
        200,
        ok({
          ...productJson(id: 'p9', name: 'Tomatoes', cents: 12000),
          'optionName': 'Weight',
          'options': [
            {
              'id': 'o1',
              'label': '1 kg',
              'price': {'amountCents': 12000},
              'inStock': true,
              'availableQuantity': 10,
            },
            {
              'id': 'o2',
              'label': '2 kg',
              'price': {'amountCents': 22000},
              'inStock': true,
              'availableQuantity': 4,
            },
            {
              'id': 'o3',
              'label': '5 kg',
              'price': {'amountCents': 50000},
              'inStock': false,
              'availableQuantity': 0,
            },
          ],
        }),
      ),
      'POST /cart/items': (_) => (200, ok(cartJson())),
    });
    unawaited(GoRouter.of(tester.element(find.byType(Scaffold).first)).push('/product/p9'));
    await tester.pumpAndSettle();

    expect(find.text('From KES 120'), findsOneWidget);
    expect(find.text('Choose weight'), findsWidgets);
    expect(find.text('5 kg · sold out'), findsOneWidget);
    // Nothing can be added until a weight is chosen.
    expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Choose weight')).onPressed, isNull);

    await tester.tap(find.text('2 kg · KES 220'));
    await tester.pumpAndSettle();
    expect(find.text('KES 220'), findsOneWidget);
    await tester.tap(find.text('Add · KES 220'));
    await tester.pumpAndSettle();
    expect(api.calls('POST', '/cart/items').single.data, {'productId': 'p9', 'optionId': 'o2', 'quantity': 1, 'addressId': 'a1'});
    expect(find.text('1 × Tomatoes (2 kg) added to cart'), findsOneWidget);
  });

  testWidgets('a promo code is checked by the server, shown in the price, and sent with the order', (tester) async {
    Map<String, Object?> quote({bool promo = false}) => {
      'itemsSubtotalCents': 50000,
      'deliveryFeeCents': 6000,
      'serviceFeeCents': 0,
      'discountCents': promo ? 5000 : 0,
      'promo': promo ? {'code': 'LAUNCH10', 'summary': '10% off', 'discountCents': 5000} : null,
      'totalCents': promo ? 51000 : 56000,
      'delivery': {'distanceKm': 2.1, 'shopCount': 1},
    };
    final api = await startApp(tester, {
      ...signedInRoutes(),
      'GET /cart': (_) => (200, ok(cartJson())),
      'POST /orders/quote': (r) {
        final code = (r.data as Map)['promoCode'];
        if (code == null) return (200, ok(quote()));
        if (code != 'LAUNCH10') {
          return (422, {'success': false, 'errorCode': 'PROMO_INVALID', 'message': 'That code has expired.', 'requestId': 'r1'});
        }
        return (200, ok(quote(promo: true)));
      },
      'POST /orders/checkout': (_) => (
        201,
        ok({
          'id': 'o1',
          'orderNumber': 'AFC-2610-PROMO1',
          'status': 'PENDING_PAYMENT',
          'paymentStatus': 'PENDING',
          'totals': {'totalCents': 51000, 'discountCents': 5000},
        }),
      ),
      'GET /orders/o1': (_) => (
        200,
        ok({
          'id': 'o1',
          'orderNumber': 'AFC-2610-PROMO1',
          'status': 'PENDING_PAYMENT',
          'paymentStatus': 'PENDING',
          'placedAt': '2026-10-15T10:00:00Z',
          'totals': {'itemsSubtotalCents': 50000, 'deliveryFeeCents': 6000, 'discountCents': 5000, 'totalCents': 51000},
          'shops': [],
          'timeline': [],
        }),
      ),
    });
    await tester.tap(find.byType(FloatingActionButton));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Go to checkout'));
    await tester.pumpAndSettle();

    await tester.enterText(find.widgetWithText(TextField, 'Promo code'), 'old5');
    await tester.tap(find.text('Apply'));
    await tester.pumpAndSettle();
    expect(find.text('That code has expired.'), findsOneWidget);
    expect(find.text('KES 560'), findsOneWidget); // the price without a code

    await tester.enterText(find.widgetWithText(TextField, 'Promo code'), 'launch10');
    await tester.tap(find.text('Apply'));
    await tester.pumpAndSettle();
    expect(find.text('LAUNCH10'), findsOneWidget); // applied
    await tester.ensureVisible(find.text('Promo LAUNCH10'));
    expect(find.text('−KES 50'), findsOneWidget);
    expect(find.text('KES 510'), findsOneWidget);

    await tester.tap(find.widgetWithText(FilledButton, 'Place order'));
    await tester.pumpAndSettle();
    expect(api.calls('POST', '/orders/checkout').single.data, {'addressId': 'a1', 'promoCode': 'LAUNCH10'});
  });

  testWidgets('a shop closed now: the customer schedules delivery for tomorrow 10:00–11:00', (tester) async {
    // Tomorrow 10:00 and 11:00 Nairobi time (07:00 and 08:00 UTC).
    final t = DateTime.now().toUtc().add(const Duration(days: 1));
    final ten = DateTime.utc(t.year, t.month, t.day, 7);
    final eleven = ten.add(const Duration(hours: 1));
    final day = nairobiDay(ten);
    final closedNow = cartJson(shopIssues: ['SHOP_CLOSED'], canCheckout: false);
    (closedNow['summary']! as Map<String, Object?>)['canSchedule'] = true;
    final api = await startApp(tester, {
      ...signedInRoutes(),
      'GET /cart': (_) => (200, ok(closedNow)),
      'GET /orders/delivery-slots': (_) => (
        200,
        ok({
          'maxDays': 7,
          'minLeadMinutes': 90,
          'shopsWithoutHours': [],
          'days': [
            {
              'date': day,
              'slots': [
                {'start': ten.toIso8601String(), 'end': eleven.toIso8601String()},
                {'start': eleven.toIso8601String(), 'end': eleven.add(const Duration(hours: 1)).toIso8601String()},
              ],
            },
          ],
        }),
      ),
      'POST /orders/quote': (r) => (
        200,
        ok({
          'itemsSubtotalCents': 10000,
          'deliveryFeeCents': 6000,
          'serviceFeeCents': 0,
          'totalCents': 16000,
          'scheduledFor': (r.data as Map)['deliverAt'],
          'delivery': {'distanceKm': 2.1, 'shopCount': 1},
        }),
      ),
      'POST /orders/checkout': (_) => (
        201,
        ok({
          'id': 'o1',
          'orderNumber': 'AFC-2610-LATER1',
          'status': 'PENDING_PAYMENT',
          'paymentStatus': 'PENDING',
          'totals': {'totalCents': 16000},
        }),
      ),
      'GET /orders/o1': (_) => (
        200,
        ok({
          'id': 'o1',
          'orderNumber': 'AFC-2610-LATER1',
          'status': 'PENDING_PAYMENT',
          'paymentStatus': 'PENDING',
          'placedAt': '2026-10-15T10:00:00Z',
          'totals': {'itemsSubtotalCents': 10000, 'deliveryFeeCents': 6000, 'totalCents': 16000},
          'shops': [],
          'timeline': [],
        }),
      ),
    });
    await tester.tap(find.byType(FloatingActionButton));
    await tester.pumpAndSettle();
    expect(find.text('Go to checkout'), findsNothing);
    await tester.tap(find.text('Schedule for later'));
    await tester.pumpAndSettle();

    expect(find.text('A shop is closed right now: choose a time when it is open.'), findsOneWidget);
    expect(find.text('Tomorrow'), findsOneWidget);
    // Nothing to place until a time is chosen.
    expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Place order')).onPressed, isNull);
    await tester.tap(find.text('10:00–11:00'));
    await tester.pumpAndSettle();
    await tester.tap(find.textContaining('Place order for'));
    await tester.pumpAndSettle();
    expect(api.calls('POST', '/orders/checkout').single.data, {'addressId': 'a1', 'deliverAt': ten.toIso8601String()});
  });

  testWidgets('the heart saves a product; Favourites lists it; Order again refills the cart', (tester) async {
    var saved = <String>[];
    final api = await startApp(tester, {
      ...signedInRoutes(),
      'GET /customers/me/favourites/ids': (_) => (200, ok({'products': saved, 'shops': []})),
      'PUT /customers/me/favourites/products/p1': (_) {
        saved = ['p1'];
        return (200, ok({'products': saved, 'shops': []}));
      },
      'GET /customers/me/favourites': (_) => (
        200,
        ok({
          'products': [
            {...productJson(), 'deliversHere': true},
          ],
          'shops': [],
        }),
      ),
      'GET /products/p1': (_) => (200, ok(productJson())),
      'GET /orders/o7': (_) => (
        200,
        ok({
          'id': 'o7',
          'orderNumber': 'AFC-2610-AGAIN1',
          'status': 'DELIVERED',
          'paymentStatus': 'SUCCESSFUL',
          'placedAt': '2026-10-10T10:00:00Z',
          'totals': {'itemsSubtotalCents': 10000, 'deliveryFeeCents': 6000, 'totalCents': 16000},
          'shops': [],
          'timeline': [],
        }),
      ),
      'POST /orders/o7/reorder': (_) => (
        200,
        ok({
          'added': [
            {'name': 'Sukuma wiki', 'quantity': 2},
          ],
          'skipped': [
            {'name': 'Bread', 'reason': 'No longer for sale'},
          ],
          'cart': cartJson(),
        }),
      ),
    });
    final router = GoRouter.of(tester.element(find.byType(Scaffold).first));
    unawaited(router.push('/product/p1'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Save to favourites'));
    await tester.pumpAndSettle();
    expect(api.calls('PUT', '/customers/me/favourites/products/p1'), hasLength(1));
    expect(find.byTooltip('Remove from favourites'), findsOneWidget);

    unawaited(router.push('/favourites'));
    await tester.pumpAndSettle();
    expect(find.text('Sukuma wiki'), findsOneWidget);

    unawaited(router.push('/order/o7'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Order again'));
    await tester.tap(find.text('Order again'));
    await tester.pumpAndSettle();
    expect(find.text('Some items could not be added'), findsOneWidget);
    expect(find.text('• Bread: No longer for sale'), findsOneWidget);
    await tester.tap(find.text('OK'));
    await tester.pumpAndSettle();
    expect(api.calls('POST', '/orders/o7/reorder'), hasLength(1));
    expect(find.widgetWithText(AppBar, 'Cart'), findsOneWidget); // opened the cart
  });

  testWidgets('after delivery the customer reviews a product they received', (tester) async {
    final api = await startApp(tester, {
      ...signedInRoutes(),
      'GET /orders/o8/ratings': (_) => (
        200,
        ok({
          'orderId': 'o8',
          'orderNumber': 'AFC-2610-RATE01',
          'canRate': true,
          'canRateUntil': '2026-11-14T10:00:00Z',
          'shops': [],
          'products': [
            {'productId': 'p1', 'name': 'Sukuma wiki', 'imageUrl': null, 'rating': null},
          ],
          'rider': null,
        }),
      ),
      'POST /orders/o8/ratings': (_) => (201, ok({'orderId': 'o8', 'canRate': false, 'shops': [], 'products': []})),
    });
    unawaited(GoRouter.of(tester.element(find.byType(Scaffold).first)).push('/order/o8/rate'));
    await tester.pumpAndSettle();
    expect(find.text('The products'), findsOneWidget);
    await tester.tap(find.byTooltip('4 stars'));
    await tester.enterText(find.widgetWithText(TextField, 'What did you think of it? (optional)'), 'Very fresh');
    await tester.ensureVisible(find.text('Send rating'));
    await tester.tap(find.text('Send rating'));
    await tester.pumpAndSettle();
    expect(api.calls('POST', '/orders/o8/ratings').single.data, {
      'shops': [],
      'products': [
        {'productId': 'p1', 'stars': 4, 'review': 'Very fresh'},
      ],
    });
  });

  testWidgets('the customer messages the rider; phone numbers stay private', (tester) async {
    var messages = <Map<String, Object?>>[
      {'id': 'm1', 'from': 'THEM', 'body': 'I am at the gate.', 'createdAt': '2026-10-15T10:00:00Z', 'readAt': null},
    ];
    final api = await startApp(tester, {
      ...signedInRoutes(),
      'GET /orders/o1/messages': (_) => (
        200,
        ok({
          'open': true,
          'canCall': true,
          'with': {'name': 'Juma', 'role': 'RIDER'},
          'messages': messages,
        }),
      ),
      'POST /orders/o1/messages': (r) {
        messages = [
          ...messages,
          {'id': 'm2', 'from': 'ME', 'body': (r.data as Map)['body'], 'createdAt': '2026-10-15T10:01:00Z', 'readAt': null},
        ];
        return (201, ok(messages.last));
      },
    });
    unawaited(GoRouter.of(tester.element(find.byType(Scaffold).first)).push('/order/o1/chat'));
    await tester.pumpAndSettle();
    expect(find.text('Chat with Juma'), findsOneWidget);
    expect(find.text('Phone numbers stay private: messages and calls go through AfriCart.'), findsOneWidget);
    expect(find.text('I am at the gate.'), findsOneWidget);
    await tester.enterText(find.byType(TextField), 'Coming out now');
    await tester.tap(find.byTooltip('Send'));
    await tester.pumpAndSettle();
    expect(api.calls('POST', '/orders/o1/messages').single.data, {'body': 'Coming out now'});
    expect(find.text('Coming out now'), findsOneWidget);
  });
}
