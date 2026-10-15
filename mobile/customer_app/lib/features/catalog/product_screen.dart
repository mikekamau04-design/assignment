import '../cart/cart_fab.dart';

import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/cart.dart';
import '../../data/orders.dart';
import '../../data/catalog.dart';
import '../account/favourites_screen.dart';

class ProductScreen extends ConsumerStatefulWidget {
  const ProductScreen({super.key, required this.productId});
  final String productId;

  @override
  ConsumerState<ProductScreen> createState() => _ProductScreenState();
}

class _ProductScreenState extends ConsumerState<ProductScreen> {
  int _qty = 1;
  bool _busy = false;

  /// The chosen option (size, weight, colour...); products with options need one.
  String? _optionId;

  ProductOption? _option(Product p) => p.options.where((o) => o.id == _optionId).firstOrNull;

  /// Price, stock and "can add" for the current choice.
  ({int priceCents, int available, bool inStock}) _choice(Product p) {
    final o = _option(p);
    if (o != null) return (priceCents: o.priceCents, available: o.availableQuantity, inStock: o.inStock);
    return (priceCents: p.priceCents, available: p.availableQuantity, inStock: p.inStock && !p.hasOptions);
  }

  Future<void> _add(Product p) async {
    final o = _option(p);
    setState(() => _busy = true);
    try {
      await ref.read(cartProvider.notifier).add(p.id, quantity: _qty, optionId: o?.id);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('$_qty × ${p.name}${o == null ? '' : ' (${o.label})'} added to cart'),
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
      appBar: AppBar(
        title: const Text('Product'),
        actions: [FavouriteButton(productId: widget.productId)],
      ),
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
                    _option(p) == null ? p.priceText : formatKes(_option(p)!.priceCents),
                    style: t.titleLarge?.copyWith(color: AfriCartColors.brand, fontWeight: FontWeight.w800),
                  ),
                  Gap.s,
                  if (p.hasOptions) ...[
                    Text(p.optionName == null ? 'Choose one' : 'Choose ${p.optionName!.toLowerCase()}', style: t.titleSmall),
                    Gap.s,
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        for (final o in p.options)
                          ChoiceChip(
                            label: Text(o.inStock ? '${o.label} · ${formatKes(o.priceCents)}' : '${o.label} · sold out'),
                            selected: o.id == _optionId,
                            onSelected: o.inStock
                                ? (_) => setState(() {
                                    _optionId = o.id;
                                    _qty = _qty.clamp(1, o.availableQuantity.clamp(1, 99));
                                  })
                                : null,
                          ),
                      ],
                    ),
                    Gap.m,
                  ],
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      if (p.hasOptions && _option(p) == null)
                        StatusChip(p.inStock ? 'PENDING' : 'CANCELLED', label: p.inStock ? 'Choose an option' : 'Out of stock')
                      else if (_choice(p).inStock)
                        StatusChip('ACTIVE', label: _choice(p).available <= 5 ? 'Only ${_choice(p).available} left' : 'In stock')
                      else
                        const StatusChip('CANCELLED', label: 'Out of stock'),
                      if (p.category != null)
                        Chip(label: Text(p.subcategory?.name ?? p.category!.name), visualDensity: VisualDensity.compact),
                    ],
                  ),
                  if (p.description != null) ...[Gap.m, Text(p.description!, style: t.bodyLarge)],
                  if (p.rating.count > 0) ...[Gap.m, _Reviews(productId: p.id, rating: p.rating)],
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
                  if (p.shop.distanceKm != null)
                    Flexible(child: Text('  ·  ${formatDistance(p.shop.distanceKm!)} away', overflow: TextOverflow.ellipsis)),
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
                      max: _choice(product.value!).available.clamp(1, 99),
                      onChanged: (v) => setState(() => _qty = v),
                    ),
                    Gap.m,
                    Expanded(
                      child: PrimaryButton(
                        label: _choice(product.value!).inStock
                            ? 'Add · ${formatKes(_choice(product.value!).priceCents * _qty)}'
                            : 'Choose ${product.value!.optionName?.toLowerCase() ?? 'an option'}',
                        icon: Icons.add_shopping_cart_rounded,
                        busy: _busy,
                        onPressed: _choice(product.value!).inStock ? () => _add(product.value!) : null,
                      ),
                    ),
                  ],
                ),
              ),
            ),
    );
  }
}

/// Verified buyers' stars and their latest reviews.
class _Reviews extends ConsumerWidget {
  const _Reviews({required this.productId, required this.rating});
  final String productId;
  final RatingSummary rating;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final page = ref.watch(productReviewsProvider(productId)).value;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            RatingBadge(rating),
            const SizedBox(width: 8),
            Text('from ${rating.count} buyer${rating.count == 1 ? '' : 's'}', style: Theme.of(context).textTheme.bodySmall),
          ],
        ),
        for (final r in page?.items ?? const <Review>[])
          if (r.text != null)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('${'★' * r.stars}${'☆' * (5 - r.stars)}  ${r.reviewer ?? ''}', style: Theme.of(context).textTheme.labelMedium),
                  Text(r.text!),
                ],
              ),
            ),
      ],
    );
  }
}
