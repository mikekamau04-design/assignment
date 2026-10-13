import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/models.dart';
import '../../data/vendor.dart';
import '../orders/orders_screen.dart';
import '../account/branches_screen.dart';

/// The shop at a glance: approval, open/closed, today's money, and orders that need a decision.
class DashboardScreen extends ConsumerWidget {
  const DashboardScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final vendor = ref.watch(vendorProvider);
    final unread = ref.watch(unreadCountProvider);
    return Scaffold(
      appBar: AppBar(
        title: const BranchSwitcher(),
        actions: [
          IconButton(
            tooltip: 'Notifications',
            onPressed: () => context.push('/notifications'),
            icon: Badge(isLabelVisible: unread > 0, label: Text('$unread'), child: const Icon(Icons.notifications_none_rounded)),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () async {
          ref.invalidate(vendorProvider);
          ref.invalidate(vendorOrdersProvider);
          ref.invalidate(walletProvider);
        },
        child: AsyncView(
          value: vendor,
          onRetry: () => ref.invalidate(vendorProvider),
          data: (v) => ListView(
            padding: const EdgeInsets.all(16),
            children: [
              _ApprovalBanner(vendor: v),
              const PushPrompt(why: 'New orders ring even when the app is closed, so you can accept them in time.'),
              _OpenCard(vendor: v),
              Gap.m,
              const _Numbers(),
              const SectionHeader('Needs your decision'),
              const _NewOrders(),
              const SectionHeader('Quick links'),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  ActionChip(
                    avatar: const Icon(Icons.add_rounded),
                    label: const Text('Add a product'),
                    onPressed: () => context.push('/product/new'),
                  ),
                  ActionChip(
                    avatar: const Icon(Icons.schedule_rounded),
                    label: const Text('Opening hours'),
                    onPressed: () => context.push('/shop'),
                  ),
                  ActionChip(
                    avatar: const Icon(Icons.star_outline_rounded),
                    label: const Text('Reviews'),
                    onPressed: () => context.push('/reviews'),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ApprovalBanner extends StatelessWidget {
  const _ApprovalBanner({required this.vendor});
  final VendorProfile vendor;

  @override
  Widget build(BuildContext context) {
    final (bg, fg, icon, title, body, action) = switch (vendor.status) {
      'PENDING_APPROVAL' => (
        AfriCartColors.warnBg,
        AfriCartColors.warn,
        Icons.hourglass_top_rounded,
        'Your application is being reviewed',
        'You can add products now. Customers see your shop once AfriCart approves it.',
        null as (String, String)?,
      ),
      'REJECTED' => (
        AfriCartColors.badBg,
        AfriCartColors.bad,
        Icons.error_outline_rounded,
        'Your application was not approved',
        vendor.rejectionReason ?? 'See the reason in your documents.',
        ('Fix and resubmit', '/documents'),
      ),
      'SUSPENDED' => (
        AfriCartColors.badBg,
        AfriCartColors.bad,
        Icons.block_rounded,
        'Your shop is suspended',
        'Customers cannot order from you. You can still withdraw what you have earned. Contact AfriCart support.',
        null,
      ),
      _ => (null, null, null, null, null, null),
    };
    if (bg == null) return const SizedBox.shrink();
    return Card(
      color: bg,
      margin: const EdgeInsets.only(bottom: 12),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(icon, color: fg),
            Gap.m,
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title!,
                    style: TextStyle(color: fg, fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 4),
                  Text(body!),
                  if (action != null) TextButton(onPressed: () => context.push(action.$2), child: Text(action.$1)),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _OpenCard extends ConsumerStatefulWidget {
  const _OpenCard({required this.vendor});
  final VendorProfile vendor;

  @override
  ConsumerState<_OpenCard> createState() => _OpenCardState();
}

class _OpenCardState extends ConsumerState<_OpenCard> {
  bool _busy = false;

  Future<void> _toggle(bool open) async {
    if (!open &&
        !await confirm(
          context,
          title: 'Close the shop?',
          message: 'New orders stop until you open again. Orders you already accepted continue.',
          confirmLabel: 'Close shop',
        )) {
      return;
    }
    setState(() => _busy = true);
    try {
      final msg = await ref.read(vendorProvider.notifier).setOpen(open);
      if (mounted) showMessage(context, msg ?? (open ? 'Your shop is open.' : 'Your shop is closed.'));
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final v = widget.vendor;
    return Card(
      child: SwitchListTile(
        value: v.isOpen,
        onChanged: !v.approved || _busy ? null : _toggle,
        secondary: Icon(
          v.isOpen ? Icons.storefront_rounded : Icons.store_mall_directory_outlined,
          color: v.isOpen ? AfriCartColors.good : AfriCartColors.neutral,
        ),
        title: Text(v.isOpen ? 'Open for orders' : 'Closed', style: const TextStyle(fontWeight: FontWeight.w700)),
        subtitle: Text(
          !v.approved
              ? 'You can open after approval.'
              : v.isOpen && !v.acceptingOrders
              ? 'Open, but outside your opening hours: no orders until then.'
              : v.isOpen
              ? 'Customers within 50 km can order now.'
              : 'Customers can see your shop but cannot order.',
        ),
      ),
    );
  }
}

class _Numbers extends ConsumerWidget {
  const _Numbers();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final wallet = ref.watch(walletProvider).value;
    final pending = ref.watch(vendorOrdersProvider('PENDING')).value?.length;
    final rating = ref.watch(vendorProvider).value?.rating;
    Widget tile(String label, String value, IconData icon) => Expanded(
      child: Card(
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(icon, size: 20, color: AfriCartColors.brand),
              const SizedBox(height: 6),
              Text(value, style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
              Text(label, style: Theme.of(context).textTheme.bodySmall),
            ],
          ),
        ),
      ),
    );
    return Row(
      children: [
        tile('New orders', pending == null ? '–' : '$pending', Icons.receipt_long_rounded),
        Gap.s,
        tile('Earned today', wallet == null ? '–' : formatKes(wallet.todayCents), Icons.payments_outlined),
        Gap.s,
        tile('Rating', rating == null || rating.count == 0 ? 'New' : rating.average.toStringAsFixed(1), Icons.star_outline_rounded),
      ],
    );
  }
}

class _NewOrders extends ConsumerWidget {
  const _NewOrders();

  @override
  Widget build(BuildContext context, WidgetRef ref) => AsyncView(
    value: ref.watch(vendorOrdersProvider('PENDING')),
    onRetry: () => ref.invalidate(vendorOrdersProvider('PENDING')),
    isEmpty: (l) => l.isEmpty,
    empty: const Padding(
      padding: EdgeInsets.symmetric(vertical: 8),
      child: Text('No new orders right now. New orders appear here, with an alert.'),
    ),
    data: (list) => Column(children: [for (final o in list) OrderTile(order: o)]),
  );
}
