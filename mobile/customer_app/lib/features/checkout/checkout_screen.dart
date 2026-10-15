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
  final _promoField = TextEditingController();
  final _key = OrdersRepository.newIdempotencyKey();
  String? _addressId;
  bool _busy = false;
  Object? _error;

  /// Scheduled delivery: false = as soon as possible; with a chosen one-hour slot.
  bool _later = false;
  String? _day;
  DateTime? _slot;

  /// The promo code that applied (checked by the server's price quote).
  String? _promo;
  String? _promoError;
  bool _checkingPromo = false;

  @override
  void dispose() {
    _instructions.dispose();
    _promoField.dispose();
    super.dispose();
  }

  Future<void> _applyPromo(String addressId) async {
    final code = _promoField.text.trim().toUpperCase(); // codes are not case-sensitive
    if (code.isEmpty) return;
    setState(() {
      _checkingPromo = true;
      _promoError = null;
    });
    try {
      await ref.read(quoteProvider((addressId: addressId, promoCode: code, deliverAt: _slotIfLater)).future);
      setState(() => _promo = code);
    } on ApiException catch (e) {
      setState(() => _promoError = e.message);
    } finally {
      if (mounted) setState(() => _checkingPromo = false);
    }
  }

  DateTime? get _slotIfLater => _later ? _slot : null;

  void _removePromo() => setState(() {
    _promo = null;
    _promoError = null;
    _promoField.clear();
  });

  Future<void> _placeOrder(String addressId) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final order = await ref
          .read(ordersRepositoryProvider)
          .checkout(
            addressId: addressId,
            instructions: _instructions.text,
            promoCode: _promo,
            deliverAt: _slotIfLater,
            idempotencyKey: _key,
          );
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
                const SectionHeader('When?'),
                _WhenPicker(
                  addressId: chosen.id,
                  // Only scheduling is possible while a shop is closed right now.
                  nowAllowed: cart?.canCheckout ?? true,
                  later: _later || !(cart?.canCheckout ?? true),
                  day: _day,
                  slot: _slot,
                  onLater: (v) => setState(() {
                    _later = v;
                    if (!v) _slot = null;
                  }),
                  onDay: (d) => setState(() {
                    _day = d;
                    _slot = null;
                  }),
                  onSlot: (s) => setState(() {
                    _later = true;
                    _slot = s;
                  }),
                ),
                const SectionHeader('Promo code'),
                if (_promo != null)
                  Card(
                    child: ListTile(
                      leading: const Icon(Icons.local_offer_rounded, color: AfriCartColors.good),
                      title: Text(_promo!),
                      subtitle: const Text('Applied'),
                      trailing: TextButton(onPressed: _removePromo, child: const Text('Remove')),
                    ),
                  )
                else
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Expanded(
                        child: TextField(
                          controller: _promoField,
                          textCapitalization: TextCapitalization.characters,
                          decoration: InputDecoration(
                            labelText: 'Promo code',
                            hintText: 'e.g. WELCOME100',
                            prefixIcon: const Icon(Icons.local_offer_outlined),
                            errorText: _promoError,
                            errorMaxLines: 3,
                          ),
                          onSubmitted: (_) => _applyPromo(chosen.id),
                        ),
                      ),
                      Gap.s,
                      Padding(
                        padding: const EdgeInsets.only(top: 6),
                        child: OutlinedButton(
                          // The theme makes buttons full-width; here it sits beside the field.
                          style: OutlinedButton.styleFrom(minimumSize: const Size(88, 52)),
                          onPressed: _checkingPromo ? null : () => _applyPromo(chosen.id),
                          child: _checkingPromo
                              ? const SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2))
                              : const Text('Apply'),
                        ),
                      ),
                    ],
                  ),
                const SectionHeader('Summary'),
                _QuoteCard(addressId: chosen.id, promoCode: _promo, deliverAt: _slotIfLater, shopCount: cart?.vendorCount ?? 1),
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
                  label: _later && _slot != null ? 'Place order for ${formatSlot(_slot!)}' : 'Place order',
                  busy: _busy,
                  onPressed:
                      (user?.emailVerified ?? false) &&
                          (user?.phone.isNotEmpty ?? false) &&
                          // Scheduling needs a slot; "now" needs the shops open now.
                          ((_later || !(cart?.canCheckout ?? true)) ? _slot != null : true)
                      ? () => _placeOrder(chosen.id)
                      : null,
                ),
              ),
            ),
    );
  }
}

class _QuoteCard extends ConsumerWidget {
  const _QuoteCard({required this.addressId, required this.shopCount, this.promoCode, this.deliverAt});
  final String addressId;
  final String? promoCode;
  final DateTime? deliverAt;
  final int shopCount;

  @override
  Widget build(BuildContext context, WidgetRef ref) => Card(
    child: Padding(
      padding: const EdgeInsets.all(16),
      child: AsyncView(
        value: ref.watch(quoteProvider((addressId: addressId, promoCode: promoCode, deliverAt: deliverAt))),
        onRetry: () => ref.invalidate(quoteProvider((addressId: addressId, promoCode: promoCode, deliverAt: deliverAt))),
        data: (q) => Column(
          children: [
            KeyValueRow('Items', formatKes(q.itemsSubtotalCents)),
            KeyValueRow(
              'Delivery${q.distanceKm == null ? '' : ' (${formatDistance(q.distanceKm!)}, ${q.shopCount} pickup${q.shopCount == 1 ? '' : 's'})'}',
              formatKes(q.deliveryFeeCents),
            ),
            if (q.serviceFeeCents > 0) KeyValueRow('Service fee', formatKes(q.serviceFeeCents)),
            if (q.discountCents > 0) KeyValueRow('Promo ${q.promoCode ?? ''}', '−${formatKes(q.discountCents)}'),
            const Divider(),
            KeyValueRow('Total', formatKes(q.totalCents), bold: true),
          ],
        ),
      ),
    ),
  );
}

/// As soon as possible, or a one-hour slot on a chosen day (only slots every shop is open for).
class _WhenPicker extends ConsumerWidget {
  const _WhenPicker({
    required this.addressId,
    required this.nowAllowed,
    required this.later,
    required this.day,
    required this.slot,
    required this.onLater,
    required this.onDay,
    required this.onSlot,
  });
  final String addressId;
  final bool nowAllowed;
  final bool later;
  final String? day;
  final DateTime? slot;
  final ValueChanged<bool> onLater;
  final ValueChanged<String> onDay;
  final ValueChanged<DateTime> onSlot;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        SegmentedButton<bool>(
          segments: [
            ButtonSegment(value: false, label: const Text('As soon as possible'), enabled: nowAllowed),
            const ButtonSegment(value: true, label: Text('Schedule')),
          ],
          selected: {later},
          onSelectionChanged: (s) => onLater(s.first),
        ),
        if (!nowAllowed)
          const Padding(
            padding: EdgeInsets.only(top: 8),
            child: Text('A shop is closed right now: choose a time when it is open.', style: TextStyle(fontSize: 13)),
          ),
        if (later) ...[
          Gap.m,
          AsyncView(
            value: ref.watch(deliverySlotsProvider(addressId)),
            onRetry: () => ref.invalidate(deliverySlotsProvider(addressId)),
            data: (s) {
              if (s.shopsWithoutHours.isNotEmpty) {
                return Text('${s.shopsWithoutHours.join(', ')} only take${s.shopsWithoutHours.length == 1 ? 's' : ''} orders for now.');
              }
              if (s.days.isEmpty) return const Text('No delivery times are open in the next days.');
              final current = s.days.where((d) => d.date == day).firstOrNull ?? s.days.first;
              return Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  SizedBox(
                    height: 44,
                    child: ListView(
                      scrollDirection: Axis.horizontal,
                      children: [
                        for (final d in s.days)
                          Padding(
                            padding: const EdgeInsets.only(right: 8),
                            child: ChoiceChip(
                              label: Text(formatDayLabel(d.date)),
                              selected: d.date == current.date,
                              onSelected: (_) => onDay(d.date),
                            ),
                          ),
                      ],
                    ),
                  ),
                  Gap.s,
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      for (final start in current.starts)
                        ChoiceChip(
                          label: Text('${formatTime(start)}–${formatTime(start.add(const Duration(hours: 1)))}'),
                          selected: slot == start,
                          onSelected: (_) => onSlot(start),
                        ),
                    ],
                  ),
                ],
              );
            },
          ),
        ],
      ],
    );
  }
}
