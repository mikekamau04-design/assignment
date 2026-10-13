import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/orders.dart';
import 'order_status.dart';

class OrdersScreen extends ConsumerWidget {
  const OrdersScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final orders = ref.watch(ordersProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Orders')),
      body: RefreshIndicator(
        onRefresh: () async => ref.invalidate(ordersProvider),
        child: AsyncView(
          value: orders,
          onRetry: () => ref.invalidate(ordersProvider),
          isEmpty: (l) => l.isEmpty,
          empty: EmptyView(
            icon: Icons.receipt_long_outlined,
            art: 'orders',
            title: 'No orders yet',
            message: 'Your orders and their delivery will show here.',
            action: FilledButton(onPressed: () => context.go('/home'), child: const Text('Start shopping')),
          ),
          data: (list) => ListView.separated(
            padding: const EdgeInsets.all(16),
            itemCount: list.length,
            separatorBuilder: (_, _) => const SizedBox(height: 10),
            itemBuilder: (_, i) {
              final o = list[i];
              return Card(
                child: InkWell(
                  borderRadius: BorderRadius.circular(12),
                  onTap: () => context.push('/order/${o.id}'),
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Expanded(
                              child: Text(o.orderNumber, style: const TextStyle(fontWeight: FontWeight.w700)),
                            ),
                            Text(formatKes(o.totalCents), style: const TextStyle(fontWeight: FontWeight.w700)),
                          ],
                        ),
                        const SizedBox(height: 4),
                        Text(o.shopNames, maxLines: 1, overflow: TextOverflow.ellipsis),
                        const SizedBox(height: 8),
                        Row(
                          children: [
                            StatusChip(o.status, label: orderStatusLabel(o.status)),
                            const Spacer(),
                            Text(formatDateTime(o.placedAt), style: Theme.of(context).textTheme.bodySmall),
                          ],
                        ),
                      ],
                    ),
                  ),
                ),
              );
            },
          ),
        ),
      ),
    );
  }
}
