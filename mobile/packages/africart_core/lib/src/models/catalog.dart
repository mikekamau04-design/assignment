import 'account.dart';
import 'json.dart';
import '../format.dart';

/// Average stars and how many ratings it is based on.
class RatingSummary {
  const RatingSummary({required this.average, required this.count});
  factory RatingSummary.fromJson(Object? json) {
    final j = asJson(json);
    return RatingSummary(average: asDoubleOrNull(j['average']) ?? 0, count: asInt(j['count']));
  }
  final double average;
  final int count;
}

class IdName {
  const IdName(this.id, this.name);
  static IdName? fromJson(Object? json) {
    if (json == null) return null;
    final j = asJson(json);
    return IdName(asInt(j['id']), '${j['name'] ?? ''}');
  }

  final int id;
  final String name;
}

class Subcategory {
  const Subcategory({required this.id, required this.name, required this.slug});
  factory Subcategory.fromJson(Json j) => Subcategory(id: asInt(j['id']), name: '${j['name']}', slug: '${j['slug']}');
  final int id;
  final String name;
  final String slug;
}

class Category {
  const Category({required this.id, required this.name, required this.slug, this.iconUrl, this.subcategories = const []});
  factory Category.fromJson(Json j) => Category(
    id: asInt(j['id']),
    name: '${j['name']}',
    slug: '${j['slug']}',
    iconUrl: asStringOrNull(j['iconUrl']),
    subcategories: asJsonList(j['subcategories']).map(Subcategory.fromJson).toList(),
  );
  final int id;
  final String name;
  final String slug;
  final String? iconUrl;
  final List<Subcategory> subcategories;
}

/// A shop as it appears on a product card.
class ShopRef {
  const ShopRef({
    required this.id,
    required this.name,
    required this.slug,
    this.logoUrl,
    this.distanceKm,
    this.openNow,
    this.rating = const RatingSummary(average: 0, count: 0),
  });
  factory ShopRef.fromJson(Object? json) {
    final j = asJson(json);
    return ShopRef(
      id: '${j['id']}',
      name: '${j['name'] ?? ''}',
      slug: '${j['slug'] ?? ''}',
      logoUrl: asStringOrNull(j['logoUrl']),
      distanceKm: asDoubleOrNull(j['distanceKm']),
      openNow: j['openNow'] is bool ? j['openNow'] as bool : null,
      rating: RatingSummary.fromJson(j['rating']),
    );
  }
  final String id;
  final String name;
  final String slug;
  final String? logoUrl;
  final double? distanceKm;
  final bool? openNow;
  final RatingSummary rating;
}

class ProductImage {
  const ProductImage({required this.url, this.width, this.height});
  factory ProductImage.fromJson(Json j) =>
      ProductImage(url: '${j['url']}', width: asIntOrNull(j['width']), height: asIntOrNull(j['height']));
  final String url;
  final int? width;
  final int? height;
}

/// One choice of a product: a size, weight, colour... with its own price and stock.
class ProductOption {
  const ProductOption({required this.id, required this.label, required this.priceCents, this.inStock = true, this.availableQuantity = 0});
  factory ProductOption.fromJson(Json j) => ProductOption(
    id: '${j['id']}',
    label: '${j['label']}',
    priceCents: asInt(asJson(j['price'])['amountCents']),
    inStock: asBool(j['inStock'], true),
    availableQuantity: asInt(j['availableQuantity']),
  );
  final String id;
  final String label;
  final int priceCents;
  final bool inStock;
  final int availableQuantity;
}

class Product {
  const Product({
    required this.id,
    required this.name,
    required this.priceCents,
    required this.shop,
    this.description,
    this.category,
    this.subcategory,
    this.images = const [],
    this.inStock = true,
    this.availableQuantity = 0,
    this.soldLast30Days,
    this.optionName,
    this.options = const [],
    this.rating = const RatingSummary(average: 0, count: 0),
  });
  factory Product.fromJson(Json j) => Product(
    id: '${j['id']}',
    name: '${j['name']}',
    description: asStringOrNull(j['description']),
    priceCents: asInt(asJson(j['price'])['amountCents']),
    category: IdName.fromJson(j['category']),
    subcategory: IdName.fromJson(j['subcategory']),
    images: asJsonList(j['images']).map(ProductImage.fromJson).toList(),
    inStock: asBool(j['inStock'], true),
    availableQuantity: asInt(j['availableQuantity']),
    soldLast30Days: asIntOrNull(j['soldLast30Days']),
    shop: ShopRef.fromJson(j['shop']),
    optionName: asStringOrNull(j['optionName']),
    options: asJsonList(j['options']).map(ProductOption.fromJson).toList(),
    rating: RatingSummary.fromJson(j['rating']),
  );
  final String id;
  final String name;
  final String? description;
  final int priceCents;
  final IdName? category;
  final IdName? subcategory;
  final List<ProductImage> images;
  final bool inStock;
  final int availableQuantity;

  /// Units sold in the last 30 days (only in "popular" search results).
  final int? soldLast30Days;
  final ShopRef shop;

  /// What the options are called ("Size", "Weight"...), when there are options.
  final String? optionName;

  /// The choices to pick from; empty for a product without options. With options,
  /// [priceCents] is the lowest option price ("from KES ...").
  final List<ProductOption> options;

  bool get hasOptions => options.isNotEmpty;

  /// Verified buyers' stars for this product.
  final RatingSummary rating;

  /// "KES 120" or, with options at different prices, "From KES 120".
  String get priceText =>
      hasOptions && options.map((o) => o.priceCents).toSet().length > 1 ? 'From ${formatKes(priceCents)}' : formatKes(priceCents);

  String? get imageUrl => images.isEmpty ? null : images.first.url;
}

/// A shop's colours (all "#RRGGBB"). Applied with `shopThemeData`.
class ShopTheme {
  const ShopTheme({
    this.primaryColor,
    this.secondaryColor,
    this.accentColor,
    this.buttonColor,
    this.textColor,
    this.backgroundColor,
    this.isPlatformDefault = false,
  });
  static ShopTheme? fromJson(Object? json) {
    if (json == null) return null;
    final j = asJson(json);
    return ShopTheme(
      primaryColor: asStringOrNull(j['primaryColor']),
      secondaryColor: asStringOrNull(j['secondaryColor']),
      accentColor: asStringOrNull(j['accentColor']),
      buttonColor: asStringOrNull(j['buttonColor']),
      textColor: asStringOrNull(j['textColor']),
      backgroundColor: asStringOrNull(j['backgroundColor']),
      isPlatformDefault: j['isPlatformDefault'] == true,
    );
  }

  /// From the API's colour map (the keys above).
  factory ShopTheme.fromColors(Map<String, String> c) => ShopTheme(
    primaryColor: c['primaryColor'],
    secondaryColor: c['secondaryColor'],
    accentColor: c['accentColor'],
    buttonColor: c['buttonColor'],
    textColor: c['textColor'],
    backgroundColor: c['backgroundColor'],
  );

  final String? primaryColor;
  final String? secondaryColor;
  final String? accentColor;
  final String? buttonColor;
  final String? textColor;
  final String? backgroundColor;

  /// The shop has not chosen colours: it shows AfriCart's.
  final bool isPlatformDefault;
}

class OpeningHours {
  const OpeningHours({required this.day, this.opensAt, this.closesAt, this.isClosed = false});
  factory OpeningHours.fromJson(Json j) => OpeningHours(
    day: asInt(j['dayOfWeek'] ?? j['day']),
    opensAt: asStringOrNull(j['opensAt'] ?? j['opens']),
    closesAt: asStringOrNull(j['closesAt'] ?? j['closes']),
    isClosed: asBool(j['isClosed'] ?? j['closed']),
  );
  final int day;
  final String? opensAt;
  final String? closesAt;
  final bool isClosed;
}

/// A shop on the home page, in search, or on its own page.
class Shop {
  const Shop({
    required this.id,
    required this.name,
    required this.slug,
    this.description,
    this.category,
    this.logoUrl,
    this.bannerUrl,
    this.rating = const RatingSummary(average: 0, count: 0),
    this.distanceKm,
    this.openNow = false,
    this.county,
    this.acceptingOrders,
    this.address,
    this.hours = const [],
    this.theme,
    this.categories = const [],
    this.location,
  });
  factory Shop.fromJson(Json j) => Shop(
    id: '${j['id']}',
    name: '${j['name']}',
    slug: '${j['slug']}',
    description: asStringOrNull(j['description']),
    category: IdName.fromJson(j['category']),
    logoUrl: asStringOrNull(j['logoUrl']),
    bannerUrl: asStringOrNull(j['bannerUrl']),
    rating: RatingSummary.fromJson(j['rating']),
    distanceKm: asDoubleOrNull(j['distanceKm']),
    openNow: asBool(j['openNow']),
    county: IdName.fromJson(j['county']),
    acceptingOrders: j['acceptingOrders'] is bool ? j['acceptingOrders'] as bool : null,
    address: asStringOrNull(j['address']),
    hours: asJsonList(j['operatingHours']).map(OpeningHours.fromJson).toList(),
    theme: ShopTheme.fromJson(j['theme']),
    categories: asJsonList(j['categories']).map(ShopCategory.fromJson).toList(),
    location: GeoPoint.fromJson(j['location']),
  );
  final String id;
  final String name;
  final String slug;
  final String? description;
  final IdName? category;
  final String? logoUrl;
  final String? bannerUrl;
  final RatingSummary rating;
  final double? distanceKm;
  final bool openNow;
  final IdName? county;
  final bool? acceptingOrders;
  final String? address;
  final List<OpeningHours> hours;
  final ShopTheme? theme;

  /// What the shop sells (shop page only): categories with products on sale, most first.
  final List<ShopCategory> categories;

  /// Where the shop is (shops are public businesses: shown on maps).
  final GeoPoint? location;
}

class ShopCategory {
  const ShopCategory({required this.id, required this.name, required this.slug, required this.productCount});
  factory ShopCategory.fromJson(Json j) =>
      ShopCategory(id: asInt(j['id']), name: '${j['name']}', slug: '${j['slug']}', productCount: asInt(j['productCount']));
  final int id;
  final String name;
  final String slug;
  final int productCount;
}

/// A published review (the reviewer's name is shortened by the API, e.g. "Wanjiku K.").
class Review {
  const Review({required this.stars, this.text, this.reviewer, this.createdAt, this.verifiedOrder = false});
  factory Review.fromJson(Json j) => Review(
    stars: asInt(j['stars']),
    text: asStringOrNull(j['review']),
    reviewer: asStringOrNull(j['reviewer']),
    createdAt: asDate(j['createdAt']),
    verifiedOrder: asBool(j['verifiedOrder']),
  );
  final int stars;
  final String? text;
  final String? reviewer;
  final DateTime? createdAt;
  final bool verifiedOrder;
}

class ReviewPage {
  const ReviewPage({required this.summary, required this.items, required this.distribution});
  factory ReviewPage.fromJson(Object? json) {
    final j = asJson(json);
    final s = asJson(j['summary']);
    final d = asJson(s['distribution']);
    return ReviewPage(
      summary: RatingSummary.fromJson(s),
      items: asJsonList(j['items']).map(Review.fromJson).toList(),
      distribution: {for (var i = 1; i <= 5; i++) i: asInt(d['$i'])},
    );
  }
  final RatingSummary summary;
  final List<Review> items;
  final Map<int, int> distribution;
}

/// What tapping an advertisement does.
class AdAction {
  const AdAction({required this.type, this.url, this.shopSlug, this.productId, this.categoryId});
  factory AdAction.fromJson(Object? json) {
    final j = asJson(json);
    return AdAction(
      type: '${j['type'] ?? 'NONE'}',
      url: asStringOrNull(j['url']),
      shopSlug: asStringOrNull(j['shopSlug']),
      productId: asStringOrNull(j['productId']),
      categoryId: asIntOrNull(j['categoryId']),
    );
  }
  final String type;
  final String? url;
  final String? shopSlug;
  final String? productId;
  final int? categoryId;
}

class Advertisement {
  const Advertisement({
    required this.id,
    required this.title,
    required this.imageUrl,
    required this.action,
    this.description,
    this.displaySeconds = 5,
    this.isDismissible = true,
    this.countyId,
    this.subCountyId,
  });

  /// [area] is the serve response ({countyId, subCountyId}): where the customer was when shown.
  factory Advertisement.fromJson(Json j, [Json area = const {}]) => Advertisement(
    id: '${j['id']}',
    title: '${j['title']}',
    description: asStringOrNull(j['description']),
    imageUrl: '${j['imageUrl']}',
    action: AdAction.fromJson(j['action']),
    displaySeconds: asInt(j['displaySeconds'], 5),
    isDismissible: asBool(j['isDismissible'], true),
    countyId: area['countyId'] == null ? null : asInt(area['countyId']),
    subCountyId: area['subCountyId'] == null ? null : asInt(area['subCountyId']),
  );
  final String id;
  final String title;
  final String? description;
  final String imageUrl;

  /// The area the ad was served for, sent back with its anonymous statistics.
  final int? countyId;
  final int? subCountyId;
  final AdAction action;
  final int displaySeconds;
  final bool isDismissible;
}
