import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/favourites.dart';
import '../catalog/product_grid.dart';
import '../shell.dart';

/// Saved products and shops. Ones too far from the delivery address say so.
class FavouritesScreen extends ConsumerWidget {
  const FavouritesScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final list = ref.watch(favouritesListProvider);
    return DefaultTabController(
      length: 2,
      child: Scaffold(
        appBar: AppBar(
          title: const Text('Favourites'),
          bottom: const TabBar(
            tabs: [
              Tab(text: 'Products'),
              Tab(text: 'Shops'),
            ],
          ),
        ),
        body: AsyncView(
          value: list,
          onRetry: () => ref.invalidate(favouritesListProvider),
          data: (f) => TabBarView(
            children: [
              f.products.isEmpty
                  ? const EmptyView(
                      icon: Icons.favorite_border_rounded,
                      title: 'No saved products',
                      message: 'Tap the heart on a product to find it here.',
                    )
                  : LayoutBuilder(
                      builder: (context, c) => GridView.builder(
                        padding: const EdgeInsets.all(16),
                        gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                          crossAxisCount: (c.maxWidth / 190).floor().clamp(2, 6),
                          crossAxisSpacing: 12,
                          mainAxisSpacing: 12,
                          childAspectRatio: .64,
                        ),
                        itemCount: f.products.length,
                        itemBuilder: (_, i) {
                          final s = f.products[i];
                          final tooFar = s.deliversHere == false;
                          return Stack(
                            children: [
                              Positioned.fill(
                                child: ProductCard(
                                  product: s.product,
                                  onTap: () => context.push('/product/${s.product.id}'),
                                  onAdd: tooFar ? null : () => quickAdd(context, ref, s.product),
                                ),
                              ),
                              if (tooFar) const Positioned(left: 8, top: 8, child: StatusChip('PENDING', label: 'Too far to deliver')),
                            ],
                          );
                        },
                      ),
                    ),
              f.shops.isEmpty
                  ? const EmptyView(
                      icon: Icons.storefront_outlined,
                      title: 'No saved shops',
                      message: 'Tap the heart on a shop to find it here.',
                    )
                  : ListView.separated(
                      padding: const EdgeInsets.all(16),
                      itemCount: f.shops.length,
                      separatorBuilder: (_, _) => const SizedBox(height: 8),
                      itemBuilder: (_, i) {
                        final s = f.shops[i];
                        return _Saved(
                          tooFar: s.deliversHere == false,
                          child: ShopCard(shop: s.shop, onTap: () => context.openShop(s.shop.slug)),
                        );
                      },
                    ),
            ],
          ),
        ),
      ),
    );
  }
}

class _Saved extends StatelessWidget {
  const _Saved({required this.tooFar, required this.child});
  final bool tooFar;
  final Widget child;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      child,
      if (tooFar)
        const Padding(
          padding: EdgeInsets.only(top: 4, left: 4),
          child: Text('Too far to deliver to your address', style: TextStyle(fontSize: 12, color: AfriCartColors.warn)),
        ),
    ],
  );
}

/// The heart: save or remove a product or shop.
class FavouriteButton extends ConsumerWidget {
  const FavouriteButton({super.key, this.productId, this.shopId, this.color});
  final String? productId;
  final String? shopId;
  final Color? color;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final ids = ref.watch(favouritesProvider).value ?? const FavouriteIds();
    final saved = productId != null ? ids.products.contains(productId) : ids.shops.contains(shopId);
    return IconButton(
      tooltip: saved ? 'Remove from favourites' : 'Save to favourites',
      color: saved ? AfriCartColors.bad : color,
      icon: Icon(saved ? Icons.favorite_rounded : Icons.favorite_border_rounded),
      onPressed: () async {
        try {
          await ref.read(favouritesProvider.notifier).toggle(productId: productId, shopId: shopId);
        } catch (e) {
          if (context.mounted) showError(context, e);
        }
      },
    );
  }
}
