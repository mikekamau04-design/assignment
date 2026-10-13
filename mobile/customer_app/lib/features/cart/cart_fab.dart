import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/cart.dart';

/// The floating cart button: always one tap from checkout while browsing. Shows how many
/// items and the subtotal; with an empty cart it shrinks to a plain cart icon.
class CartFab extends ConsumerWidget {
  const CartFab({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final cart = ref.watch(cartProvider).value;
    final count = cart?.itemCount ?? 0;
    if (count == 0) {
      return FloatingActionButton(
        heroTag: 'cart-fab',
        tooltip: 'Cart (empty)',
        onPressed: () => context.push('/cart'),
        child: const Icon(Icons.shopping_cart_outlined),
      );
    }
    return FloatingActionButton.extended(
      heroTag: 'cart-fab',
      tooltip: 'Cart: $count ${count == 1 ? 'item' : 'items'}',
      onPressed: () => context.push('/cart'),
      icon: Badge(label: Text('$count'), child: const Icon(Icons.shopping_cart_rounded)),
      label: Text(formatKes(cart!.itemsSubtotalCents)),
    );
  }
}
