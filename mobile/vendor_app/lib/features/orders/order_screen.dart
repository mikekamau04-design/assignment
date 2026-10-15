import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../data/models.dart';
import '../../data/vendor.dart';
import 'orders_screen.dart';

/// One shop's part of an order. The customer's exact address is never shown to the
/// shop: the rider brings everything to the customer.
class OrderScreen extends ConsumerStatefulWidget {
  const OrderScreen({super.key, required this.orderVendorId});
  final String orderVendorId;

  @override
  ConsumerState<OrderScreen> createState() => _OrderScreenState();
}

class _OrderScreenState extends ConsumerState<OrderScreen> {
  String? _busy;

  Future<void> _act(String action, {String? reason}) async {
    setState(() => _busy = action);
    try {
      final msg = await ref.read(ordersRepositoryProvider).act(widget.orderVendorId, action, reason: reason);
      if (mounted && msg != null) showMessage(context, msg);
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  Future<void> _decline() async {
    final reason = await showDialog<String>(context: context, builder: (_) => const _DeclineDialog());
    if (reason != null) await _act('reject', reason: reason);
  }

  @override
  Widget build(BuildContext context) {
    final order = ref.watch(vendorOrderProvider(widget.orderVendorId));
    return Scaffold(
      appBar: AppBar(title: Text(order.value?.orderNumber ?? 'Order')),
      body: RefreshIndicator(
        onRefresh: () async => ref.invalidate(vendorOrderProvider(widget.orderVendorId)),
        child: AsyncView(
          value: order,
          onRetry: () => ref.invalidate(vendorOrderProvider(widget.orderVendorId)),
          data: (o) => ListView(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 120),
            children: [
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Wrap(
                        spacing: 12,
                        runSpacing: 6,
                        crossAxisAlignment: WrapCrossAlignment.center,
                        children: [
                          StatusChip(o.status, label: vendorOrderStatusText[o.status]),
                          if (o.scheduledFor != null) StatusChip('SCHEDULED', label: 'Deliver ${formatSlot(o.scheduledFor!)}'),
                          if (o.status == 'PENDING' && o.acceptDeadlineAt != null) Countdown(until: o.acceptDeadlineAt!),
                        ],
                      ),
                      Gap.s,
                      Text('Placed ${formatDateTime(o.placedAt)}'),
                      if (o.customerFirstName != null)
                        Text(
                          'For ${o.customerFirstName}${o.customerArea == null ? '' : ' in ${o.customerArea}'}',
                          style: Theme.of(context).textTheme.bodySmall,
                        ),
                      if (o.rejectionReason != null) ...[Gap.s, Text('Reason: ${o.rejectionReason}')],
                    ],
                  ),
                ),
              ),
              if (o.pickupCode != null && (o.status == 'ACCEPTED' || o.status == 'PREPARING' || o.status == 'READY_FOR_PICKUP'))
                Card(
                  color: AfriCartColors.warnBg,
                  margin: const EdgeInsets.only(top: 12),
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      children: [
                        const Text('Pickup code', style: TextStyle(fontWeight: FontWeight.w700)),
                        Text(o.pickupCode!, style: const TextStyle(fontSize: 34, fontWeight: FontWeight.w800, letterSpacing: 8)),
                        const Text(
                          'Give this to the AfriCart rider when you hand over the items. Never give it to anyone else.',
                          textAlign: TextAlign.center,
                        ),
                      ],
                    ),
                  ),
                ),
              if (o.pickupCode == null &&
                  o.rider == null &&
                  (o.status == 'ACCEPTED' || o.status == 'PREPARING' || o.status == 'READY_FOR_PICKUP'))
                const Card(
                  margin: EdgeInsets.only(top: 12),
                  child: ListTile(
                    leading: Icon(Icons.two_wheeler_rounded),
                    title: Text('Finding a rider'),
                    subtitle: Text('The rider’s details and the pickup code appear here as soon as a rider takes the delivery.'),
                  ),
                ),
              if (o.rider != null) ...[
                const SectionHeader('Rider'),
                Card(
                  child: ListTile(
                    leading: const CircleAvatar(child: Icon(Icons.two_wheeler_rounded)),
                    title: Text(o.rider!.name),
                    subtitle: Text(
                      [
                        if (o.rider!.vehicle != null) o.rider!.vehicle!,
                        if (o.rider!.plateNumber != null) o.rider!.plateNumber!,
                      ].join(' · '),
                    ),
                    trailing: o.rider!.phone == null
                        ? null
                        : IconButton.filledTonal(
                            tooltip: 'Call the rider',
                            icon: const Icon(Icons.call_rounded),
                            onPressed: () => launchUrl(Uri.parse('tel:${o.rider!.phone}')),
                          ),
                  ),
                ),
              ],
              const SectionHeader('Items'),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    children: [
                      for (final i in o.items) KeyValueRow('${i.quantity} × ${i.name}', formatKes(i.lineTotalCents)),
                      const Divider(),
                      KeyValueRow('Items total', formatKes(o.subtotalCents)),
                      if (o.shopDiscountCents > 0) KeyValueRow('Your promo code', '−${formatKes(o.shopDiscountCents)}'),
                      KeyValueRow('AfriCart commission (${percentFromBps(o.commissionBps)})', '−${formatKes(o.commissionCents)}'),
                      KeyValueRow('You receive', formatKes(o.payoutCents), bold: true),
                      const Align(
                        alignment: Alignment.centerLeft,
                        child: Text('Added to your wallet when the order is delivered.', style: TextStyle(fontSize: 12)),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
      bottomNavigationBar: order.value == null ? null : _Actions(order: order.value!, busy: _busy, onAct: _act, onDecline: _decline),
    );
  }
}

String percentFromBps(int bps) => '${(bps / 100).toStringAsFixed(bps % 100 == 0 ? 0 : 2)}%';

class _Actions extends StatelessWidget {
  const _Actions({required this.order, required this.busy, required this.onAct, required this.onDecline});
  final VendorOrder order;
  final String? busy;
  final Future<void> Function(String action, {String? reason}) onAct;
  final VoidCallback onDecline;

  @override
  Widget build(BuildContext context) {
    final buttons = switch (order.status) {
      'PENDING' => [
        Expanded(
          child: OutlinedButton(
            style: OutlinedButton.styleFrom(foregroundColor: AfriCartColors.bad),
            onPressed: busy == null ? onDecline : null,
            child: const Text('Decline'),
          ),
        ),
        Gap.m,
        Expanded(
          flex: 2,
          child: PrimaryButton(label: 'Accept order', busy: busy == 'accept', onPressed: busy == null ? () => onAct('accept') : null),
        ),
      ],
      'ACCEPTED' => [
        Expanded(
          child: OutlinedButton(onPressed: busy == null ? () => onAct('preparing') : null, child: const Text('Start preparing')),
        ),
        Gap.m,
        Expanded(
          child: PrimaryButton(label: 'Ready for pickup', busy: busy == 'ready', onPressed: busy == null ? () => onAct('ready') : null),
        ),
      ],
      'PREPARING' => [
        Expanded(
          child: PrimaryButton(label: 'Ready for pickup', busy: busy == 'ready', onPressed: busy == null ? () => onAct('ready') : null),
        ),
      ],
      'READY_FOR_PICKUP' => [
        const Expanded(child: Text('Waiting for the rider. Check the pickup code when they arrive.', textAlign: TextAlign.center)),
      ],
      _ => const <Widget>[],
    };
    if (buttons.isEmpty) return const SizedBox.shrink();
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
        child: Row(children: buttons),
      ),
    );
  }
}

class _DeclineDialog extends StatefulWidget {
  const _DeclineDialog();
  @override
  State<_DeclineDialog> createState() => _DeclineDialogState();
}

class _DeclineDialogState extends State<_DeclineDialog> {
  final _text = TextEditingController();
  static const _quick = ['Out of stock', 'Closing early today', 'Cannot prepare in time'];

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Decline this order?'),
    content: SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('The customer is refunded for your items automatically. Declining often lowers how customers see your shop.'),
          Gap.m,
          Wrap(
            spacing: 6,
            children: [for (final q in _quick) ActionChip(label: Text(q), onPressed: () => setState(() => _text.text = q))],
          ),
          Gap.s,
          TextField(
            controller: _text,
            maxLength: 500,
            onChanged: (_) => setState(() {}),
            decoration: const InputDecoration(labelText: 'Reason (shown to the customer)'),
          ),
        ],
      ),
    ),
    actions: [
      TextButton(onPressed: () => Navigator.pop(context), child: const Text('Keep order')),
      FilledButton(
        style: FilledButton.styleFrom(backgroundColor: AfriCartColors.bad, minimumSize: const Size(0, 44)),
        onPressed: _text.text.trim().length < 5 ? null : () => Navigator.pop(context, _text.text.trim()),
        child: const Text('Decline'),
      ),
    ],
  );
}
