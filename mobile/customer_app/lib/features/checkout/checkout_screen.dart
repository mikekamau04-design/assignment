import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/addresses.dart';
import '../../data/cart.dart';
import '../../data/orders.dart';

/// Delivery address, price breakdown, and placing the order. One tap makes one
/// order, even if the network drops and the request is retried (Idempotency-Key).
class CheckoutScreen extends ConsumerStatefulWidget {
  const CheckoutScreen({super.key});

  @override
  ConsumerState<CheckoutScreen> createState() => _CheckoutScreenState();
}

class _CheckoutScreenState extends ConsumerState<CheckoutScreen> {
  final _instructions = TextEditingController();
  final _key = OrdersRepository.newIdempotencyKey();
  String? _addressId;
  bool _busy = false;
  Object? _error;

  @override
  void dispose() {
    _instructions.dispose();
    super.dispose();
  }

  Future<void> _placeOrder(String addressId) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final order = await ref
          .read(ordersRepositoryProvider)
          .checkout(addressId: addressId, instructions: _instructions.text, idempotencyKey: _key);
      if (mounted) context.pushReplacement('/pay/${order.id}');
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = ref.watch(currentUserProvider);
    final addresses = ref.watch(addressesProvider).value ?? const <Address>[];
    final chosen =
        addresses.where((a) => a.id == (_addressId ?? ref.watch(shoppingLocationProvider)?.address?.id)).firstOrNull ??
        addresses.firstOrNull;
    final cart = ref.watch(cartProvider).value;

    return Scaffold(
      appBar: AppBar(title: const Text('Checkout')),
      body: chosen == null
          ? EmptyView(
              icon: Icons.add_location_alt_outlined,
              title: 'Add a delivery address',
              action: FilledButton(onPressed: () => context.push('/addresses/new?returnTo=/checkout'), child: const Text('Add address')),
            )
          : ListView(
              padding: const EdgeInsets.all(16),
              children: [
                FormErrorBanner(_error),
                if (user != null && user.phone.isEmpty)
                  Card(
                    color: AfriCartColors.warnBg,
                    child: ListTile(
                      leading: const Icon(Icons.phone_iphone_rounded, color: AfriCartColors.warn),
                      title: const Text('Add your phone number to place an order'),
                      subtitle: const Text('The rider calls it, and you pay with M-Pesa from it.'),
                      trailing: TextButton(onPressed: () => context.push('/add-phone?next=/checkout'), child: const Text('Add')),
                    ),
                  ),
                if (user != null && !user.emailVerified)
                  Card(
                    color: AfriCartColors.warnBg,
                    child: ListTile(
                      leading: const Icon(Icons.mark_email_unread_outlined, color: AfriCartColors.warn),
                      title: const Text('Verify your email to place an order'),
                      trailing: TextButton(onPressed: () => context.push('/verify-email?next=/checkout'), child: const Text('Verify')),
                    ),
                  ),
                const SectionHeader('Deliver to'),
                Card(
                  child: Column(
                    children: [
                      for (final a in addresses)
                        RadioListTile<String>(
                          value: a.id,
                          // ignore: deprecated_member_use
                          groupValue: chosen.id,
                          // ignore: deprecated_member_use
                          onChanged: (v) => setState(() => _addressId = v),
                          title: Text(a.title),
                          subtitle: Text([a.addressLine, if (a.landmark != null) a.landmark!].join(' · '), maxLines: 2),
                        ),
                      ListTile(
                        leading: const Icon(Icons.add_rounded),
                        title: const Text('Add another address'),
                        onTap: () => context.push('/addresses/new'),
                      ),
                    ],
                  ),
                ),
                Gap.m,
                TextField(
                  controller: _instructions,
                  maxLength: 500,
                  maxLines: 2,
                  decoration: const InputDecoration(labelText: 'Note for the rider (optional)', hintText: 'e.g. Call when at the gate'),
                ),
                const SectionHeader('Summary'),
                _QuoteCard(addressId: chosen.id, shopCount: cart?.vendorCount ?? 1),
                Gap.m,
                const Text(
                  'You pay with M-Pesa on the next screen. Each shop then has a few minutes to accept; '
                  'if a shop declines, you are refunded for its items automatically.',
                  style: TextStyle(fontSize: 13),
                ),
              ],
            ),
      bottomNavigationBar: chosen == null
          ? null
          : SafeArea(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
                child: PrimaryButton(
                  label: 'Place order',
                  busy: _busy,
                  onPressed: (user?.emailVerified ?? false) && (user?.phone.isNotEmpty ?? false) ? () => _placeOrder(chosen.id) : null,
                ),
              ),
            ),
    );
  }
}

class _QuoteCard extends ConsumerWidget {
  const _QuoteCard({required this.addressId, required this.shopCount});
  final String addressId;
  final int shopCount;

  @override
  Widget build(BuildContext context, WidgetRef ref) => Card(
    child: Padding(
      padding: const EdgeInsets.all(16),
      child: AsyncView(
        value: ref.watch(quoteProvider(addressId)),
        onRetry: () => ref.invalidate(quoteProvider(addressId)),
        data: (q) => Column(
          children: [
            KeyValueRow('Items', formatKes(q.itemsSubtotalCents)),
            KeyValueRow(
              'Delivery${q.distanceKm == null ? '' : ' (${formatDistance(q.distanceKm!)}, ${q.shopCount} pickup${q.shopCount == 1 ? '' : 's'})'}',
              formatKes(q.deliveryFeeCents),
            ),
            if (q.serviceFeeCents > 0) KeyValueRow('Service fee', formatKes(q.serviceFeeCents)),
            const Divider(),
            KeyValueRow('Total', formatKes(q.totalCents), bold: true),
          ],
        ),
      ),
    ),
  );
}
