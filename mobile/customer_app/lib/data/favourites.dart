import 'package:africart_core/africart_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'addresses.dart';
import 'cart.dart';

/// The ids of saved products and shops, kept to draw filled hearts anywhere.
class FavouriteIds {
  const FavouriteIds({this.products = const {}, this.shops = const {}});
  factory FavouriteIds.fromJson(Object? json) {
    final j = asJson(json);
    return FavouriteIds(products: asStringList(j['products']).toSet(), shops: asStringList(j['shops']).toSet());
  }
  final Set<String> products;
  final Set<String> shops;
}

class FavouritesController extends AsyncNotifier<FavouriteIds> {
  @override
  Future<FavouriteIds> build() async {
    if (ref.watch(currentUserProvider) == null) return const FavouriteIds();
    return FavouriteIds.fromJson((await ref.watch(apiClientProvider).get('/customers/me/favourites/ids')).data);
  }

  /// Saves or removes; the heart changes at once and is put back if the server says no.
  Future<void> toggle({String? productId, String? shopId}) async {
    final before = state.value ?? const FavouriteIds();
    final saved = productId != null ? before.products.contains(productId) : before.shops.contains(shopId);
    Set<String> flip(Set<String> s, String? id) => id == null ? s : (saved ? ({...s}..remove(id)) : {...s, id});
    state = AsyncData(FavouriteIds(products: flip(before.products, productId), shops: flip(before.shops, shopId)));
    final path = productId != null ? '/customers/me/favourites/products/$productId' : '/customers/me/favourites/shops/$shopId';
    try {
      final api = ref.read(apiClientProvider);
      final res = saved ? await api.delete(path) : await api.put(path, null);
      state = AsyncData(FavouriteIds.fromJson(res.data));
      ref.invalidate(favouritesListProvider);
    } catch (_) {
      state = AsyncData(before);
      rethrow;
    }
  }
}

final favouritesProvider = AsyncNotifierProvider<FavouritesController, FavouriteIds>(FavouritesController.new);

/// A saved product or shop, with whether it can be delivered to the shopping location.
typedef SavedProduct = ({Product product, bool? deliversHere});
typedef SavedShop = ({Shop shop, bool? deliversHere});

final favouritesListProvider = FutureProvider.autoDispose<({List<SavedProduct> products, List<SavedShop> shops})>((ref) async {
  final addressId = ref.watch(shoppingLocationProvider)?.address?.id;
  final res = await ref.watch(apiClientProvider).get('/customers/me/favourites', query: {'addressId': addressId});
  final j = asJson(res.data);
  return (
    products: [for (final p in asJsonList(j['products'])) (product: Product.fromJson(p), deliversHere: p['deliversHere'] as bool?)],
    shops: [for (final s in asJsonList(j['shops'])) (shop: Shop.fromJson(s), deliversHere: s['deliversHere'] as bool?)],
  );
});

/// What "Order again" did: added lines, and the ones that could not be added (with why).
typedef ReorderResult = ({List<String> added, List<({String name, String reason})> skipped});

Future<ReorderResult> orderAgain(WidgetRef ref, String orderId) async {
  final addressId = ref.read(shoppingLocationProvider)?.address?.id;
  final res = await ref.read(apiClientProvider).post('/orders/$orderId/reorder', {'addressId': ?addressId});
  final j = asJson(res.data);
  ref.invalidate(cartProvider);
  return (
    added: [for (final a in asJsonList(j['added'])) '${a['quantity']} × ${a['name']}'],
    skipped: [for (final s in asJsonList(j['skipped'])) (name: '${s['name']}', reason: '${s['reason']}')],
  );
}
