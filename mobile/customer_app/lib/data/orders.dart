import 'dart:async';

import 'package:africart_core/africart_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';

import 'cart.dart';

/// Price of the cart for one delivery address (items, delivery fee, service fee).
/// The price for the cart delivered to an address, with a promo code if one is applied.
final quoteProvider = FutureProvider.autoDispose.family<Quote, ({String addressId, String? promoCode, DateTime? deliverAt})>((
  ref,
  k,
) async {
  final res = await ref.watch(apiClientProvider).post('/orders/quote', {
    'addressId': k.addressId,
    'promoCode': ?k.promoCode,
    if (k.deliverAt != null) 'deliverAt': k.deliverAt!.toUtc().toIso8601String(),
  });
  return Quote.fromJson(res.data);
});

/// One-hour slots the cart's shops can all serve, for an address (scheduled delivery).
final deliverySlotsProvider = FutureProvider.autoDispose.family<DeliverySlots, String>((ref, addressId) async {
  return DeliverySlots.fromJson((await ref.watch(apiClientProvider).get('/orders/delivery-slots', query: {'addressId': addressId})).data);
});

/// M-Pesa, and cards when the server offers them (UPDATE-5).
final paymentMethodsProvider = FutureProvider.autoDispose<PaymentMethods>((ref) async {
  return PaymentMethods.fromJson((await ref.watch(apiClientProvider).get('/payments/methods')).data);
});

final ordersProvider = FutureProvider.autoDispose<List<OrderSummary>>((ref) async {
  final res = await ref.watch(apiClientProvider).get('/orders', query: {'limit': 50});
  return res.list.map(OrderSummary.fromJson).toList();
});

/// One order, kept current by live `order:status` events while it is on screen.
final orderProvider = FutureProvider.autoDispose.family<OrderDetail, String>((ref, id) async {
  final live = ref.watch(liveClientProvider)..watchOrder(id);
  final sub = live.orderStatus.where((e) => e.orderId == id).listen((_) => ref.invalidateSelf());
  ref.onDispose(() {
    sub.cancel();
    live.unwatchOrder(id);
  });
  final res = await ref.watch(apiClientProvider).get('/orders/$id');
  return OrderDetail.fromJson(res.data);
});

/// Rider, position, ETA and delivery PIN. The rider's position moves live.
final trackingProvider = StreamProvider.autoDispose.family<Tracking, String>((ref, id) async* {
  final api = ref.watch(apiClientProvider);
  final live = ref.watch(liveClientProvider)..watchOrder(id);
  ref.onDispose(() => live.unwatchOrder(id));
  var tracking = Tracking.fromJson((await api.get('/orders/$id/tracking')).data);
  yield tracking;
  final updates = StreamController<Tracking>();
  final subs = [
    live.riderLocation.where((e) => e.orderId == id).listen((e) {
      tracking = tracking.withRiderAt(e.point, e.at);
      updates.add(tracking);
    }),
    // A status change (rider assigned, out for delivery...) reloads everything.
    live.orderStatus.where((e) => e.orderId == id).listen((_) async {
      try {
        tracking = Tracking.fromJson((await api.get('/orders/$id/tracking')).data);
        updates.add(tracking);
      } on ApiException {
        // keep showing the last known state
      }
    }),
  ];
  ref.onDispose(() {
    for (final s in subs) {
      s.cancel();
    }
    updates.close();
  });
  yield* updates.stream;
});

class OrdersRepository {
  OrdersRepository(this.ref);
  final Ref ref;
  ApiClient get _api => ref.read(apiClientProvider);

  /// One tap = one order: the same key is sent if the request is retried.
  Future<OrderDetail> checkout({
    required String addressId,
    String? instructions,
    String? promoCode,
    DateTime? deliverAt,
    required String idempotencyKey,
  }) async {
    final res = await _api.post(
      '/orders/checkout',
      {
        'addressId': addressId,
        if (instructions != null && instructions.trim().isNotEmpty) 'deliveryInstructions': instructions.trim(),
        'promoCode': ?promoCode,
        if (deliverAt != null) 'deliverAt': deliverAt.toUtc().toIso8601String(),
      },
      {'Idempotency-Key': idempotencyKey},
    );
    ref.invalidate(cartProvider);
    ref.invalidate(ordersProvider);
    return OrderDetail.fromJson(res.data);
  }

  static String newIdempotencyKey() => const Uuid().v4();

  Future<Payment> payWithMpesa({required String orderId, String? phone, required String idempotencyKey}) async {
    final res = await _api.post('/payments/mpesa/stk-push', {'orderId': orderId, 'phone': ?phone}, {'Idempotency-Key': idempotencyKey});
    return Payment.fromJson(res.data);
  }

  /// Starts a card payment: the answer holds the link to the card company's secure page.
  Future<Payment> payWithCard({required String orderId, required String idempotencyKey}) async {
    final res = await _api.post('/payments/card', {'orderId': orderId}, {'Idempotency-Key': idempotencyKey});
    return Payment.fromJson(res.data);
  }

  Future<Payment> payment(String paymentId) async => Payment.fromJson((await _api.get('/payments/$paymentId')).data);

  Future<void> cancel(String orderId, String reason) async {
    await _api.post('/orders/$orderId/cancel', {'reason': reason});
    ref.invalidate(orderProvider(orderId));
    ref.invalidate(ordersProvider);
  }

  Future<RatingForm> ratingForm(String orderId) async => RatingForm.fromJson((await _api.get('/orders/$orderId/ratings')).data);

  Future<String?> rate(
    String orderId, {
    required Map<String, (int, String?)> shops,
    Map<String, (int, String?)> products = const {},
    (int, String?)? rider,
  }) async {
    final res = await _api.post('/orders/$orderId/ratings', {
      'shops': [
        for (final e in shops.entries)
          {'shopId': e.key, 'stars': e.value.$1, if (e.value.$2 != null && e.value.$2!.trim().isNotEmpty) 'review': e.value.$2!.trim()},
      ],
      if (products.isNotEmpty)
        'products': [
          for (final e in products.entries)
            {
              'productId': e.key,
              'stars': e.value.$1,
              if (e.value.$2 != null && e.value.$2!.trim().isNotEmpty) 'review': e.value.$2!.trim(),
            },
        ],
      if (rider != null) 'rider': {'stars': rider.$1, if (rider.$2 != null && rider.$2!.trim().isNotEmpty) 'review': rider.$2!.trim()},
    });
    return res.message;
  }
}

final ordersRepositoryProvider = Provider<OrdersRepository>(OrdersRepository.new);

/// A product's verified reviews (UPDATE-10): the first few, for the product page.
final productReviewsProvider = FutureProvider.autoDispose.family<ReviewPage, String>((ref, productId) async {
  final res = await ref.watch(apiClientProvider).get('/products/$productId/reviews', query: {'limit': 5});
  return ReviewPage.fromJson(res.data);
});
