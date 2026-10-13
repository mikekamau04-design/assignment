import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:africart_core/africart_core.dart';
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';

/// Answers like the AfriCart API and records every request.
class FakeApi implements HttpClientAdapter {
  FakeApi(this.handler);
  final FutureOr<(int, Object?)> Function(RequestOptions r) handler;
  final requests = <RequestOptions>[];

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    requests.add(options);
    final (status, body) = await handler(options);
    return ResponseBody.fromString(
      jsonEncode(body),
      status,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

Map<String, Object?> ok(Object? data) => {'success': true, 'data': data};
Map<String, Object?> fail(String code, [String message = 'Refused']) => {
  'success': false,
  'errorCode': code,
  'message': message,
  'requestId': 'req-1',
};

(ApiClient, FakeApi, MemoryTokenStore) client(FutureOr<(int, Object?)> Function(RequestOptions r) handler) {
  final fake = FakeApi(handler);
  final dio = Dio(BaseOptions(validateStatus: (_) => true))..httpClientAdapter = fake;
  final tokens = MemoryTokenStore();
  final api = ApiClient(
    config: const AppConfig(app: AppKind.customer, apiBaseUrl: 'http://api.test'),
    tokens: tokens,
    dio: dio,
  );
  return (api, fake, tokens);
}

void main() {
  group('validation mirrors the API', () {
    test('accepts the ways Kenyans type phone numbers', () {
      for (final input in ['0712 345 678', '712345678', '254712345678', '+254 712-345-678', '0110 123456']) {
        expect(normalizeKenyanPhone(input), isNotNull, reason: input);
      }
      expect(normalizeKenyanPhone('0712 345 678'), '+254712345678');
      expect(normalizeKenyanPhone('0812345678'), isNull); // not a mobile prefix
      expect(normalizeKenyanPhone('+256712345678'), isNull); // Uganda
    });

    test('password rules, names and codes', () {
      expect(Validators.newPassword('short1'), contains('at least 8'));
      expect(Validators.newPassword('onlyletters'), contains('letters and numbers'));
      expect(Validators.newPassword('Nairobi123'), contains('too common'));
      expect(Validators.newPassword('Safari2026pass'), isNull);
      expect(Validators.fullName("Wanjiku O'Neill-Kamau"), isNull);
      expect(Validators.fullName('R2D2'), isNotNull);
      expect(Validators.sixDigitCode('12345'), isNotNull);
      expect(Validators.sixDigitCode(' 123456 '), isNull);
      expect(Validators.email('wanjiku@example.co.ke'), isNull);
      expect(Validators.email('wanjiku@'), isNotNull);
    });
  });

  group('formatting', () {
    test('money is cents, with decimals only when needed', () {
      expect(formatKes(450000), 'KES 4,500');
      expect(formatKes(4550), 'KES 45.50');
    });

    test('dates are Nairobi time whatever the phone zone', () {
      final t = DateTime.utc(2026, 10, 4, 21, 30);
      expect(formatDateTime(t), '5 Oct 2026, 00:30');
      expect(humanize('OUT_FOR_DELIVERY'), 'Out for delivery');
      expect(formatDistance(0.45), '450 m');
      expect(formatDistance(2.43), '2.4 km');
    });
  });

  group('models read real API responses', () {
    test('a product with its shop', () {
      final p = Product.fromJson(
        jsonDecode('''{"id":"p1","name":"Mangoes","description":"Fresh","price":{"amountCents":5000,"currency":"KES"},
        "category":{"id":2,"name":"Groceries"},"subcategory":{"id":12,"name":"Fruits & Vegetables"},
        "images":[{"id":"i1","url":"https://media.test/a.webp","width":800,"height":600}],"inStock":true,"availableQuantity":20,
        "status":"ACTIVE","shop":{"id":"s1","name":"Mama Njeri","slug":"mama-njeri","logoUrl":null,"distanceKm":2.4,"openNow":true,
        "rating":{"average":4.5,"count":12}}}''') as Map<String, dynamic>,
      );
      expect(p.priceCents, 5000);
      expect(p.imageUrl, 'https://media.test/a.webp');
      expect(p.shop.distanceKm, 2.4);
      expect(p.shop.rating.count, 12);
    });

    test('a cart with an issue, and an order with its timeline', () {
      final cart = Cart.fromJson(
        jsonDecode('''{"shops":[{"shop":{"id":"s1","name":"Grocer","slug":"g","logoUrl":null,
        "acceptingOrders":false,"distanceKm":null,"withinRadius":null},"issues":["SHOP_CLOSED"],"items":[{"id":"c1","productId":"p1",
        "name":"Kale","imageUrl":null,"unitPrice":{"amountCents":10000,"currency":"KES"},"quantity":2,"availableQuantity":10,
        "lineTotalCents":20000,"issues":[]}],"subtotalCents":20000}],"summary":{"itemCount":2,"vendorCount":1,"maxVendors":5,
        "itemsSubtotalCents":0,"currency":"KES","issues":[],"canCheckout":false,"radiusChecked":false}}'''),
      );
      expect(cart.hasIssues, isTrue);
      expect(describeIssue(cart.shops.first.issues.first), 'Closed right now');
      expect(cart.shops.first.items.first.unitPriceCents, 10000);

      final order = OrderDetail.fromJson(
        jsonDecode('''{"id":"o1","orderNumber":"AFC-2610-C46C8T","status":"PAYMENT_CONFIRMED",
        "paymentStatus":"SUCCESSFUL","placedAt":"2026-10-04T12:27:19.572Z","totals":{"itemsSubtotalCents":30000,"deliveryFeeCents":24500,
        "serviceFeeCents":0,"discountCents":0,"totalCents":54500},"delivery":{"address":"Kenyatta Avenue","status":"ASSIGNED",
        "stops":[{"sequence":1,"type":"PICKUP","status":"PENDING","shopName":"Grocer"}]},"shops":[],
        "timeline":[{"status":"PENDING_PAYMENT","note":"Order placed","at":"2026-10-04T12:27:19.572Z"}],"customerMayCancel":true}'''),
      );
      expect(order.totalCents, 54500);
      expect(order.stops.single.shopName, 'Grocer');
      expect(order.isActive, isTrue);
      expect(order.timeline.single.note, 'Order placed');
    });
  });

  group('API client', () {
    test('unwraps the envelope and reports refusals with field messages', () async {
      final (api, fake, _) = client(
        (r) => r.path.endsWith('/categories')
            ? (
                200,
                {
                  'success': true,
                  'data': [
                    {'id': 1, 'name': 'Food', 'slug': 'food', 'subcategories': []},
                  ],
                  'meta': {'page': 1},
                },
              )
            : (
                422,
                {
                  ...fail('VALIDATION_ERROR', 'The request contains invalid data.'),
                  'details': [
                    {'field': 'phone', 'message': 'Enter a valid Kenyan mobile number'},
                  ],
                },
              ),
      );
      final res = await api.get('/categories', query: {'q': '', 'page': 1});
      expect(res.list.single['name'], 'Food');
      expect(fake.requests.first.uri.toString(), 'http://api.test/api/v1/categories?page=1');

      final err = await api.post('/auth/register/customer', {}).then<Object?>((_) => null).catchError((Object e) => e);
      expect(err, isA<ApiException>());
      final e = err! as ApiException;
      expect(e.errorCode, 'VALIDATION_ERROR');
      expect(e.fieldErrors['phone'], 'Enter a valid Kenyan mobile number');
      expect(e.requestId, 'req-1');
    });

    test('refreshes an expired token once for simultaneous requests, then retries them', () async {
      var current = 'old';
      var refreshes = 0;
      final (api, fake, tokens) = client((r) async {
        if (r.path.endsWith('/auth/refresh')) {
          refreshes++;
          await Future<void>.delayed(const Duration(milliseconds: 20));
          current = 'new';
          return (
            200,
            ok({
              'tokens': {'accessToken': 'new', 'refreshToken': 'refresh-2'},
            }),
          );
        }
        return r.headers['Authorization'] == 'Bearer $current' && current == 'new'
            ? (200, ok({'fine': true}))
            : (401, fail('TOKEN_EXPIRED'));
      });
      await tokens.saveRefreshToken('refresh-1');
      api.accessToken = 'old';
      final results = await Future.wait([api.get('/cart'), api.get('/orders'), api.get('/users/me')]);
      expect(results.map((r) => r.json['fine']), [true, true, true]);
      expect(refreshes, 1);
      expect(tokens.token, 'refresh-2'); // rotated
      expect(fake.requests.where((r) => r.path.endsWith('/auth/refresh')).single.data, {'refreshToken': 'refresh-1'});
    });

    test('ends the session when the refresh token is refused, but not when offline', () async {
      final (api, _, tokens) = client(
        (r) => r.path.endsWith('/auth/refresh') ? (401, fail('REFRESH_TOKEN_INVALID')) : (401, fail('TOKEN_EXPIRED')),
      );
      await tokens.saveRefreshToken('stolen');
      var ended = 0;
      api.sessionEnded.listen((_) => ended++);
      await expectLater(api.get('/cart'), throwsA(isA<ApiException>().having((e) => e.status, 'status', 401)));
      await Future<void>.delayed(Duration.zero);
      expect(ended, 1);
      expect(tokens.token, isNull);

      final (offline, _, offlineTokens) = client((r) => throw DioException.connectionError(requestOptions: r, reason: 'offline'));
      await offlineTokens.saveRefreshToken('keep-me');
      await expectLater(offline.get('/cart'), throwsA(isA<ApiException>().having((e) => e.isNetwork, 'network', true)));
      expect(offlineTokens.token, 'keep-me');
    });

    test('uses the new access token straight after sign-in (no extra refresh)', () async {
      final (api, fake, tokens) = client(
        (r) => r.headers['Authorization'] == 'Bearer fresh' ? (200, ok({'id': 'u1'})) : (401, fail('UNAUTHENTICATED')),
      );
      await api.startSession('fresh', 'refresh-1');
      expect(api.accessToken, 'fresh');
      expect(tokens.token, 'refresh-1');
      await api.get('/auth/me');
      expect(fake.requests.map((r) => r.path), ['http://api.test/api/v1/auth/me']);
    });

    test('never refreshes on a wrong password', () async {
      final (api, fake, tokens) = client((r) => (401, fail('INVALID_CREDENTIALS', 'Incorrect email/phone or password.')));
      await tokens.saveRefreshToken('r');
      await expectLater(api.post('/auth/login', {}), throwsA(isA<ApiException>()));
      expect(fake.requests.where((r) => r.path.endsWith('/auth/refresh')), isEmpty);
    });
  });
}
