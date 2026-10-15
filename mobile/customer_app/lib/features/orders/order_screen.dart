import 'dart:async';

import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/orders.dart';
import 'order_status.dart';
import '../../data/favourites.dart';

/// One order: live status, each shop's part, totals, timeline, and what the
/// customer can do next (pay, track the rider, cancel, rate).
class OrderScreen extends ConsumerWidget {
  const OrderScreen({super.key, required this.orderId});
  final String orderId;

  static const _riderStages = {
    'RIDER_ASSIGNED',
    'RIDER_GOING_TO_VENDOR',
    'PICKING_UP',
    'ALL_ITEMS_COLLECTED',
    'OUT_FOR_DELIVERY', //
  };

  Future<void> _cancel(BuildContext context, WidgetRef ref, OrderDetail o) async {
    final reason = await showDialog<String>(context: context, builder: (_) => const _CancelDialog());
    if (reason == null) return;
    try {
      await ref.read(ordersRepositoryProvider).cancel(o.id, reason);
      if (context.mounted) {
        showMessage(
          context,
          o.paymentStatus == 'SUCCESSFUL'
              ? (o.paidByCard
                    ? 'Order cancelled. Your refund is on its way back to your card (banks take 5 to 10 working days).'
                    : 'Order cancelled. Your refund is on its way to M-Pesa.')
              : 'Order cancelled.',
        );
      }
    } catch (e) {
      if (context.mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final order = ref.watch(orderProvider(orderId));
    return Scaffold(
      appBar: AppBar(title: Text(order.value?.orderNumber ?? 'Order')),
      body: RefreshIndicator(
        onRefresh: () async => ref.invalidate(orderProvider(orderId)),
        child: AsyncView(
          value: order,
          onRetry: () => ref.invalidate(orderProvider(orderId)),
          data: (o) => ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      StatusChip(o.status, label: orderStatusLabel(o.status)),
                      Gap.m,
                      OrderProgress(status: o.status),
                      if (o.cancelReason != null) ...[Gap.m, Text('Reason: ${o.cancelReason}')],
                      if (o.awaitingPayment) ...[
                        Gap.m,
                        FilledButton.icon(
                          onPressed: () => context.push('/pay/${o.id}'),
                          icon: const Icon(Icons.payments_outlined),
                          label: Text('Pay ${formatKes(o.totalCents)} with M-Pesa'),
                        ),
                      ],
                      if (_riderStages.contains(o.status)) ...[
                        Gap.m,
                        FilledButton.icon(
                          onPressed: () => context.push('/order/${o.id}/track'),
                          icon: const Icon(Icons.two_wheeler_rounded),
                          label: const Text('Track your rider'),
                        ),
                      ],
                      if (o.isDelivered) ...[
                        Gap.m,
                        OutlinedButton.icon(
                          onPressed: () => context.push('/order/${o.id}/rate'),
                          icon: const Icon(Icons.star_outline_rounded),
                          label: const Text('Rate shops and rider'),
                        ),
                      ],
                      if (!o.awaitingPayment) ...[Gap.s, _OrderAgainButton(orderId: o.id)],
                    ],
                  ),
                ),
              ),
              const SectionHeader('Shops'),
              for (final part in o.shops)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: Card(
                    child: Padding(
                      padding: const EdgeInsets.all(12),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Expanded(
                                child: Text(part.shopName, style: const TextStyle(fontWeight: FontWeight.w700)),
                              ),
                              StatusChip(part.status, label: partStatusText[part.status]),
                            ],
                          ),
                          if (part.rejectionReason != null)
                            Padding(padding: const EdgeInsets.only(top: 4), child: Text('Reason: ${part.rejectionReason}')),
                          const Divider(height: 16),
                          for (final line in part.items) KeyValueRow('${line.quantity} × ${line.name}', formatKes(line.lineTotalCents)),
                        ],
                      ),
                    ),
                  ),
                ),
              const SectionHeader('Payment'),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    children: [
                      KeyValueRow('Items', formatKes(o.itemsSubtotalCents)),
                      KeyValueRow('Delivery', formatKes(o.deliveryFeeCents)),
                      if (o.serviceFeeCents > 0) KeyValueRow('Service fee', formatKes(o.serviceFeeCents)),
                      if (o.discountCents > 0)
                        KeyValueRow(o.promoCode == null ? 'Discount' : 'Promo ${o.promoCode}', '−${formatKes(o.discountCents)}'),
                      const Divider(),
                      KeyValueRow('Total', formatKes(o.totalCents), bold: true),
                      Align(
                        alignment: Alignment.centerLeft,
                        child: StatusChip(o.paymentStatus, label: '${o.paidWith ?? 'Payment'}: ${humanize(o.paymentStatus)}'),
                      ),
                      if (o.scheduledFor != null)
                        Align(
                          alignment: Alignment.centerLeft,
                          child: Padding(
                            padding: const EdgeInsets.only(top: 6),
                            child: StatusChip('SCHEDULED', label: 'Delivery ${formatSlot(o.scheduledFor!)}'),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
              if (o.deliveryAddress != null) ...[
                const SectionHeader('Delivery'),
                ListTile(contentPadding: EdgeInsets.zero, leading: const Icon(Icons.place_outlined), title: Text(o.deliveryAddress!)),
              ],
              const SectionHeader('History'),
              for (final t in o.timeline.reversed)
                ListTile(
                  dense: true,
                  contentPadding: EdgeInsets.zero,
                  leading: const Icon(Icons.history_rounded, size: 20),
                  title: Text(orderStatusLabel(t.status)),
                  subtitle: t.note == null ? null : Text(t.note!),
                  trailing: Text(formatDateTime(t.at), style: Theme.of(context).textTheme.bodySmall),
                ),
              if (o.customerMayCancel) ...[
                Gap.l,
                OutlinedButton(
                  style: OutlinedButton.styleFrom(foregroundColor: AfriCartColors.bad),
                  onPressed: () => _cancel(context, ref, o),
                  child: const Text('Cancel order'),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _CancelDialog extends StatefulWidget {
  const _CancelDialog();
  @override
  State<_CancelDialog> createState() => _CancelDialogState();
}

class _CancelDialogState extends State<_CancelDialog> {
  final _text = TextEditingController();
  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Cancel this order?'),
    content: Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        const Text('You can cancel until a shop accepts the order. Anything you paid is refunded to M-Pesa.'),
        Gap.m,
        TextField(
          controller: _text,
          maxLength: 200,
          decoration: const InputDecoration(labelText: 'Why? (helps us improve)'),
        ),
      ],
    ),
    actions: [
      TextButton(onPressed: () => Navigator.pop(context), child: const Text('Keep order')),
      FilledButton(
        style: FilledButton.styleFrom(backgroundColor: AfriCartColors.bad, minimumSize: const Size(0, 44)),
        onPressed: () => Navigator.pop(context, _text.text.trim().isEmpty ? 'Changed my mind' : _text.text.trim()),
        child: const Text('Cancel order'),
      ),
    ],
  );
}

/// Puts this order's items back in the cart; says which could not be added (sold out, gone...).
class _OrderAgainButton extends ConsumerStatefulWidget {
  const _OrderAgainButton({required this.orderId});
  final String orderId;

  @override
  ConsumerState<_OrderAgainButton> createState() => _OrderAgainButtonState();
}

class _OrderAgainButtonState extends ConsumerState<_OrderAgainButton> {
  bool _busy = false;

  Future<void> _go() async {
    setState(() => _busy = true);
    try {
      final r = await orderAgain(ref, widget.orderId);
      if (!mounted) return;
      setState(() => _busy = false); // done: the button stops spinning before any message
      if (r.skipped.isNotEmpty) {
        await showDialog<void>(
          context: context,
          builder: (d) => AlertDialog(
            title: Text(r.added.isEmpty ? 'Nothing could be added' : 'Some items could not be added'),
            content: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [for (final s in r.skipped) Text('• ${s.name}: ${s.reason}')],
            ),
            actions: [TextButton(onPressed: () => Navigator.pop(d), child: const Text('OK'))],
          ),
        );
      }
      if (mounted && r.added.isNotEmpty) unawaited(context.push('/cart'));
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => OutlinedButton.icon(
    onPressed: _busy ? null : _go,
    icon: _busy ? const SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.replay_rounded),
    label: const Text('Order again'),
  );
}
