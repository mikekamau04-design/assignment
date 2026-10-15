import 'package:africart_core/africart_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'addresses.dart';

/// The multi-shop cart. Always re-checked live by the API (prices, stock,
/// opening hours, and distance from the chosen delivery address).
final cartProvider = AsyncNotifierProvider<CartController, Cart>(CartController.new);

class CartController extends AsyncNotifier<Cart> {
  ApiClient get _api => ref.read(apiClientProvider);
  String? get _addressId => ref.read(shoppingLocationProvider)?.address?.id;

  @override
  Future<Cart> build() async {
    if (ref.watch(currentUserProvider) == null) return Cart.empty;
    final addressId = ref.watch(shoppingLocationProvider)?.address?.id;
    final res = await ref.watch(apiClientProvider).get('/cart', query: {'addressId': addressId});
    return Cart.fromJson(res.data);
  }

  Future<String?> add(String productId, {int quantity = 1, String? optionId}) async {
    final res = await _api.post('/cart/items', {
      'productId': productId,
      'optionId': ?optionId,
      'quantity': quantity,
      if (_addressId != null) 'addressId': _addressId,
    });
    state = AsyncData(Cart.fromJson(res.data));
    return res.message;
  }

  Future<void> setQuantity(String itemId, int quantity) async {
    final res = await _api.patch('/cart/items/$itemId', {'quantity': quantity});
    state = AsyncData(Cart.fromJson(res.data));
    ref.invalidateSelf(); // re-check against the delivery address
  }

  Future<void> remove(String itemId) async {
    await _api.delete('/cart/items/$itemId');
    ref.invalidateSelf();
  }

  Future<void> clear() async {
    await _api.delete('/cart');
    state = const AsyncData(Cart.empty);
  }
}

final cartCountProvider = Provider<int>((ref) => ref.watch(cartProvider).value?.itemCount ?? 0);
