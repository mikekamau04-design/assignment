import 'package:africart_core/africart_core.dart';

/// Vendor account states (the admin decides; the vendor can only see them).
const vendorStatusText = {
  'PENDING_APPROVAL': 'Waiting for approval',
  'ACTIVE': 'Approved',
  'REJECTED': 'Not approved',
  'SUSPENDED': 'Suspended',
};

class ShopDocument {
  const ShopDocument({required this.id, required this.type, required this.reviewStatus, this.reviewNote});
  factory ShopDocument.fromJson(Json j) => ShopDocument(
    id: '${j['id']}',
    type: '${j['type']}',
    reviewStatus: '${j['reviewStatus']}',
    reviewNote: asStringOrNull(j['reviewNote']),
  );
  final String id;
  final String type;
  final String reviewStatus;
  final String? reviewNote;

  String get label => switch (type) {
    'NATIONAL_ID_FRONT' => 'National ID (front)',
    'NATIONAL_ID_BACK' => 'National ID (back)',
    'BUSINESS_PERMIT' => 'Business permit',
    _ => humanize(type),
  };
}

class HoursEntry {
  const HoursEntry({required this.dayOfWeek, required this.opens, required this.closes, this.closed = false});
  factory HoursEntry.fromJson(Json j) => HoursEntry(
    dayOfWeek: asInt(j['dayOfWeek']),
    opens: '${j['opens'] ?? '08:00'}'.substring(0, 5),
    closes: '${j['closes'] ?? '18:00'}'.substring(0, 5),
    closed: asBool(j['closed']),
  );
  final int dayOfWeek;
  final String opens;
  final String closes;
  final bool closed;

  HoursEntry copyWith({String? opens, String? closes, bool? closed}) =>
      HoursEntry(dayOfWeek: dayOfWeek, opens: opens ?? this.opens, closes: closes ?? this.closes, closed: closed ?? this.closed);
  Json toJson() => {'dayOfWeek': dayOfWeek, 'opens': opens, 'closes': closes, 'closed': closed};
}

/// GET /vendors/me: the application, the shop and the documents.
class VendorProfile {
  const VendorProfile({
    required this.status,
    required this.shopId,
    required this.shopName,
    required this.slug,
    required this.isOpen,
    required this.acceptingOrders,
    required this.rating,
    required this.documents,
    required this.hours,
    this.rejectionReason,
    this.description,
    this.phone,
    this.category,
    this.logoUrl,
    this.bannerUrl,
    this.address,
    this.county,
    this.location,
    this.locationLocked = false,
    this.pendingLocationChange = false,
    this.approvalStatus = 'APPROVED',
    this.approvalNote,
    this.branches = const [],
  });

  factory VendorProfile.fromJson(Object? json) {
    final j = asJson(json);
    final s = asJson(j['shop']);
    return VendorProfile(
      status: '${j['status']}',
      rejectionReason: asStringOrNull(j['rejectionReason']),
      shopId: '${s['id']}',
      shopName: '${s['name']}',
      slug: '${s['slug']}',
      description: asStringOrNull(s['description']),
      phone: asStringOrNull(s['phone']),
      category: IdName.fromJson(s['category']),
      isOpen: asBool(s['isOpen']),
      acceptingOrders: asBool(s['acceptingOrders']),
      logoUrl: asStringOrNull(s['logoUrl']),
      bannerUrl: asStringOrNull(s['bannerUrl']),
      rating: RatingSummary.fromJson(s['rating']),
      location: GeoPoint.fromJson(s['location']),
      locationLocked: asBool(s['locationLocked']),
      county: IdName.fromJson(s['county']),
      address: asStringOrNull(s['address']),
      hours: asJsonList(s['operatingHours']).map(HoursEntry.fromJson).toList(),
      pendingLocationChange: s['pendingLocationChange'] != null,
      documents: asJsonList(j['documents']).map(ShopDocument.fromJson).toList(),
      approvalStatus: asStringOrNull(s['approvalStatus']) ?? 'APPROVED',
      approvalNote: asStringOrNull(s['approvalNote']),
      branches: asJsonList(j['branches']).map(Branch.fromJson).toList(),
    );
  }

  /// This branch's approval: the first shop is approved with the account; new branches wait.
  final String approvalStatus;
  final String? approvalNote;

  /// All of the vendor's shops (one account, one wallet).
  final List<Branch> branches;
  bool get branchPending => approvalStatus == 'PENDING';

  final String status;
  final String? rejectionReason;
  final String shopId;
  final String shopName;
  final String slug;
  final String? description;
  final String? phone;
  final IdName? category;
  final bool isOpen;
  final bool acceptingOrders;
  final String? logoUrl;
  final String? bannerUrl;
  final RatingSummary rating;
  final GeoPoint? location;
  final bool locationLocked;
  final IdName? county;
  final String? address;
  final List<HoursEntry> hours;
  final bool pendingLocationChange;
  final List<ShopDocument> documents;

  bool get approved => status == 'ACTIVE';
}

/// One size, weight or colour of a product, with its own price and stock.
class VendorProductOption {
  const VendorProductOption({
    required this.id,
    required this.label,
    required this.priceCents,
    required this.stockQuantity,
    this.reservedQuantity = 0,
  });
  factory VendorProductOption.fromJson(Json j) => VendorProductOption(
    id: '${j['id']}',
    label: '${j['label']}',
    priceCents: asInt(asJson(j['price'])['amountCents']),
    stockQuantity: asInt(j['stockQuantity']),
    reservedQuantity: asInt(j['reservedQuantity']),
  );
  final String id;
  final String label;
  final int priceCents;
  final int stockQuantity;
  final int reservedQuantity;
  int get available => stockQuantity - reservedQuantity;
}

class VendorProduct {
  const VendorProduct({
    required this.id,
    required this.name,
    required this.priceCents,
    required this.status,
    required this.stockQuantity,
    required this.reservedQuantity,
    required this.approved,
    this.description,
    this.category,
    this.subcategory,
    this.images = const [],
    this.sku,
    this.moderationReason,
    this.optionName,
    this.options = const [],
    this.lowStockThreshold = 5,
    this.lowStock = false,
  });
  factory VendorProduct.fromJson(Json j) => VendorProduct(
    id: '${j['id']}',
    name: '${j['name']}',
    description: asStringOrNull(j['description']),
    priceCents: asInt(asJson(j['price'])['amountCents']),
    category: IdName.fromJson(j['category']),
    subcategory: IdName.fromJson(j['subcategory']),
    images: asJsonList(j['images']).map((i) => (id: '${i['id']}', url: '${i['url']}')).toList(),
    status: '${j['status']}',
    stockQuantity: asInt(j['stockQuantity']),
    reservedQuantity: asInt(j['reservedQuantity']),
    approved: asBool(j['approved']),
    sku: asStringOrNull(j['sku']),
    moderationReason: asStringOrNull(j['moderationReason']),
    optionName: asStringOrNull(j['optionName']),
    options: asJsonList(j['options']).map(VendorProductOption.fromJson).toList(),
    lowStockThreshold: asInt(j['lowStockThreshold'], 5),
    lowStock: asBool(j['lowStock']),
  );
  final String id;
  final String name;
  final String? description;
  final int priceCents;
  final IdName? category;
  final IdName? subcategory;
  final List<({String id, String url})> images;
  final String status;
  final int stockQuantity;
  final int reservedQuantity;
  final bool approved;
  final String? sku;
  final String? moderationReason;
  final String? optionName;
  final List<VendorProductOption> options;

  /// Alert when stock left for sale falls to this level (0 = no alerts).
  final int lowStockThreshold;

  /// At or below that level now (the product, or one of its options).
  final bool lowStock;

  String? get imageUrl => images.isEmpty ? null : images.first.url;
}

/// Product statuses in the vendor's words.
const productStatusText = {
  'PENDING_APPROVAL': 'Waiting for review',
  'ACTIVE': 'On sale',
  'INACTIVE': 'Hidden',
  'OUT_OF_STOCK': 'Out of stock',
  'SUSPENDED': 'Suspended by AfriCart',
};

class VendorOrderSummary {
  const VendorOrderSummary({
    required this.orderVendorId,
    required this.orderNumber,
    required this.status,
    required this.itemCount,
    required this.subtotalCents,
    required this.payoutCents,
    required this.placedAt,
    this.acceptDeadlineAt,
    this.scheduledFor,
  });
  factory VendorOrderSummary.fromJson(Json j) => VendorOrderSummary(
    orderVendorId: '${j['orderVendorId']}',
    orderNumber: '${j['orderNumber']}',
    status: '${j['status']}',
    itemCount: asInt(j['itemCount']),
    subtotalCents: asInt(j['subtotalCents']),
    payoutCents: asInt(j['payoutCents']),
    placedAt: asDate(j['placedAt']) ?? DateTime.now(),
    acceptDeadlineAt: asDate(j['acceptDeadlineAt']),
    scheduledFor: asDate(j['scheduledFor']),
  );
  final String orderVendorId;
  final String orderNumber;
  final String status;
  final int itemCount;
  final int subtotalCents;
  final int payoutCents;
  final DateTime placedAt;
  final DateTime? acceptDeadlineAt;

  /// The customer's delivery slot (scheduled orders); prepare in time for it.
  final DateTime? scheduledFor;
}

/// One shop's part of an order. Customers' exact addresses are never shown to shops.
class VendorOrder {
  const VendorOrder({
    required this.orderVendorId,
    required this.orderNumber,
    required this.status,
    required this.placedAt,
    required this.items,
    required this.subtotalCents,
    required this.commissionCents,
    required this.commissionBps,
    required this.payoutCents,
    this.shopDiscountCents = 0,
    this.scheduledFor,
    this.acceptDeadlineAt,
    this.customerFirstName,
    this.customerArea,
    this.rejectionReason,
    this.rider,
    this.pickupCode,
  });
  factory VendorOrder.fromJson(Object? json) {
    final j = asJson(json);
    final c = asJson(j['customer']);
    return VendorOrder(
      orderVendorId: '${j['orderVendorId']}',
      orderNumber: '${j['orderNumber']}',
      status: '${j['status']}',
      placedAt: asDate(j['placedAt']) ?? DateTime.now(),
      acceptDeadlineAt: asDate(j['acceptDeadlineAt']),
      customerFirstName: asStringOrNull(c['firstName']),
      customerArea: asStringOrNull(c['area']),
      items: asJsonList(j['items']).map(OrderLine.fromJson).toList(),
      subtotalCents: asInt(j['subtotalCents']),
      commissionCents: asInt(j['commissionCents']),
      commissionBps: asInt(j['commissionBps']),
      payoutCents: asInt(j['payoutCents']),
      shopDiscountCents: asInt(j['shopDiscountCents']),
      scheduledFor: asDate(j['scheduledFor']),
      rejectionReason: asStringOrNull(j['rejectionReason']),
      rider: RiderInfo.fromJson(j['rider']),
      pickupCode: asStringOrNull(j['pickupCode']),
    );
  }
  final String orderVendorId;
  final String orderNumber;
  final String status;
  final DateTime placedAt;
  final DateTime? acceptDeadlineAt;
  final String? customerFirstName;
  final String? customerArea;
  final List<OrderLine> items;
  final int subtotalCents;
  final int commissionCents;
  final int commissionBps;
  final int payoutCents;

  /// This shop's own promo code on the order (it comes off the payout).
  final int shopDiscountCents;

  /// The customer's delivery slot (scheduled orders).
  final DateTime? scheduledFor;
  final String? rejectionReason;
  final RiderInfo? rider;
  final String? pickupCode;
}

const vendorOrderStatusText = {
  'PENDING': 'New: accept or decline',
  'ACCEPTED': 'Accepted',
  'PREPARING': 'Preparing',
  'READY_FOR_PICKUP': 'Ready for the rider',
  'PICKED_UP': 'Collected by the rider',
  'REJECTED': 'Declined',
  'CANCELLED': 'Cancelled',
};

// ---- Shop colours ------------------------------------------------------------------------

/// The six colours of a shop theme, in the API's names, in the order they are edited.
const themeFields = ['primaryColor', 'secondaryColor', 'accentColor', 'buttonColor', 'textColor', 'backgroundColor'];

Map<String, String> _colorMap(Object? json) => {
  for (final e in asJson(json).entries)
    if (e.value != null) e.key: '${e.value}'.toUpperCase(),
};

class ThemePreset {
  const ThemePreset({required this.id, required this.name, required this.colors, this.isDefault = false});
  factory ThemePreset.fromJson(Json j) =>
      ThemePreset(id: asInt(j['id']), name: '${j['name']}', isDefault: j['isDefault'] == true, colors: _colorMap(j['colors']));
  final int id;
  final String name;
  final bool isDefault;
  final Map<String, String> colors;
}

/// What AfriCart allows (set by the Super Admin).
class ThemePolicy {
  const ThemePolicy({this.allowCustomColors = true, this.allowBackgroundColor = true, this.minContrastRatio = 4.5});
  factory ThemePolicy.fromJson(Object? json) {
    final j = asJson(json);
    return ThemePolicy(
      allowCustomColors: j['allowCustomColors'] != false,
      allowBackgroundColor: j['allowBackgroundColor'] != false,
      minContrastRatio: asDoubleOrNull(j['minContrastRatio']) ?? 4.5,
    );
  }
  final bool allowCustomColors;
  final bool allowBackgroundColor;
  final double minContrastRatio;
}

/// The shop's theme now, and the choices.
class ThemeSettings {
  const ThemeSettings({
    required this.source,
    required this.colors,
    required this.policy,
    required this.presets,
    this.presetId,
    this.disabledReason,
  });
  factory ThemeSettings.fromJson(Object? json) {
    final j = asJson(json);
    return ThemeSettings(
      source: '${j['source']}',
      presetId: asIntOrNull(j['presetId']),
      disabledReason: asStringOrNull(j['disabledReason']),
      colors: _colorMap(j['colors']),
      policy: ThemePolicy.fromJson(j['policy']),
      presets: asJsonList(j['presets']).map(ThemePreset.fromJson).toList(),
    );
  }

  /// CUSTOM (the shop's own), PLATFORM_DEFAULT, or DISABLED_BY_ADMIN.
  final String source;
  final int? presetId;
  final String? disabledReason;
  final Map<String, String> colors;
  final ThemePolicy policy;
  final List<ThemePreset> presets;

  bool get disabledByAdmin => source == 'DISABLED_BY_ADMIN';
  bool get custom => source == 'CUSTOM';
}

class ContrastCheck {
  const ContrastCheck({required this.pair, required this.ratio, required this.required, required this.pass, this.advisory = false});
  factory ContrastCheck.fromJson(Json j) => ContrastCheck(
    pair: '${j['pair']}',
    ratio: asDoubleOrNull(j['ratio']) ?? 0,
    required: asDoubleOrNull(j['required']) ?? 4.5,
    pass: j['pass'] == true,
    advisory: j['advisory'] == true,
  );

  /// e.g. "textColor on backgroundColor".
  final String pair;
  final double ratio;
  final double required;
  final bool pass;
  final bool advisory;
}

/// The API's readability check of a set of colours.
class ContrastReport {
  const ContrastReport({required this.passes, required this.checks, required this.warnings, required this.suggestions});
  factory ContrastReport.fromJson(Object? json) {
    final j = asJson(json);
    return ContrastReport(
      passes: j['passes'] == true,
      checks: asJsonList(j['checks']).map(ContrastCheck.fromJson).toList(),
      warnings: asStringList(j['warnings']),
      suggestions: _colorMap(j['suggestions']),
    );
  }
  final bool passes;
  final List<ContrastCheck> checks;
  final List<String> warnings;

  /// Readable alternatives close to the chosen colours, e.g. {'textColor': '#6A6A6A'}.
  final Map<String, String> suggestions;
}

/// One of the vendor's shops (e.g. "Naivas Westlands", "Naivas Nakuru").
class Branch {
  const Branch({
    required this.id,
    required this.name,
    required this.approvalStatus,
    this.county,
    this.subCounty,
    this.isOpen = false,
    this.approvalNote,
  });
  factory Branch.fromJson(Json j) => Branch(
    id: '${j['id']}',
    name: '${j['name']}',
    approvalStatus: '${j['approvalStatus']}',
    approvalNote: asStringOrNull(j['approvalNote']),
    county: asStringOrNull(j['county']),
    subCounty: asStringOrNull(j['subCounty']),
    isOpen: asBool(j['isOpen']),
  );
  final String id;
  final String name;
  final String approvalStatus;
  final String? approvalNote;
  final String? county;
  final String? subCounty;
  final bool isOpen;

  String get place => [subCounty, county].whereType<String>().join(', ');
}
