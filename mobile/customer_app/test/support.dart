import 'package:africart_core/africart_core.dart';
import 'package:africart_core/testing.dart';

export 'package:africart_core/testing.dart';
import 'package:customer_app/data/google_sign_in.dart';
import 'package:customer_app/main.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';

typedef Handler = FakeHandler;

/// The phone's Google account picker, for tests. [token] null = the person closed the picker.
class FakeGoogle implements GoogleIdTokens {
  FakeGoogle({this.available = true, this.token = 'google-id-token'});
  @override
  final bool available;
  final String? token;
  @override
  Future<String?> idToken() async => token;
}

Map<String, Object?> userJson({bool emailVerified = true}) => {
  'id': 'u1',
  'fullName': 'Wanjiku Kamau',
  'email': 'wanjiku@example.com',
  'phone': '+254712345678',
  'emailVerified': emailVerified,
  'phoneVerified': false,
  'status': 'ACTIVE',
  'roles': ['CUSTOMER'],
};

const addressJson = {
  'id': 'a1',
  'label': 'Home',
  'location': {'lat': -1.2864, 'lng': 36.8219},
  'county': {'id': 47, 'name': 'Nairobi'},
  'addressLine': 'Kenyatta Avenue, ICEA Building',
  'isDefault': true,
};

Map<String, Object?> productJson({String id = 'p1', String name = 'Sukuma wiki', int cents = 5000}) => {
  'id': id,
  'name': name,
  'price': {'amountCents': cents, 'currency': 'KES'},
  'category': {'id': 2, 'name': 'Groceries'},
  'images': [],
  'inStock': true,
  'availableQuantity': 20,
  'shop': {
    'id': 's1',
    'name': 'Mama Njeri Groceries',
    'slug': 'mama-njeri',
    'distanceKm': 2.4,
    'openNow': true,
    'rating': {'average': 4.6, 'count': 18},
  },
};

Map<String, Object?> cartJson({int qty = 2, List<String> shopIssues = const [], bool canCheckout = true}) => {
  'shops': [
    {
      'shop': {'id': 's1', 'name': 'Mama Njeri Groceries', 'slug': 'mama-njeri', 'logoUrl': null, 'distanceKm': 2.4},
      'issues': shopIssues,
      'items': [
        {
          'id': 'c1',
          'productId': 'p1',
          'name': 'Sukuma wiki',
          'unitPrice': {'amountCents': 5000},
          'quantity': qty,
          'availableQuantity': 20,
          'lineTotalCents': 5000 * qty,
          'issues': [],
        },
      ],
      'subtotalCents': 5000 * qty,
    },
  ],
  'summary': {
    'itemCount': qty,
    'vendorCount': 1,
    'maxVendors': 5,
    'itemsSubtotalCents': 5000 * qty,
    'issues': [],
    'canCheckout': canCheckout,
  },
};

/// Routes a signed-in customer needs on any screen.
Map<String, Handler> signedInRoutes({bool emailVerified = true}) => {
  'POST /auth/refresh': (_) => (
    200,
    ok({
      'tokens': {'accessToken': 'access-1', 'refreshToken': 'refresh-2'},
    }),
  ),
  'GET /auth/me': (_) => (200, ok(userJson(emailVerified: emailVerified))),
  'GET /customers/me/addresses': (_) => (200, ok([addressJson])),
  'GET /cart': (_) => (200, ok(cartJson(qty: 0)..['shops'] = [])),
  'GET /notifications': (_) => (200, ok({'items': [], 'unread': 0})),
  'GET /categories': (_) => (
    200,
    ok([
      {'id': 2, 'name': 'Groceries', 'slug': 'groceries', 'subcategories': []},
    ]),
  ),
  'GET /advertisements': (_) => (200, ok({'countyId': 47, 'items': []})),
};

/// Starts the real app with a fake API. A saved refresh token means "already signed in".
Future<FakeApi> startApp(
  WidgetTester tester,
  Map<String, Handler> routes, {
  bool signedIn = true,
  FakePush? push,
  MemoryPreferenceStore? prefs,
  GoogleIdTokens? google,
  List<Override> overrides = const [],
}) async {
  final fake = FakeApi(routes);
  final dio = Dio(BaseOptions(validateStatus: (_) => true))..httpClientAdapter = fake;
  final tokens = MemoryTokenStore()..token = signedIn ? 'refresh-1' : null;
  const config = AppConfig(app: AppKind.customer, apiBaseUrl: 'http://api.test');
  tester.view.physicalSize = const Size(1080, 2340);
  tester.view.devicePixelRatio = 2.6;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        appConfigProvider.overrideWithValue(config),
        tokenStoreProvider.overrideWithValue(tokens),
        apiClientProvider.overrideWith((ref) => ApiClient(config: config, tokens: tokens, dio: dio)),
        // No real socket in tests; events are not needed for these screens.
        liveClientProvider.overrideWith((ref) => LiveClient(ref.watch(apiClientProvider))),
        pushTransportProvider.overrideWithValue(push ?? FakePush(available: false)),
        preferenceStoreProvider.overrideWithValue(prefs ?? MemoryPreferenceStore()),
        googleIdTokensProvider.overrideWithValue(google ?? FakeGoogle(available: false)),
        ...overrides,
      ],
      retry: (_, _) => null,
      child: const CustomerApp(),
    ),
  );
  await tester.pumpAndSettle();
  return fake;
}
