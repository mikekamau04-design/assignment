import '../cart/cart_fab.dart';

import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/cart.dart';
import '../../data/catalog.dart';

class ProductScreen extends ConsumerStatefulWidget {
  const ProductScreen({super.key, required this.productId});
  final String productId;

  @override
  ConsumerState<ProductScreen> createState() => _ProductScreenState();
}

class _ProductScreenState extends ConsumerState<ProductScreen> {
  int _qty = 1;
  bool _busy = false;

  Future<void> _add(Product p) async {
    setState(() => _busy = true);
    try {
      await ref.read(cartProvider.notifier).add(p.id, quantity: _qty);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('$_qty × ${p.name} added to cart'),
          action: SnackBarAction(label: 'View cart', onPressed: () => context.push('/cart')),
        ),
      );
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final product = ref.watch(productProvider(widget.productId));
    final t = Theme.of(context).textTheme;
    return Scaffold(
      floatingActionButton: const CartFab(),
      appBar: AppBar(title: const Text('Product')),
      body: AsyncView(
        value: product,
        onRetry: () => ref.invalidate(productProvider(widget.productId)),
        data: (p) => ListView(
          padding: const EdgeInsets.only(bottom: 120),
          children: [
            AspectRatio(
              aspectRatio: 1.2,
              child: p.images.isEmpty
                  ? const NetImage(null, radius: 0, icon: Icons.shopping_bag_outlined)
                  : PageView(children: [for (final i in p.images) NetImage(i.url, radius: 0, fit: BoxFit.contain)]),
            ),
            Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(p.name, style: t.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
                  Gap.s,
                  Text(
                    formatKes(p.priceCents),
                    style: t.titleLarge?.copyWith(color: AfriCartColors.brand, fontWeight: FontWeight.w800),
                  ),
                  Gap.s,
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      if (p.inStock)
                        StatusChip('ACTIVE', label: p.availableQuantity <= 5 ? 'Only ${p.availableQuantity} left' : 'In stock')
                      else
                        const StatusChip('CANCELLED', label: 'Out of stock'),
                      if (p.category != null)
                        Chip(label: Text(p.subcategory?.name ?? p.category!.name), visualDensity: VisualDensity.compact),
                    ],
                  ),
                  if (p.description != null) ...[Gap.m, Text(p.description!, style: t.bodyLarge)],
                ],
              ),
            ),
            const Divider(),
            ListTile(
              leading: NetImage(p.shop.logoUrl, width: 44, height: 44, icon: Icons.storefront_outlined),
              title: Text(p.shop.name),
              subtitle: Row(
                children: [
                  RatingBadge(p.shop.rating),
                  if (p.shop.distanceKm != null) Text('  ·  ${formatDistance(p.shop.distanceKm!)} away'),
                ],
              ),
              trailing: const Icon(Icons.chevron_right_rounded),
              onTap: () => context.push('/shop/${p.shop.slug}'),
            ),
          ],
        ),
      ),
      bottomNavigationBar: product.value == null || !product.value!.inStock
          ? null
          : SafeArea(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
                child: Row(
                  children: [
                    QuantityStepper(
                      value: _qty,
                      max: product.value!.availableQuantity.clamp(1, 99),
                      onChanged: (v) => setState(() => _qty = v),
                    ),
                    Gap.m,
                    Expanded(
                      child: PrimaryButton(
                        label: 'Add · ${formatKes(product.value!.priceCents * _qty)}',
                        icon: Icons.add_shopping_cart_rounded,
                        busy: _busy,
                        onPressed: () => _add(product.value!),
                      ),
                    ),
                  ],
                ),
              ),
            ),
    );
  }
}
