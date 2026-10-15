import 'account.dart';
import 'json.dart';

/// Why a cart line, shop or the whole cart cannot be checked out (codes from the API).
const cartIssueText = {
  'PRODUCT_UNAVAILABLE': 'No longer available',
  'OUT_OF_STOCK': 'Out of stock',
  'INSUFFICIENT_STOCK': 'Not enough in stock',
  'CHOOSE_OPTION': 'Choose a size or type again (the shop changed its options)',
  'SHOP_UNAVAILABLE': 'This shop is not available',
  'SHOP_CLOSED': 'Closed right now',
  'OUTSIDE_RADIUS': 'Too far from your delivery address',
  'TOO_MANY_VENDORS': 'Too many shops in one order',
};

String describeIssue(String code) => cartIssueText[code] ?? code;

class CartItem {
  const CartItem({
    required this.id,
    required this.productId,
    required this.name,
    required this.unitPriceCents,
    required this.quantity,
    required this.availableQuantity,
    required this.lineTotalCents,
    this.imageUrl,
    this.issues = const [],
  });
  factory CartItem.fromJson(Json j) => CartItem(
    id: '${j['id']}',
    productId: '${j['productId']}',
    name: '${j['name']}',
    imageUrl: asStringOrNull(j['imageUrl']),
    unitPriceCents: asInt(asJson(j['unitPrice'])['amountCents']),
    quantity: asInt(j['quantity']),
    availableQuantity: asInt(j['availableQuantity']),
    lineTotalCents: asInt(j['lineTotalCents']),
    issues: asStringList(j['issues']),
  );
  final String id;
  final String productId;
  final String name;
  final String? imageUrl;
  final int unitPriceCents;
  final int quantity;
  final int availableQuantity;
  final int lineTotalCents;
  final List<String> issues;
}

class CartShop {
  const CartShop({
    required this.shopId,
    required this.name,
    required this.slug,
    required this.items,
    required this.subtotalCents,
    this.logoUrl,
    this.distanceKm,
    this.issues = const [],
  });
  factory CartShop.fromJson(Json j) {
    final s = asJson(j['shop']);
    return CartShop(
      shopId: '${s['id']}',
      name: '${s['name']}',
      slug: '${s['slug']}',
      logoUrl: asStringOrNull(s['logoUrl']),
      distanceKm: asDoubleOrNull(s['distanceKm']),
      issues: asStringList(j['issues']),
      items: asJsonList(j['items']).map(CartItem.fromJson).toList(),
      subtotalCents: asInt(j['subtotalCents']),
    );
  }
  final String shopId;
  final String name;
  final String slug;
  final String? logoUrl;
  final double? distanceKm;
  final List<String> issues;
  final List<CartItem> items;
  final int subtotalCents;

  bool get hasIssues => issues.isNotEmpty || items.any((i) => i.issues.isNotEmpty);
}

class Cart {
  const Cart({
    required this.shops,
    required this.itemCount,
    required this.vendorCount,
    required this.maxVendors,
    required this.itemsSubtotalCents,
    required this.canCheckout,
    this.canSchedule = false,
    this.issues = const [],
  });
  factory Cart.fromJson(Object? json) {
    final j = asJson(json);
    final s = asJson(j['summary']);
    return Cart(
      shops: asJsonList(j['shops']).map(CartShop.fromJson).toList(),
      itemCount: asInt(s['itemCount']),
      vendorCount: asInt(s['vendorCount']),
      maxVendors: asInt(s['maxVendors'], 5),
      itemsSubtotalCents: asInt(s['itemsSubtotalCents']),
      canCheckout: asBool(s['canCheckout']),
      canSchedule: asBool(s['canSchedule']),
      issues: asStringList(s['issues']),
    );
  }
  static const empty = Cart(shops: [], itemCount: 0, vendorCount: 0, maxVendors: 5, itemsSubtotalCents: 0, canCheckout: false);

  final List<CartShop> shops;
  final int itemCount;
  final int vendorCount;
  final int maxVendors;
  final int itemsSubtotalCents;
  final bool canCheckout;

  /// Only "closed right now" is in the way: the order can be scheduled for later.
  final bool canSchedule;
  final List<String> issues;

  bool get isEmpty => shops.isEmpty;
  bool get hasIssues => issues.isNotEmpty || shops.any((s) => s.hasIssues);
}

class Quote {
  const Quote({
    required this.itemsSubtotalCents,
    required this.deliveryFeeCents,
    required this.serviceFeeCents,
    required this.totalCents,
    this.distanceKm,
    this.shopCount = 1,
    this.discountCents = 0,
    this.promoCode,
    this.promoSummary,
    this.scheduledFor,
  });
  factory Quote.fromJson(Object? json) {
    final j = asJson(json);
    final d = asJson(j['delivery']);
    final promo = j['promo'] == null ? null : asJson(j['promo']);
    return Quote(
      discountCents: asInt(j['discountCents']),
      scheduledFor: asDate(j['scheduledFor']),
      promoCode: promo == null ? null : asStringOrNull(promo['code']),
      promoSummary: promo == null ? null : asStringOrNull(promo['summary']),
      itemsSubtotalCents: asInt(j['itemsSubtotalCents']),
      deliveryFeeCents: asInt(j['deliveryFeeCents']),
      serviceFeeCents: asInt(j['serviceFeeCents']),
      totalCents: asInt(j['totalCents']),
      distanceKm: asDoubleOrNull(d['distanceKm']),
      shopCount: asInt(d['shopCount'], 1),
    );
  }
  final int itemsSubtotalCents;
  final int deliveryFeeCents;
  final int serviceFeeCents;
  final int totalCents;

  /// A promo code's discount on the items (UPDATE-7).
  final int discountCents;
  final String? promoCode;

  /// e.g. "10% off (up to KES 1,000)".
  final String? promoSummary;

  /// The chosen delivery slot's start (null = as soon as possible).
  final DateTime? scheduledFor;
  final double? distanceKm;
  final int shopCount;
}

/// One line of an order history list.
class OrderSummary {
  const OrderSummary({
    required this.id,
    required this.orderNumber,
    required this.status,
    required this.paymentStatus,
    required this.totalCents,
    required this.shopNames,
    required this.placedAt,
  });
  factory OrderSummary.fromJson(Json j) => OrderSummary(
    id: '${j['id']}',
    orderNumber: '${j['orderNumber']}',
    status: '${j['status']}',
    paymentStatus: '${j['paymentStatus']}',
    totalCents: asInt(j['totalCents']),
    shopNames: '${j['shops'] ?? ''}',
    placedAt: asDate(j['placedAt']) ?? DateTime.now(),
  );
  final String id;
  final String orderNumber;
  final String status;
  final String paymentStatus;
  final int totalCents;
  final String shopNames;
  final DateTime placedAt;
}

class OrderLine {
  const OrderLine({required this.name, required this.unitPriceCents, required this.quantity, required this.lineTotalCents});
  factory OrderLine.fromJson(Json j) => OrderLine(
    name: '${j['name']}',
    unitPriceCents: asInt(j['unitPriceCents']),
    quantity: asInt(j['quantity']),
    lineTotalCents: asInt(j['lineTotalCents']),
  );
  final String name;
  final int unitPriceCents;
  final int quantity;
  final int lineTotalCents;
}

class OrderShopPart {
  const OrderShopPart({
    required this.orderVendorId,
    required this.shopId,
    required this.shopName,
    required this.status,
    required this.subtotalCents,
    required this.items,
    this.rejectionReason,
  });
  factory OrderShopPart.fromJson(Json j) {
    final s = asJson(j['shop']);
    return OrderShopPart(
      orderVendorId: '${j['orderVendorId']}',
      shopId: '${s['id']}',
      shopName: '${s['name']}',
      status: '${j['status']}',
      subtotalCents: asInt(j['subtotalCents']),
      items: asJsonList(j['items']).map(OrderLine.fromJson).toList(),
      rejectionReason: asStringOrNull(j['rejectionReason']),
    );
  }
  final String orderVendorId;
  final String shopId;
  final String shopName;
  final String status;
  final int subtotalCents;
  final List<OrderLine> items;
  final String? rejectionReason;
}

class DeliveryStop {
  const DeliveryStop({required this.sequence, required this.type, required this.status, this.shopName, this.location});
  factory DeliveryStop.fromJson(Json j) => DeliveryStop(
    sequence: asInt(j['sequence']),
    type: '${j['type']}',
    status: '${j['status']}',
    shopName: asStringOrNull(j['shopName']),
    location: GeoPoint.fromJson(j['location']),
  );
  final int sequence;
  final String type;
  final String status;
  final String? shopName;

  /// Where the stop is (shops are public; the drop-off is the customer's own address).
  final GeoPoint? location;
}

class TimelineEntry {
  const TimelineEntry({required this.status, required this.at, this.note});
  factory TimelineEntry.fromJson(Json j) =>
      TimelineEntry(status: '${j['status']}', note: asStringOrNull(j['note']), at: asDate(j['at']) ?? DateTime.now());
  final String status;
  final String? note;
  final DateTime at;
}

class OrderDetail {
  const OrderDetail({
    required this.id,
    required this.orderNumber,
    required this.status,
    required this.paymentStatus,
    required this.placedAt,
    required this.itemsSubtotalCents,
    required this.deliveryFeeCents,
    required this.serviceFeeCents,
    required this.discountCents,
    required this.totalCents,
    required this.shops,
    required this.stops,
    required this.timeline,
    this.paymentDueAt,
    this.deliveryAddress,
    this.deliveryStatus,
    this.customerMayCancel = false,
    this.cancelReason,
    this.paidWith,
    this.paidByCard = false,
    this.promoCode,
    this.scheduledFor,
  });
  factory OrderDetail.fromJson(Object? json) {
    final j = asJson(json);
    final t = asJson(j['totals']);
    final d = asJson(j['delivery']);
    return OrderDetail(
      id: '${j['id']}',
      orderNumber: '${j['orderNumber']}',
      status: '${j['status']}',
      paymentStatus: '${j['paymentStatus']}',
      placedAt: asDate(j['placedAt']) ?? DateTime.now(),
      paymentDueAt: asDate(j['paymentDueAt']),
      itemsSubtotalCents: asInt(t['itemsSubtotalCents']),
      deliveryFeeCents: asInt(t['deliveryFeeCents']),
      serviceFeeCents: asInt(t['serviceFeeCents']),
      discountCents: asInt(t['discountCents']),
      totalCents: asInt(t['totalCents']),
      deliveryAddress: asStringOrNull(d['address']),
      deliveryStatus: asStringOrNull(d['status']),
      stops: asJsonList(d['stops']).map(DeliveryStop.fromJson).toList(),
      shops: asJsonList(j['shops']).map(OrderShopPart.fromJson).toList(),
      timeline: asJsonList(j['timeline']).map(TimelineEntry.fromJson).toList(),
      customerMayCancel: asBool(j['customerMayCancel']),
      cancelReason: asStringOrNull(j['cancelReason']),
      paidWith: asStringOrNull(asJson(j['paidWith'])['label']),
      paidByCard: asJson(j['paidWith'])['method'] == 'CARD',
      promoCode: asStringOrNull(asJson(j['promo'])['code']),
      scheduledFor: asDate(j['scheduledFor']),
    );
  }
  final String id;
  final String orderNumber;
  final String status;
  final String paymentStatus;

  /// "M-Pesa" or e.g. "Visa •••• 4242" once paid (refunds go back the same way).
  final String? paidWith;
  final bool paidByCard;

  /// The promo code used, if any.
  final String? promoCode;

  /// A one-hour delivery slot, when the customer scheduled one.
  final DateTime? scheduledFor;
  final DateTime placedAt;
  final DateTime? paymentDueAt;
  final int itemsSubtotalCents;
  final int deliveryFeeCents;
  final int serviceFeeCents;
  final int discountCents;
  final int totalCents;
  final String? deliveryAddress;
  final String? deliveryStatus;
  final List<DeliveryStop> stops;
  final List<OrderShopPart> shops;
  final List<TimelineEntry> timeline;
  final bool customerMayCancel;
  final String? cancelReason;

  bool get awaitingPayment => status == 'PENDING_PAYMENT';
  bool get isActive => !const {'DELIVERED', 'CANCELLED', 'FAILED', 'REFUNDED', 'DISPUTED'}.contains(status);
  bool get isDelivered => status == 'DELIVERED';
}

/// How an order is paid: M-Pesa (a PIN prompt on the phone) or a Visa/Mastercard card.
enum PaymentMethod { mpesa, card }

class Payment {
  const Payment({
    required this.paymentId,
    required this.orderId,
    required this.status,
    required this.amountCents,
    this.method = PaymentMethod.mpesa,
    this.phone,
    this.card,
    this.checkoutUrl,
    this.receipt,
    this.failureReason,
  });
  factory Payment.fromJson(Object? json) {
    final j = asJson(json);
    return Payment(
      paymentId: '${j['paymentId']}',
      orderId: '${j['orderId']}',
      status: '${j['status']}',
      amountCents: asInt(j['amountCents']),
      method: j['method'] == 'CARD' ? PaymentMethod.card : PaymentMethod.mpesa,
      phone: asStringOrNull(j['phone']),
      card: asStringOrNull(j['card']),
      checkoutUrl: asStringOrNull(j['checkoutUrl']),
      receipt: asStringOrNull(j['receipt']),
      failureReason: asStringOrNull(j['failureReason']),
    );
  }
  final String paymentId;
  final String orderId;
  final String status;
  final int amountCents;
  final PaymentMethod method;
  final String? phone;

  /// e.g. "Visa •••• 4242" (only the brand and last four digits are ever known).
  final String? card;

  /// The card company's secure page, while the payment can still be finished there.
  final String? checkoutUrl;
  final String? receipt;
  final String? failureReason;

  bool get isFinal => const {'SUCCESSFUL', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED', 'DUPLICATE'}.contains(status);
  bool get succeeded => status == 'SUCCESSFUL';
}

/// One-hour delivery slots for the cart, by day (scheduled delivery).
class DeliverySlots {
  const DeliverySlots({required this.days, this.shopsWithoutHours = const []});
  factory DeliverySlots.fromJson(Object? json) {
    final j = asJson(json);
    return DeliverySlots(
      days: [
        for (final d in asJsonList(j['days']))
          (date: '${d['date']}', starts: [for (final s in asJsonList(d['slots'])) asDate(s['start'])!]),
      ],
      shopsWithoutHours: [for (final s in asJsonList(j['shopsWithoutHours'])) '${s['name']}'],
    );
  }
  final List<({String date, List<DateTime> starts})> days;

  /// Shops that have not set opening hours (only orders for now).
  final List<String> shopsWithoutHours;
}

/// Which ways of paying the server offers right now.
class PaymentMethods {
  const PaymentMethods({this.mpesa = true, this.card = false, this.cardBrands = const []});
  factory PaymentMethods.fromJson(Object? json) {
    final j = asJson(json);
    final card = asJson(j['card']);
    return PaymentMethods(
      mpesa: asBool(asJson(j['mpesa'])['enabled'], true),
      card: asBool(card['enabled']),
      cardBrands: [for (final b in (card['brands'] is List ? card['brands'] as List : const [])) '$b'],
    );
  }
  final bool mpesa;
  final bool card;
  final List<String> cardBrands;
}

class RiderInfo {
  const RiderInfo({required this.name, this.phone, this.photoUrl, this.vehicle, this.plateNumber, this.ratingAverage});
  static RiderInfo? fromJson(Object? json) {
    if (json == null) return null;
    final j = asJson(json);
    final v = asJson(j['vehicle']);
    final desc = [v['color'], v['make'], v['type']].whereType<String>().join(' ').toLowerCase();
    return RiderInfo(
      name: '${j['name']}',
      phone: asStringOrNull(j['phone']),
      photoUrl: asStringOrNull(j['photoUrl']),
      vehicle: desc.isEmpty ? null : desc,
      plateNumber: asStringOrNull(v['plateNumber']),
      ratingAverage: asDoubleOrNull(asJson(j['rating'])['average']),
    );
  }

  final String name;
  final String? phone;
  final String? photoUrl;
  final String? vehicle;
  final String? plateNumber;
  final double? ratingAverage;
}

class Tracking {
  const Tracking({
    required this.orderId,
    required this.orderNumber,
    required this.status,
    required this.stops,
    this.deliveryStatus,
    this.rider,
    this.riderLocation,
    this.riderSeenAt,
    this.etaMinutes,
    this.deliveryPin,
    this.dropoff,
  });
  factory Tracking.fromJson(Object? json) {
    final j = asJson(json);
    final loc = asJson(j['riderLocation']);
    return Tracking(
      orderId: '${j['orderId']}',
      orderNumber: '${j['orderNumber']}',
      status: '${j['status']}',
      deliveryStatus: asStringOrNull(j['deliveryStatus']),
      rider: RiderInfo.fromJson(j['rider']),
      riderLocation: GeoPoint.fromJson(j['riderLocation']),
      riderSeenAt: asDate(loc['recordedAt']),
      etaMinutes: asIntOrNull(asJson(j['eta'])['minutes']),
      deliveryPin: asStringOrNull(j['deliveryPin']),
      stops: asJsonList(j['stops']).map(DeliveryStop.fromJson).toList(),
      dropoff: GeoPoint.fromJson(j['dropoff']),
    );
  }

  Tracking withRiderAt(GeoPoint point, DateTime at) => Tracking(
    orderId: orderId,
    orderNumber: orderNumber,
    status: status,
    deliveryStatus: deliveryStatus,
    rider: rider,
    riderLocation: point,
    riderSeenAt: at,
    etaMinutes: etaMinutes,
    deliveryPin: deliveryPin,
    stops: stops,
    dropoff: dropoff,
  );

  final String orderId;
  final String orderNumber;
  final String status;
  final String? deliveryStatus;
  final RiderInfo? rider;
  final GeoPoint? riderLocation;
  final DateTime? riderSeenAt;
  final int? etaMinutes;
  final String? deliveryPin;
  final List<DeliveryStop> stops;

  /// The customer's own delivery address (for their map).
  final GeoPoint? dropoff;
}

class RatableShop {
  const RatableShop({required this.shopId, required this.name, this.logoUrl, this.givenStars});
  factory RatableShop.fromJson(Json j) => RatableShop(
    shopId: '${j['shopId']}',
    name: '${j['name']}',
    logoUrl: asStringOrNull(j['logoUrl']),
    givenStars: asIntOrNull(asJson(j['rating'])['stars']),
  );
  final String shopId;
  final String name;
  final String? logoUrl;
  final int? givenStars;
}

/// A product received in the order, to review (UPDATE-10).
class RatableProduct {
  const RatableProduct({required this.productId, required this.name, this.imageUrl, this.givenStars});
  factory RatableProduct.fromJson(Json j) => RatableProduct(
    productId: '${j['productId']}',
    name: '${j['name']}',
    imageUrl: asStringOrNull(j['imageUrl']),
    givenStars: asIntOrNull(asJson(j['rating'])['stars']),
  );
  final String productId;
  final String name;
  final String? imageUrl;
  final int? givenStars;
}

/// What the customer may still rate for a delivered order (the rating window is a setting).
class RatingForm {
  const RatingForm({
    required this.orderId,
    required this.orderNumber,
    required this.canRate,
    required this.shops,
    this.canRateUntil,
    this.riderName,
    this.riderGivenStars,
    this.products = const [],
  });
  factory RatingForm.fromJson(Object? json) {
    final j = asJson(json);
    final r = j['rider'] == null ? null : asJson(j['rider']);
    return RatingForm(
      orderId: '${j['orderId']}',
      orderNumber: '${j['orderNumber']}',
      canRate: asBool(j['canRate']),
      canRateUntil: asDate(j['canRateUntil']),
      shops: asJsonList(j['shops']).map(RatableShop.fromJson).toList(),
      riderName: r == null ? null : '${r['name']}',
      riderGivenStars: r == null ? null : asIntOrNull(asJson(r['rating'])['stars']),
      products: asJsonList(j['products']).map(RatableProduct.fromJson).toList(),
    );
  }
  final String orderId;
  final String orderNumber;
  final bool canRate;
  final DateTime? canRateUntil;
  final List<RatableShop> shops;
  final String? riderName;
  final int? riderGivenStars;

  /// The products received, to review one by one.
  final List<RatableProduct> products;
}
