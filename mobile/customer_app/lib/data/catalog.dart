import 'package:africart_core/africart_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'addresses.dart';

final categoriesProvider = FutureProvider<List<Category>>((ref) async {
  final res = await ref.watch(apiClientProvider).get('/categories');
  return res.list.map(Category.fromJson).toList();
});

Map<String, Object?> _where(Ref ref) => ref.watch(shoppingLocationProvider)?.query ?? const {};

/// Shops within the radius of the shopping location, best first (API ranking).
final nearbyShopsProvider = FutureProvider.autoDispose.family<List<Shop>, ({String? q, int? categoryId, bool openNow})>((ref, f) async {
  final where = _where(ref);
  if (where.isEmpty) return const [];
  final res = await ref
      .watch(apiClientProvider)
      .get('/vendors/nearby', query: {...where, 'q': f.q, 'categoryId': f.categoryId, if (f.openNow) 'openNow': true, 'limit': 30});
  return res.list.map(Shop.fromJson).toList();
});

class ProductQuery {
  const ProductQuery({this.q, this.categoryId, this.subcategoryId, this.sort});
  final String? q;
  final int? categoryId;
  final int? subcategoryId;
  final String? sort;

  @override
  bool operator ==(Object other) =>
      other is ProductQuery && other.q == q && other.categoryId == categoryId && other.subcategoryId == subcategoryId && other.sort == sort;
  @override
  int get hashCode => Object.hash(q, categoryId, subcategoryId, sort);
}

final productSearchProvider = FutureProvider.autoDispose.family<List<Product>, ProductQuery>((ref, f) async {
  final where = _where(ref);
  if (where.isEmpty) return const [];
  final res = await ref
      .watch(apiClientProvider)
      .get(
        '/products/search',
        query: {...where, 'q': f.q, 'categoryId': f.categoryId, 'subcategoryId': f.subcategoryId, 'sort': f.sort, 'limit': 40},
      );
  return res.list.map(Product.fromJson).toList();
});

final productProvider = FutureProvider.autoDispose.family<Product, String>((ref, id) async {
  final res = await ref.watch(apiClientProvider).get('/products/$id', query: _where(ref));
  return Product.fromJson(res.json);
});

final shopProvider = FutureProvider.autoDispose.family<Shop, String>((ref, slug) async {
  final res = await ref.watch(apiClientProvider).get('/vendors/$slug', query: _where(ref));
  return Shop.fromJson(res.json);
});

/// A shop's products, optionally searched (q) and limited to one of its categories.
final shopProductsProvider = FutureProvider.autoDispose.family<List<Product>, (String, String?, int?)>((ref, args) async {
  final (slug, q, categoryId) = args;
  final res = await ref
      .watch(apiClientProvider)
      .get('/vendors/$slug/products', query: {..._where(ref), 'q': q, 'categoryId': categoryId, 'limit': 50});
  return res.list.map(Product.fromJson).toList();
});

final shopReviewsProvider = FutureProvider.autoDispose.family<ReviewPage, String>((ref, slug) async {
  final res = await ref.watch(apiClientProvider).get('/vendors/$slug/reviews');
  return ReviewPage.fromJson(res.data);
});

/// In-app adverts for one screen slot, targeted by the shopping location's sub-county / county.
final adsProvider = FutureProvider.autoDispose.family<List<Advertisement>, String>((ref, slot) async {
  final res = await ref.watch(apiClientProvider).get('/advertisements', query: {'placement': 'IN_APP', 'slot': slot, ..._where(ref)});
  final area = res.json;
  return asJsonList(area['items']).map((j) => Advertisement.fromJson(j, area)).toList();
});

/// Anonymous impression / click counts (no personal data is attached).
Future<void> recordAdEvent(ApiClient api, Advertisement ad, String event) async {
  try {
    await api.post('/advertisements/${ad.id}/events', {'event': event, 'countyId': ?ad.countyId, 'subCountyId': ?ad.subCountyId});
  } on ApiException {
    // Statistics must never interrupt shopping.
  }
}

/// "Hot right now": what sold most in the last 30 days among shops near the delivery
/// address (paid orders only). Empty when nothing has sold yet, so the section hides.
final hotProductsProvider = FutureProvider.autoDispose<List<Product>>((ref) async {
  final where = _where(ref);
  if (where.isEmpty) return const [];
  final res = await ref.watch(apiClientProvider).get('/products/search', query: {...where, 'sort': 'popular', 'limit': 12});
  return res.list.map(Product.fromJson).where((p) => (p.soldLast30Days ?? 0) > 0).toList();
});
