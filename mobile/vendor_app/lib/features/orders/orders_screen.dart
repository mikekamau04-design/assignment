import 'dart:async';

import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/models.dart';
import '../../data/vendor.dart';

/// Orders by stage: new (accept or decline), in progress, and done.
class OrdersScreen extends ConsumerWidget {
  const OrdersScreen({super.key});

  static const _tabs = [
    ('New', 'PENDING'),
    ('Accepted', 'ACCEPTED'),
    ('Preparing', 'PREPARING'),
    ('Ready', 'READY_FOR_PICKUP'),
    ('Collected', 'PICKED_UP'),
    ('All', null),
  ];

  @override
  Widget build(BuildContext context, WidgetRef ref) => DefaultTabController(
    length: _tabs.length,
    child: Scaffold(
      appBar: AppBar(
        title: const Text('Orders'),
        bottom: TabBar(
          isScrollable: true,
          tabAlignment: TabAlignment.start,
          tabs: [for (final t in _tabs) Tab(text: t.$1)],
        ),
      ),
      body: TabBarView(children: [for (final t in _tabs) _OrderList(status: t.$2)]),
    ),
  );
}

class _OrderList extends ConsumerWidget {
  const _OrderList({required this.status});
  final String? status;

  @override
  Widget build(BuildContext context, WidgetRef ref) => RefreshIndicator(
    onRefresh: () async => ref.invalidate(vendorOrdersProvider(status)),
    child: AsyncView(
      value: ref.watch(vendorOrdersProvider(status)),
      onRetry: () => ref.invalidate(vendorOrdersProvider(status)),
      isEmpty: (l) => l.isEmpty,
      empty: const EmptyView(icon: Icons.receipt_long_outlined, art: 'orders', title: 'No orders here'),
      data: (list) => ListView(
        padding: const EdgeInsets.all(16),
        children: [for (final o in list) OrderTile(order: o)],
      ),
    ),
  );
}

/// One order in a list. A new order shows the time left to accept it.
class OrderTile extends StatelessWidget {
  const OrderTile({super.key, required this.order});
  final VendorOrderSummary order;

  @override
  Widget build(BuildContext context) => Card(
    margin: const EdgeInsets.only(bottom: 10),
    child: InkWell(
      borderRadius: BorderRadius.circular(12),
      onTap: () => context.push('/order/${order.orderVendorId}'),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(order.orderNumber, style: const TextStyle(fontWeight: FontWeight.w700)),
                ),
                Text(formatKes(order.payoutCents), style: const TextStyle(fontWeight: FontWeight.w700)),
              ],
            ),
            const SizedBox(height: 4),
            Text('${order.itemCount} item${order.itemCount == 1 ? '' : 's'} · ${formatTime(order.placedAt)}'),
            const SizedBox(height: 8),
            Wrap(
              spacing: 12,
              runSpacing: 6,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                StatusChip(order.status, label: vendorOrderStatusText[order.status]),
                if (order.scheduledFor != null) StatusChip('SCHEDULED', label: 'Deliver ${formatSlot(order.scheduledFor!)}'),
                if (order.status == 'PENDING' && order.acceptDeadlineAt != null) Countdown(until: order.acceptDeadlineAt!),
              ],
            ),
          ],
        ),
      ),
    ),
  );
}

/// "4:32 left" to accept; after the deadline the API treats the order as declined.
class Countdown extends StatefulWidget {
  const Countdown({super.key, required this.until});
  final DateTime until;

  @override
  State<Countdown> createState() => _CountdownState();
}

class _CountdownState extends State<Countdown> {
  late final Timer _timer = Timer.periodic(const Duration(seconds: 1), (_) => setState(() {}));

  @override
  void dispose() {
    _timer.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final left = widget.until.difference(DateTime.now());
    if (left.isNegative) {
      return const Text(
        'Time is up',
        style: TextStyle(color: AfriCartColors.bad, fontWeight: FontWeight.w600),
      );
    }
    final m = left.inMinutes;
    final s = (left.inSeconds % 60).toString().padLeft(2, '0');
    final text = m >= 60 ? '${left.inHours} h ${m % 60} min left' : '$m:$s left';
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(Icons.timer_outlined, size: 16, color: m < 2 ? AfriCartColors.bad : AfriCartColors.warn),
        const SizedBox(width: 4),
        Text(
          text,
          style: TextStyle(color: m < 2 ? AfriCartColors.bad : AfriCartColors.warn, fontWeight: FontWeight.w600),
        ),
      ],
    );
  }
}
