import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/cart.dart';

/// Adds one to the cart from anywhere, with a "View cart" shortcut.
Future<void> quickAdd(BuildContext context, WidgetRef ref, Product p) async {
  // A size, weight or colour must be chosen first: that happens on the product page.
  if (p.hasOptions) {
    await context.push('/product/${p.id}');
    return;
  }
  try {
    await ref.read(cartProvider.notifier).add(p.id);
    if (!context.mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(
          content: Text('${p.name} added to cart'),
          action: SnackBarAction(label: 'View cart', onPressed: () => context.push('/cart')),
        ),
      );
  } catch (e) {
    if (context.mounted) showError(context, e);
  }
}

/// Product cards in a grid that adapts to the screen width (phone, tablet).
class ProductGrid extends ConsumerWidget {
  const ProductGrid({super.key, required this.products, this.showShop = true, this.shrinkWrap = false});
  final List<Product> products;
  final bool showShop;
  final bool shrinkWrap;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return LayoutBuilder(
      builder: (context, c) {
        final columns = (c.maxWidth / 190).floor().clamp(2, 6);
        return GridView.builder(
          shrinkWrap: shrinkWrap,
          physics: shrinkWrap ? const NeverScrollableScrollPhysics() : null,
          padding: const EdgeInsets.all(16),
          gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
            crossAxisCount: columns,
            crossAxisSpacing: 12,
            mainAxisSpacing: 12,
            childAspectRatio: showShop ? .64 : .74,
          ),
          itemCount: products.length,
          itemBuilder: (_, i) {
            final p = products[i];
            return ProductCard(
              product: p,
              showShop: showShop,
              onTap: () => context.push('/product/${p.id}'),
              onAdd: () => quickAdd(context, ref, p),
            );
          },
        );
      },
    );
  }
}
