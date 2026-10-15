import 'package:africart_core/africart_core.dart';
import 'package:africart_core/testing.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vendor_app/main.dart';

const vendorUser = {
  'id': 'u2',
  'fullName': 'Njeri Wambui',
  'email': 'njeri@example.com',
  'phone': '+254711223344',
  'emailVerified': true,
  'phoneVerified': false,
  'status': 'ACTIVE',
  'roles': ['VENDOR'],
};

Map<String, Object?> vendorJson({String status = 'ACTIVE', bool isOpen = true, String? rejectionReason}) => {
  'status': status,
  'rejectionReason': rejectionReason,
  'shop': {
    'id': 's1',
    'name': 'Mama Njeri Groceries',
    'slug': 'mama-njeri',
    'isOpen': isOpen,
    'acceptingOrders': isOpen,
    'rating': {'average': 4.7, 'count': 212},
    'location': {'lat': -1.2833, 'lng': 36.8172},
    'locationLocked': status == 'ACTIVE',
    'operatingHours': [],
  },
  'documents': [
    {
      'id': 'd1',
      'type': 'NATIONAL_ID_FRONT',
      'reviewStatus': status == 'REJECTED' ? 'REJECTED' : 'APPROVED',
      'reviewNote': status == 'REJECTED' ? 'Photo is blurred' : null,
    },
  ],
};

final deadline = DateTime.now().toUtc().add(const Duration(minutes: 9)).toIso8601String();

final newOrder = {
  'orderVendorId': 'ov1',
  'orderNumber': 'AFC-2610-NEW001',
  'status': 'PENDING',
  'itemCount': 2,
  'subtotalCents': 6000,
  'payoutCents': 5400,
  'placedAt': '2026-10-05T10:00:00Z',
  'acceptDeadlineAt': deadline,
};

Map<String, Object?> orderDetail(String status) => {
  'orderVendorId': 'ov1',
  'orderNumber': 'AFC-2610-NEW001',
  'status': status,
  'placedAt': '2026-10-05T10:00:00Z',
  'acceptDeadlineAt': deadline,
  'customer': {'firstName': 'Wanjiku', 'area': 'Nairobi'},
  'items': [
    {'name': 'Sukuma wiki (bunch)', 'unitPriceCents': 3000, 'quantity': 2, 'lineTotalCents': 6000},
  ],
  'subtotalCents': 6000,
  'commissionCents': 600,
  'commissionBps': 1000,
  'payoutCents': 5400,
  'pickupCode': status == 'PENDING' ? null : '4821',
};

Map<String, FakeHandler> vendorRoutes({Map<String, Object?>? vendor}) => {
  ...sessionRoutes(vendorUser),
  'GET /vendors/me': (_) => (200, ok(vendor ?? vendorJson())),
  'GET /vendors/me/orders': (r) =>
      (200, ok(r.uri.queryParameters['status'] == 'PENDING' ? [newOrder] : [], meta: {'page': 1, 'limit': 50, 'total': 1})),
  'GET /wallets/me': (_) => (
    200,
    ok({
      'balanceCents': 18000,
      'pendingWithdrawalsCents': 0,
      'availableCents': 18000,
      'minimumWithdrawalCents': 10000,
      'earnings': {'todayCents': 5400, 'last7DaysCents': 18000, 'allTimeCents': 18000},
      'entries': [],
    }),
  ),
  'GET /categories': (_) => (
    200,
    ok([
      {
        'id': 2,
        'name': 'Groceries',
        'slug': 'groceries',
        'subcategories': [
          {'id': 12, 'name': 'Fruits & Vegetables', 'slug': 'fruits-vegetables'},
        ],
      },
    ]),
  ),
};

Future<FakeApi> startVendorApp(WidgetTester tester, Map<String, FakeHandler> routes, {FakePush? push}) async {
  final fake = FakeApi(routes);
  tester.view.physicalSize = const Size(1080, 2340);
  tester.view.devicePixelRatio = 2.6;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    ProviderScope(
      overrides: fakeApiOverrides(fake, AppKind.vendor, push: push),
      retry: (_, _) => null,
      child: const VendorApp(),
    ),
  );
  await tester.pumpAndSettle();
  return fake;
}

void main() {
  osmTilesEnabled = false; // no network in tests: maps draw pins only
  testWidgets('the dashboard shows the open switch, today’s numbers and the new order', (tester) async {
    await startVendorApp(tester, vendorRoutes());
    expect(find.text('Mama Njeri Groceries'), findsWidgets);
    expect(find.text('Open for orders'), findsOneWidget);
    expect(find.text('Earned today'), findsOneWidget);
    expect(find.text('KES 54'), findsNWidgets(2)); // earned today, and the new order's payout
    expect(find.text('AFC-2610-NEW001'), findsOneWidget);
    expect(find.text('New: accept or decline'), findsOneWidget);
  });

  testWidgets('a pending application cannot open the shop, and says why', (tester) async {
    await startVendorApp(tester, vendorRoutes(vendor: vendorJson(status: 'PENDING_APPROVAL', isOpen: false)));
    expect(find.text('Your application is being reviewed'), findsOneWidget);
    expect(find.text('You can open after approval.'), findsOneWidget);
    final toggle = tester.widget<SwitchListTile>(find.byType(SwitchListTile));
    expect(toggle.onChanged, isNull);
  });

  testWidgets('accepting an order shows the pickup code for the rider', (tester) async {
    var status = 'PENDING';
    final api = await startVendorApp(tester, {
      ...vendorRoutes(),
      'GET /vendors/me/orders/ov1': (_) => (200, ok(orderDetail(status))),
      'POST /vendors/me/orders/ov1/accept': (_) {
        status = 'ACCEPTED';
        return (200, ok(orderDetail(status), message: 'Order accepted.'));
      },
    });
    await tester.tap(find.text('AFC-2610-NEW001'));
    await tester.pumpAndSettle();
    expect(find.text('You receive'), findsOneWidget);
    expect(find.text('KES 54'), findsOneWidget);
    expect(find.text('Pickup code'), findsNothing);

    await tester.tap(find.text('Accept order'));
    await tester.pumpAndSettle();
    expect(api.calls('POST', '/vendors/me/orders/ov1/accept'), hasLength(1));
    expect(find.text('Pickup code'), findsOneWidget);
    expect(find.text('4821'), findsOneWidget);
    expect(find.text('Ready for pickup'), findsOneWidget);
  });

  testWidgets('declining needs a reason the customer will see', (tester) async {
    final api = await startVendorApp(tester, {
      ...vendorRoutes(),
      'GET /vendors/me/orders/ov1': (_) => (200, ok(orderDetail('PENDING'))),
      'POST /vendors/me/orders/ov1/reject': (_) => (200, ok(orderDetail('REJECTED'), message: 'Order declined.')),
    });
    await tester.tap(find.text('AFC-2610-NEW001'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Decline'));
    await tester.pumpAndSettle();
    final declineButton = find.widgetWithText(FilledButton, 'Decline');
    expect(tester.widget<FilledButton>(declineButton).onPressed, isNull);
    await tester.tap(find.text('Out of stock'));
    await tester.pumpAndSettle();
    await tester.tap(declineButton);
    await tester.pumpAndSettle();
    expect(api.calls('POST', '/vendors/me/orders/ov1/reject').single.data, {'reason': 'Out of stock'});
  });

  testWidgets('a new product is sent in cents, whole shillings only', (tester) async {
    final api = await startVendorApp(tester, {
      ...vendorRoutes(),
      'GET /vendors/me/products': (_) => (200, ok([], meta: {'page': 1, 'limit': 100, 'total': 0})),
      'POST /vendors/me/products': (_) => (
        201,
        ok({
          'id': 'p9',
          'name': 'Tomatoes 1kg',
          'price': {'amountCents': 12000},
          'status': 'PENDING_APPROVAL',
          'stockQuantity': 40,
          'reservedQuantity': 0,
          'approved': false,
          'images': [],
        }),
      ),
      'GET /vendors/me/products/p9': (_) => (
        200,
        ok({
          'id': 'p9',
          'name': 'Tomatoes 1kg',
          'price': {'amountCents': 12000},
          'category': {'id': 2, 'name': 'Groceries'},
          'subcategory': {'id': 12, 'name': 'Fruits & Vegetables'},
          'status': 'PENDING_APPROVAL',
          'stockQuantity': 40,
          'reservedQuantity': 0,
          'approved': false,
          'images': [],
        }),
      ),
    });
    await tester.tap(find.text('Products'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Add product'));
    await tester.pumpAndSettle();

    await tester.enterText(find.widgetWithText(TextFormField, 'Product name'), 'Tomatoes 1kg');
    await tester.enterText(find.widgetWithText(TextFormField, 'Price'), '120');
    await tester.enterText(find.widgetWithText(TextFormField, 'In stock'), '40');
    await tester.tap(find.byType(DropdownButtonFormField<int>).first);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Groceries').last);
    await tester.pumpAndSettle();
    await tester.tap(find.byType(DropdownButtonFormField<int>).last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Fruits & Vegetables').last);
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.widgetWithText(FilledButton, 'Add product'));
    await tester.tap(find.widgetWithText(FilledButton, 'Add product'));
    await tester.pumpAndSettle();

    expect(api.calls('POST', '/vendors/me/products').single.data, {
      'name': 'Tomatoes 1kg',
      'categoryId': 2,
      'subcategoryId': 12,
      'priceCents': 12000,
      'stockQuantity': 40,
      'lowStockThreshold': 5, // alert when 5 are left (the default)
    });
    expect(find.text('Edit product'), findsOneWidget); // next: add a photo
    expect(find.text('Waiting for review'), findsOneWidget);
  });

  testWidgets('a product gets sizes with their own price and stock, and shows when it is running low', (tester) async {
    Map<String, Object?> product({bool withOptions = false}) => {
      'id': 'p9',
      'name': 'T-shirt',
      'price': {'amountCents': withOptions ? 80000 : 90000},
      'category': {'id': 2, 'name': 'Groceries'},
      'subcategory': {'id': 12, 'name': 'Fruits & Vegetables'},
      'status': 'ACTIVE',
      'stockQuantity': withOptions ? 7 : 3,
      'reservedQuantity': 0,
      'approved': true,
      'images': [],
      'lowStockThreshold': 5,
      'lowStock': true,
      'optionName': withOptions ? 'Size' : null,
      'options': withOptions
          ? [
              {
                'id': 'o1',
                'label': 'M',
                'price': {'amountCents': 80000},
                'stockQuantity': 3,
                'reservedQuantity': 0,
              },
              {
                'id': 'o2',
                'label': 'L',
                'price': {'amountCents': 90000},
                'stockQuantity': 4,
                'reservedQuantity': 0,
              },
            ]
          : [],
    };
    var saved = false;
    final api = await startVendorApp(tester, {
      ...vendorRoutes(),
      'GET /vendors/me/products': (r) => (200, ok([product(withOptions: saved)], meta: {'page': 1, 'limit': 50, 'total': 1})),
      'GET /vendors/me/products/p9': (_) => (200, ok(product(withOptions: saved))),
      'PUT /vendors/me/products/p9/options': (_) {
        saved = true;
        return (200, ok(product(withOptions: true)));
      },
    });
    await tester.tap(find.text('Products'));
    await tester.pumpAndSettle();
    expect(find.text('Running low'), findsWidgets); // the filter and the product's badge
    await tester.tap(find.text('Running low').first);
    await tester.pumpAndSettle();
    expect(api.calls('GET', '/vendors/me/products').last.uri.queryParameters['lowStock'], 'true');

    await tester.tap(find.text('T-shirt'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Sold in sizes, weights or colours? Add options'));
    await tester.tap(find.text('Sold in sizes, weights or colours? Add options'));
    await tester.pumpAndSettle();

    // Starts with the product's own price and stock as the first option.
    final labels = find.widgetWithText(TextFormField, 'Option 1');
    await tester.enterText(labels, 'M');
    await tester.enterText(find.widgetWithText(TextFormField, 'Option 2'), 'L');
    final prices = find.widgetWithText(TextFormField, 'Price');
    final stocks = find.widgetWithText(TextFormField, 'In stock');
    await tester.enterText(prices.at(0), '800');
    await tester.enterText(stocks.at(0), '3');
    await tester.enterText(prices.at(1), '900');
    await tester.enterText(stocks.at(1), '4');
    await tester.ensureVisible(find.text('Save options'));
    await tester.tap(find.text('Save options'));
    await tester.pumpAndSettle();

    expect(api.calls('PUT', '/vendors/me/products/p9/options').single.data, {
      'optionName': 'Size',
      'options': [
        {'label': 'M', 'priceCents': 80000, 'stockQuantity': 3},
        {'label': 'L', 'priceCents': 90000, 'stockQuantity': 4},
      ],
    });
    // Back on the product: price and stock are now per size.
    expect(find.text('2 sizes'), findsOneWidget);
    expect(find.widgetWithText(TextFormField, 'Price'), findsNothing);
  });

  testWidgets('the shop makes its own promo code, and can stop it', (tester) async {
    var codes = <Map<String, Object?>>[];
    final api = await startVendorApp(tester, {
      ...vendorRoutes(),
      'GET /vendors/me/promo-codes': (_) => (200, ok(codes, meta: {'page': 1, 'limit': 50, 'total': codes.length})),
      'POST /vendors/me/promo-codes': (r) {
        final b = r.data as Map;
        codes = [
          {
            'id': 'c1',
            'code': '${b['code']}'.toUpperCase(),
            'summary': '10% off (up to KES 200)',
            'isActive': true,
            'uses': 0,
            'discountGivenCents': 0,
          },
        ];
        return (201, ok(codes.first));
      },
      'PATCH /vendors/me/promo-codes/c1': (r) {
        codes = [
          {...codes.first, 'isActive': (r.data as Map)['isActive']},
        ];
        return (200, ok(codes.first));
      },
    });
    await tester.tap(find.text('Account'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Promo codes'));
    await tester.pumpAndSettle();
    expect(find.text('No promo codes yet'), findsOneWidget);

    await tester.tap(find.text('New code'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextFormField, 'Code'), 'mama10');
    await tester.enterText(find.widgetWithText(TextFormField, 'Percent off'), '10');
    await tester.enterText(find.widgetWithText(TextFormField, 'Most it can take off (optional)'), '200');
    await tester.ensureVisible(find.text('Create code'));
    await tester.tap(find.text('Create code'));
    await tester.pumpAndSettle();
    expect(api.calls('POST', '/vendors/me/promo-codes').single.data, {'code': 'mama10', 'percent': 10, 'maxDiscountCents': 20000});

    expect(find.text('MAMA10'), findsOneWidget);
    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();
    expect(api.calls('PATCH', '/vendors/me/promo-codes/c1').single.data, {'isActive': false});
  });

  testWidgets('a new-order notification asks to be turned on, and tapping one opens the order', (tester) async {
    final push = FakePush();
    final api = await startVendorApp(tester, {
      ...vendorRoutes(),
      'POST /users/me/device-tokens': (_) => (200, ok(null)),
      'GET /vendors/me/orders/ov1': (_) => (200, ok(orderDetail('PENDING'))),
    }, push: push);
    expect(find.textContaining('New orders ring even when the app is closed'), findsOneWidget);
    await tester.tap(find.text('Turn on'));
    await tester.pumpAndSettle();
    expect(api.calls('POST', '/users/me/device-tokens'), hasLength(1));

    push.tap(const PushMessage(type: 'NEW_ORDER', data: {'orderVendorId': 'ov1'}));
    await tester.pumpAndSettle();
    expect(find.text('Accept order'), findsOneWidget);
  });

  group('shop colours', () {
    const green = {
      'primaryColor': '#0F7B5F',
      'secondaryColor': '#E8F5F0',
      'accentColor': '#F5A623',
      'buttonColor': '#0F7B5F',
      'textColor': '#16211D',
      'backgroundColor': '#FFFFFF',
    };
    const charcoal = {
      'primaryColor': '#2E3440',
      'secondaryColor': '#ECEFF4',
      'accentColor': '#88C0D0',
      'buttonColor': '#2E3440',
      'textColor': '#1B1F27',
      'backgroundColor': '#FFFFFF',
    };
    Map<String, Object?> settings({String source = 'PLATFORM_DEFAULT', bool custom = true, String? reason}) => {
      'source': source,
      'disabledReason': reason,
      'presetId': 1,
      'colors': green,
      'buttonTextColor': '#FFFFFF',
      'policy': {'allowCustomColors': custom, 'allowBackgroundColor': true, 'minContrastRatio': 4.5},
      'presets': [
        {'id': 1, 'name': 'AfriCart Green', 'isDefault': true, 'colors': green},
        {'id': 5, 'name': 'Charcoal', 'isDefault': false, 'colors': charcoal},
      ],
    };

    // Like the API: grey text on white fails, and a darker grey is suggested.
    (int, Object?) preview(RequestOptions r) {
      final unreadable = (r.data as Map)['textColor'] == '#CCCCCC';
      return (
        200,
        ok({
          'report': {
            'passes': !unreadable,
            'checks': [
              {
                'pair': 'textColor on backgroundColor',
                'ratio': unreadable ? 1.61 : 15.2,
                'required': 4.5,
                'pass': !unreadable,
                'advisory': false,
              },
            ],
            'warnings': <String>[],
            'suggestions': unreadable ? {'textColor': '#6A6A6A'} : <String, String>{},
          },
        }),
      );
    }

    Future<FakeApi> openColours(WidgetTester tester, Map<String, Object?> theme) async {
      final api = await startVendorApp(tester, {
        ...vendorRoutes(),
        'GET /vendors/me/theme': (_) => (200, ok(theme)),
        'POST /vendors/me/theme/preview': preview,
        'PUT /vendors/me/theme': (_) => (200, ok({...theme, 'source': 'CUSTOM'}, message: 'Theme applied.')),
      });
      await tester.tap(find.text('Opening hours')); // dashboard quick link to the shop profile
      await tester.pumpAndSettle();
      await tester.tap(find.text('Shop colours'));
      await tester.pumpAndSettle();
      return api;
    }

    // The page is a lazy list: scroll a row into existence before using it.
    Future<void> reveal(WidgetTester tester, Finder f, {bool up = false}) async {
      final page = find.byWidgetPredicate((w) => w is Scrollable && w.axisDirection == AxisDirection.down).last;
      await tester.scrollUntilVisible(f, up ? -150 : 150, scrollable: page);
      await tester.pumpAndSettle();
    }

    // Presets are a sideways row: scroll it until the preset is on screen.
    Future<void> revealPreset(WidgetTester tester, String name) async {
      await reveal(tester, find.textContaining('Start from a preset'));
      final row = find.byWidgetPredicate((w) => w is Scrollable && w.axisDirection == AxisDirection.right).first;
      await tester.scrollUntilVisible(find.text(name), 120, scrollable: row);
      await tester.pumpAndSettle();
    }

    Future<void> settleCheck(WidgetTester tester) async {
      await tester.pump(const Duration(milliseconds: 500)); // the check waits for typing to stop
      await tester.pumpAndSettle();
    }

    testWidgets('a preset is sent as the preset alone, and saved after the readability check', (tester) async {
      final api = await openColours(tester, settings());
      expect(find.text('Easy to read'), findsOneWidget);
      await reveal(tester, find.text('Save colours'));
      expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Save colours')).onPressed, isNull); // nothing changed

      await revealPreset(tester, 'Charcoal');
      await tester.tap(find.text('Charcoal'));
      await settleCheck(tester);
      expect(api.calls('POST', '/vendors/me/theme/preview').last.data, {'presetId': 5});

      await reveal(tester, find.text('Save colours'));
      await tester.tap(find.text('Save colours'));
      await tester.pumpAndSettle();
      expect(api.calls('PUT', '/vendors/me/theme').single.data, {'presetId': 5});
    });

    testWidgets('the colour picker has many colours to scroll through, in families', (tester) async {
      await openColours(tester, settings());
      await reveal(tester, find.text('Text'));
      await tester.tap(find.text('Text'));
      await tester.pumpAndSettle();
      expect(find.text('Kenya & AfriCart'), findsOneWidget);
      final list = find
          .descendant(
            of: find.byType(AlertDialog),
            matching: find.byWidgetPredicate((w) => w is Scrollable && w.axisDirection == AxisDirection.down),
          )
          .first;
      await tester.scrollUntilVisible(find.byTooltip('#F0F3F5'), 200, scrollable: list);
      expect(find.text('Blue greys'), findsOneWidget);
      // Each family is its own sideways row; choose the lightest blue grey.
      await tester.tap(find.byTooltip('#F0F3F5'));
      await tester.pumpAndSettle();
      expect(tester.widget<TextField>(find.widgetWithText(TextField, 'Exact colour (#RRGGBB)')).controller!.text, '#F0F3F5');
    });

    testWidgets('hard-to-read text blocks saving; the suggested colour fixes it', (tester) async {
      final api = await openColours(tester, settings());
      await reveal(tester, find.text('Text'));
      await tester.tap(find.text('Text'));
      await tester.pumpAndSettle();
      await tester.enterText(find.widgetWithText(TextField, 'Exact colour (#RRGGBB)'), '#cccccc');
      await tester.pumpAndSettle();
      await tester.tap(find.text('Use this colour'));
      await settleCheck(tester);

      expect(api.calls('POST', '/vendors/me/theme/preview').last.data, {'presetId': 1, 'textColor': '#CCCCCC'});
      await reveal(tester, find.textContaining('Hard to read'));
      expect(find.textContaining('Hard to read'), findsOneWidget);
      expect(find.text('Text on page background: 1.6:1 (needs 4.5:1)'), findsOneWidget);
      await reveal(tester, find.text('Save colours'));
      expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Save colours')).onPressed, isNull);

      await reveal(tester, find.textContaining('Use a readable text'), up: true);
      await tester.tap(find.textContaining('Use a readable text'));
      await settleCheck(tester);
      await reveal(tester, find.text('Easy to read'), up: true);
      expect(find.text('Easy to read'), findsOneWidget);
      await reveal(tester, find.text('Save colours'));
      await tester.tap(find.text('Save colours'));
      await tester.pumpAndSettle();
      expect(api.calls('PUT', '/vendors/me/theme').single.data, {'presetId': 1, 'textColor': '#6A6A6A'});
    });

    testWidgets('colours turned off by AfriCart show why, and cannot be edited', (tester) async {
      await openColours(tester, settings(source: 'DISABLED_BY_ADMIN', reason: 'Colours imitate another brand'));
      expect(find.text('AfriCart turned off your shop colours'), findsOneWidget);
      expect(find.textContaining('Colours imitate another brand'), findsOneWidget);
      expect(find.text('Save colours'), findsNothing);
      expect(find.text('Charcoal'), findsNothing);
    });

    testWidgets('when AfriCart allows presets only, single colours cannot be changed', (tester) async {
      await openColours(tester, settings(custom: false));
      expect(find.text('AfriCart currently allows the presets only.'), findsOneWidget);
      expect(find.text('Page background'), findsNothing);
      expect(find.text('Charcoal'), findsOneWidget);
    });
  });

  testWidgets('a seller writes to support, and a reply notification opens the chat', (tester) async {
    final push = FakePush();
    var conversations = <Map<String, Object?>>[];
    Map<String, Object?> conv(List<Map<String, Object?>> messages) => {
      'id': 'sc1',
      'app': 'VENDOR',
      'topic': 'PAYMENT',
      'subject': 'Payout not received',
      'status': 'OPEN',
      'lastMessage': {'from': messages.last['from'], 'body': messages.last['body']},
      'lastMessageAt': '2026-10-10T08:00:00Z',
      'unread': 0,
      'createdAt': '2026-10-10T08:00:00Z',
      'messages': messages,
    };
    final mine = {'id': 'm1', 'from': 'USER', 'agentName': null, 'body': 'Friday payout missing', 'createdAt': '2026-10-10T08:00:00Z'};
    final answer = {
      'id': 'm2',
      'from': 'SUPPORT',
      'agentName': 'Wanjiru',
      'body': 'Sent this morning, code QJK8X2.',
      'createdAt': '2026-10-10T09:00:00Z',
    };
    final api = await startVendorApp(tester, {
      ...vendorRoutes(),
      'GET /support/conversations': (_) => (200, ok(conversations)),
      'POST /support/conversations': (_) {
        conversations = [
          conv([mine]),
        ];
        return (201, ok(conversations.first));
      },
      'GET /support/conversations/sc1': (_) => (200, ok(conv(conversations.isEmpty ? [mine, answer] : [mine]))),
    }, push: push);

    await tester.tap(find.text('Account'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Help & support'));
    await tester.pumpAndSettle();
    expect(find.text('How can we help?'), findsOneWidget);

    await tester.tap(find.text('Write to support'));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(ChoiceChip, 'My shop'), findsOneWidget); // seller topics
    await tester.tap(find.widgetWithText(ChoiceChip, 'Payouts and fees'));
    await tester.enterText(find.widgetWithText(TextFormField, 'Title'), 'Payout not received');
    await tester.enterText(find.widgetWithText(TextFormField, 'Message'), 'Friday payout missing');
    await tester.tap(find.text('Send'));
    await tester.pumpAndSettle();
    expect(api.calls('POST', '/support/conversations').single.data, {
      'topic': 'PAYMENT',
      'subject': 'Payout not received',
      'message': 'Friday payout missing',
    });
    expect(find.text('Friday payout missing'), findsOneWidget); // the chat opened

    // Later: support answers and the phone notification is tapped.
    conversations = [];
    push.tap(const PushMessage(type: 'SUPPORT_REPLY', data: {'conversationId': 'sc1'}));
    await tester.pumpAndSettle();
    expect(find.text('Sent this morning, code QJK8X2.'), findsOneWidget);
    expect(find.text('Wanjiru · AfriCart support'), findsOneWidget);
  });

  testWidgets('a vendor with two branches switches between them (X-Shop-Id) and can ask for another', (tester) async {
    final branches = [
      {'id': 's1', 'name': 'Naivas Westlands', 'approvalStatus': 'APPROVED', 'county': 'Nairobi', 'isOpen': true},
      {'id': 's2', 'name': 'Naivas Nakuru', 'approvalStatus': 'APPROVED', 'county': 'Nakuru', 'isOpen': true},
    ];
    Map<String, Object?> profile(String id, String name) {
      final j = vendorJson();
      return {
        ...j,
        'shop': {...(j['shop']! as Map<String, Object?>), 'id': id, 'name': name, 'approvalStatus': 'APPROVED'},
        'branches': branches,
      };
    }

    final api = await startVendorApp(tester, {
      ...vendorRoutes(),
      'GET /vendors/me': (r) =>
          r.headers['X-Shop-Id'] == 's2' ? (200, ok(profile('s2', 'Naivas Nakuru'))) : (200, ok(profile('s1', 'Naivas Westlands'))),
      'POST /vendors/me/branches': (r) =>
          (201, ok({'id': 's3', 'name': (r.data as Map)['name'], 'approvalStatus': 'PENDING', 'county': 'Kiambu', 'isOpen': false})),
    });
    expect(find.text('Naivas Westlands'), findsWidgets);

    // Opened through the menu button itself: a tap on the app bar can land on a passing
    // overlay (the notification prompt), which made this test fail now and then.
    tester.state<PopupMenuButtonState<String>>(find.byType(PopupMenuButton<String>)).showButtonMenu();
    await tester.pumpAndSettle();
    expect(find.byType(CheckedPopupMenuItem<String>), findsNWidgets(2));
    await tester.tap(find.text('Naivas Nakuru').last);
    await tester.pumpAndSettle();
    expect(api.calls('GET', '/vendors/me').last.headers['X-Shop-Id'], 's2');
    expect(api.calls('GET', '/vendors/me/orders').last.headers['X-Shop-Id'], 's2'); // orders of that branch
    expect(find.text('Naivas Nakuru'), findsWidgets);

    await tester.tap(find.text('Account'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Branches'));
    await tester.pumpAndSettle();
    expect(find.text('Waiting for AfriCart approval'), findsNothing);
    await tester.tap(find.text('Add a branch'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextFormField, 'Branch name'), 'Naivas Thika');
    await tester.tap(find.text('Send for approval'));
    await tester.pumpAndSettle();
    expect(find.text('Choose a category'), findsOneWidget); // the form checks itself first
    expect(api.calls('POST', '/vendors/me/branches'), isEmpty);
  });
}
