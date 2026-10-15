import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/addresses.dart';
import '../../data/cart.dart';

/// The multi-shop cart, grouped by shop (spec Section 12). Everything is re-checked
/// live: price changes, stock, closed shops, and distance from the delivery address.
class CartScreen extends ConsumerWidget {
  const CartScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final cart = ref.watch(cartProvider);
    final where = ref.watch(shoppingLocationProvider);
    return Scaffold(
      appBar: AppBar(
        title: const Text('Cart'),
        actions: [
          if ((cart.value?.itemCount ?? 0) > 0)
            TextButton(
              onPressed: () async {
                if (await confirm(
                  context,
                  title: 'Empty the cart?',
                  message: 'All items from every shop will be removed.',
                  confirmLabel: 'Empty cart',
                  destructive: true,
                )) {
                  try {
                    await ref.read(cartProvider.notifier).clear();
                  } catch (e) {
                    if (context.mounted) showError(context, e);
                  }
                }
              },
              child: const Text('Empty'),
            ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () async => ref.invalidate(cartProvider),
        child: AsyncView(
          value: cart,
          onRetry: () => ref.invalidate(cartProvider),
          isEmpty: (c) => c.isEmpty,
          empty: EmptyView(
            icon: Icons.shopping_cart_outlined,
            art: 'cart',
            title: 'Your cart is empty',
            message: 'Add products from one or more shops near you. One rider collects them all.',
            action: FilledButton(onPressed: () => context.go('/home'), child: const Text('Start shopping')),
          ),
          data: (c) => ListView(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
            children: [
              if (c.vendorCount > 1)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: Text('${c.vendorCount} shops · one rider collects from each, then delivers to you'),
                ),
              for (final issue in c.issues) _IssueBanner(describeIssue(issue)),
              for (final shop in c.shops) _ShopGroup(shop: shop),
            ],
          ),
        ),
      ),
      bottomNavigationBar: cart.value == null || cart.value!.isEmpty
          ? null
          : _CheckoutBar(cart: cart.value!, hasAddress: where?.address != null),
    );
  }
}

class _IssueBanner extends StatelessWidget {
  const _IssueBanner(this.text);
  final String text;

  @override
  Widget build(BuildContext context) => Container(
    margin: const EdgeInsets.only(bottom: 8),
    padding: const EdgeInsets.all(10),
    decoration: BoxDecoration(color: AfriCartColors.warnBg, borderRadius: BorderRadius.circular(10)),
    child: Row(
      children: [
        const Icon(Icons.warning_amber_rounded, color: AfriCartColors.warn, size: 20),
        Gap.s,
        Expanded(
          child: Text(text, style: const TextStyle(color: AfriCartColors.warn)),
        ),
      ],
    ),
  );
}

class _ShopGroup extends ConsumerWidget {
  const _ShopGroup({required this.shop});
  final CartShop shop;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    Future<void> act(Future<void> Function() f) async {
      try {
        await f();
      } catch (e) {
        if (context.mounted) showError(context, e);
      }
    }

    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Card(
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              InkWell(
                onTap: () => context.push('/shop/${shop.slug}'),
                child: Row(
                  children: [
                    NetImage(shop.logoUrl, width: 32, height: 32, icon: Icons.storefront_outlined),
                    Gap.s,
                    Expanded(
                      child: Text(shop.name, style: const TextStyle(fontWeight: FontWeight.w700)),
                    ),
                    if (shop.distanceKm != null) Text(formatDistance(shop.distanceKm!)),
                  ],
                ),
              ),
              for (final issue in shop.issues) Padding(padding: const EdgeInsets.only(top: 8), child: _IssueBanner(describeIssue(issue))),
              const Divider(height: 20),
              for (final item in shop.items)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      NetImage(item.imageUrl, width: 56, height: 56, icon: Icons.shopping_bag_outlined),
                      Gap.m,
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(item.name, maxLines: 2, overflow: TextOverflow.ellipsis),
                            Text(formatKes(item.unitPriceCents), style: Theme.of(context).textTheme.bodySmall),
                            for (final i in item.issues)
                              Text(describeIssue(i), style: const TextStyle(color: AfriCartColors.bad, fontSize: 12)),
                            const SizedBox(height: 4),
                            Row(
                              children: [
                                QuantityStepper(
                                  value: item.quantity,
                                  max: item.availableQuantity < 1 ? item.quantity : item.availableQuantity,
                                  onChanged: (q) => act(() => ref.read(cartProvider.notifier).setQuantity(item.id, q)),
                                ),
                                IconButton(
                                  tooltip: 'Remove',
                                  icon: const Icon(Icons.delete_outline_rounded),
                                  onPressed: () => act(() => ref.read(cartProvider.notifier).remove(item.id)),
                                ),
                              ],
                            ),
                          ],
                        ),
                      ),
                      Text(formatKes(item.lineTotalCents), style: const TextStyle(fontWeight: FontWeight.w600)),
                    ],
                  ),
                ),
              KeyValueRow('Subtotal from ${shop.name}', formatKes(shop.subtotalCents)),
            ],
          ),
        ),
      ),
    );
  }
}

class _CheckoutBar extends StatelessWidget {
  const _CheckoutBar({required this.cart, required this.hasAddress});
  final Cart cart;
  final bool hasAddress;

  @override
  Widget build(BuildContext context) {
    // A shop closed right now still lets the customer schedule for later.
    final blocked = cart.hasIssues && !cart.canSchedule;
    final laterOnly = cart.hasIssues && cart.canSchedule;
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            KeyValueRow('Items (${cart.itemCount})', formatKes(cart.itemsSubtotalCents), bold: true),
            const Text('Delivery fee is calculated at checkout.', style: TextStyle(fontSize: 12)),
            Gap.s,
            if (blocked)
              const Text('Fix the items marked above to continue.', style: TextStyle(color: AfriCartColors.bad))
            else if (!hasAddress)
              OutlinedButton.icon(
                onPressed: () => context.push('/addresses/new?returnTo=/checkout'),
                icon: const Icon(Icons.add_location_alt_outlined),
                label: const Text('Add a delivery address to check out'),
              )
            else if (laterOnly) ...[
              const Text('A shop is closed right now. You can schedule delivery for when it is open.', textAlign: TextAlign.center),
              Gap.s,
              FilledButton.icon(
                onPressed: () => context.push('/checkout'),
                icon: const Icon(Icons.schedule_rounded),
                label: const Text('Schedule for later'),
              ),
            ] else
              FilledButton(onPressed: () => context.push('/checkout'), child: const Text('Go to checkout')),
          ],
        ),
      ),
    );
  }
}
