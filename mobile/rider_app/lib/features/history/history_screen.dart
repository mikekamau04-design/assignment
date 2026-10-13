import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/models.dart';
import '../../data/rider.dart';

/// Finished deliveries: delivered (with what was earned) or not delivered.
class HistoryScreen extends ConsumerWidget {
  const HistoryScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) => Scaffold(
    appBar: AppBar(title: const Text('Delivery history')),
    body: RefreshIndicator(
      onRefresh: () async => ref.invalidate(historyProvider),
      child: AsyncView(
        value: ref.watch(historyProvider),
        onRetry: () => ref.invalidate(historyProvider),
        isEmpty: (l) => l.isEmpty,
        empty: const EmptyView(
          icon: Icons.history_rounded,
          art: 'orders',
          title: 'No deliveries yet',
          message: 'Deliveries you complete appear here.',
        ),
        data: (list) {
          final delivered = list.where((d) => d.status == 'DELIVERED');
          final earned = delivered.fold<int>(0, (s, d) => s + d.earningCents);
          final km = delivered.fold<double>(0, (s, d) => s + d.routeKm);
          return ListView(
            children: [
              Padding(
                padding: const EdgeInsets.all(16),
                child: Text(
                  '${delivered.length} delivered · ${formatDistance(km)} · ${formatKes(earned)}'
                  '${list.length == 50 ? ' (latest 50)' : ''}',
                  style: Theme.of(context).textTheme.titleSmall,
                ),
              ),
              for (final d in list) ...[
                ListTile(
                  leading: Icon(
                    d.status == 'DELIVERED' ? Icons.check_circle_outline_rounded : Icons.cancel_outlined,
                    color: d.status == 'DELIVERED' ? AfriCartColors.good : AfriCartColors.bad,
                  ),
                  title: Text(d.orderNumber, style: const TextStyle(fontWeight: FontWeight.w600)),
                  subtitle: Text(
                    [
                      deliveryStatusText[d.status] ?? humanize(d.status),
                      if (d.deliveredAt != null) formatDateTime(d.deliveredAt!),
                      formatDistance(d.routeKm),
                    ].join(' · '),
                  ),
                  trailing: Text(formatKes(d.earningCents), style: const TextStyle(fontWeight: FontWeight.w700)),
                ),
                const Divider(height: 1),
              ],
            ],
          );
        },
      ),
    ),
  );
}
