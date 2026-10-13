import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../africart_core.dart';

/// Earnings, the wallet, withdrawals to M-Pesa, and every transaction (vendor and rider apps).
/// Earnings are credited when an order is delivered.
class EarningsScreen extends ConsumerWidget {
  const EarningsScreen({super.key, this.emptyMessage = 'Earnings appear when your orders are delivered.'});

  /// Shown while there are no transactions yet.
  final String emptyMessage;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final wallet = ref.watch(walletProvider);
    return DefaultTabController(
      length: 2,
      child: Scaffold(
        appBar: AppBar(title: const Text('Earnings')),
        body: RefreshIndicator(
          onRefresh: () async {
            ref.invalidate(walletProvider);
            ref.invalidate(withdrawalsProvider);
          },
          child: AsyncView(
            value: wallet,
            onRetry: () => ref.invalidate(walletProvider),
            data: (w) => NestedScrollView(
              headerSliverBuilder: (_, _) => [
                SliverToBoxAdapter(child: _WalletCard(wallet: w)),
                const SliverToBoxAdapter(
                  child: TabBar(
                    tabs: [
                      Tab(text: 'Transactions'),
                      Tab(text: 'Withdrawals'),
                    ],
                  ),
                ),
              ],
              body: TabBarView(
                children: [
                  _Entries(entries: w.entries, emptyMessage: emptyMessage),
                  const _Withdrawals(),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _WalletCard extends StatelessWidget {
  const _WalletCard({required this.wallet});
  final Wallet wallet;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.all(16),
      child: Column(
        children: [
          Card(
            color: AfriCartColors.brand,
            child: Padding(
              padding: const EdgeInsets.all(20),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('Available to withdraw', style: t.bodyMedium?.copyWith(color: Colors.white70)),
                  Text(
                    formatKes(wallet.availableCents),
                    style: t.headlineMedium?.copyWith(color: Colors.white, fontWeight: FontWeight.w800),
                  ),
                  if (wallet.pendingWithdrawalsCents > 0)
                    Text(
                      '${formatKes(wallet.pendingWithdrawalsCents)} on its way to M-Pesa',
                      style: t.bodySmall?.copyWith(color: Colors.white70),
                    ),
                  Gap.m,
                  FilledButton.tonalIcon(
                    onPressed: wallet.availableCents < wallet.minimumWithdrawalCents
                        ? null
                        : () => showDialog<void>(
                            context: context,
                            builder: (_) => _WithdrawDialog(wallet: wallet),
                          ),
                    icon: const Icon(Icons.send_to_mobile_rounded),
                    label: const Text('Withdraw to M-Pesa'),
                  ),
                  if (wallet.availableCents < wallet.minimumWithdrawalCents)
                    Padding(
                      padding: const EdgeInsets.only(top: 6),
                      child: Text(
                        'You can withdraw from ${formatKes(wallet.minimumWithdrawalCents)}.',
                        style: t.bodySmall?.copyWith(color: Colors.white70),
                      ),
                    ),
                ],
              ),
            ),
          ),
          Gap.s,
          Row(
            children: [
              _Figure('Today', wallet.todayCents),
              _Figure('Last 7 days', wallet.last7DaysCents),
              _Figure('All time', wallet.allTimeCents),
            ],
          ),
        ],
      ),
    );
  }
}

class _Figure extends StatelessWidget {
  const _Figure(this.label, this.cents);
  final String label;
  final int cents;

  @override
  Widget build(BuildContext context) => Expanded(
    child: Card(
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(label, style: Theme.of(context).textTheme.bodySmall),
            Text(formatKes(cents), style: const TextStyle(fontWeight: FontWeight.w700)),
          ],
        ),
      ),
    ),
  );
}

const _entryText = {
  'VENDOR_EARNING': 'Order earnings',
  'RIDER_EARNING': 'Delivery earnings',
  'WITHDRAWAL': 'Withdrawal to M-Pesa',
  'WITHDRAWAL_REVERSAL': 'Withdrawal returned',
};

class _Entries extends StatelessWidget {
  const _Entries({required this.entries, required this.emptyMessage});
  final List<WalletEntry> entries;
  final String emptyMessage;

  @override
  Widget build(BuildContext context) => entries.isEmpty
      ? EmptyView(icon: Icons.receipt_outlined, title: 'No transactions yet', message: emptyMessage)
      : ListView.separated(
          padding: const EdgeInsets.symmetric(vertical: 8),
          itemCount: entries.length,
          separatorBuilder: (_, _) => const Divider(height: 1),
          itemBuilder: (_, i) {
            final e = entries[i];
            return ListTile(
              leading: Icon(
                e.isCredit ? Icons.south_west_rounded : Icons.north_east_rounded,
                color: e.isCredit ? AfriCartColors.good : AfriCartColors.neutral,
              ),
              title: Text(_entryText[e.type] ?? humanize(e.type)),
              subtitle: Text([if (e.orderNumber != null) e.orderNumber!, formatDateTime(e.createdAt)].join(' · ')),
              trailing: Text(
                '${e.isCredit ? '+' : '−'}${formatKes(e.amountCents)}',
                style: TextStyle(fontWeight: FontWeight.w700, color: e.isCredit ? AfriCartColors.good : null),
              ),
            );
          },
        );
}

class _Withdrawals extends ConsumerWidget {
  const _Withdrawals();

  @override
  Widget build(BuildContext context, WidgetRef ref) => AsyncView(
    value: ref.watch(withdrawalsProvider),
    onRetry: () => ref.invalidate(withdrawalsProvider),
    isEmpty: (l) => l.isEmpty,
    empty: const EmptyView(icon: Icons.send_to_mobile_outlined, title: 'No withdrawals yet'),
    data: (list) => ListView.separated(
      padding: const EdgeInsets.symmetric(vertical: 8),
      itemCount: list.length,
      separatorBuilder: (_, _) => const Divider(height: 1),
      itemBuilder: (_, i) {
        final w = list[i];
        return ListTile(
          title: Text(formatKes(w.amountCents), style: const TextStyle(fontWeight: FontWeight.w700)),
          subtitle: Text(
            [
              formatDateTime(w.requestedAt),
              if (w.phone != null) 'to ${w.phone}',
              if (w.reference != null) 'M-Pesa ${w.reference}',
              if (w.failureReason != null) w.failureReason!,
            ].join(' · '),
          ),
          trailing: StatusChip(w.status, label: w.status == 'REQUESTED' ? 'Waiting for approval' : null),
        );
      },
    ),
  );
}

class _WithdrawDialog extends ConsumerStatefulWidget {
  const _WithdrawDialog({required this.wallet});
  final Wallet wallet;

  @override
  ConsumerState<_WithdrawDialog> createState() => _WithdrawDialogState();
}

class _WithdrawDialogState extends ConsumerState<_WithdrawDialog> {
  final _amount = TextEditingController();
  bool _busy = false;
  Object? _error;

  @override
  void dispose() {
    _amount.dispose();
    super.dispose();
  }

  String? _problem() {
    final kes = int.tryParse(_amount.text.trim());
    if (kes == null) return 'Enter an amount in shillings';
    if (kes * 100 < widget.wallet.minimumWithdrawalCents) return 'The minimum is ${formatKes(widget.wallet.minimumWithdrawalCents)}';
    if (kes * 100 > widget.wallet.availableCents) return 'You have ${formatKes(widget.wallet.availableCents)} available';
    return null;
  }

  Future<void> _send() async {
    final problem = _problem();
    if (problem != null) return setState(() => _error = ApiException(status: 422, errorCode: 'AMOUNT', message: problem));
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final msg = await withdrawFrom(ref, int.parse(_amount.text.trim()) * 100);
      if (!mounted) return;
      Navigator.pop(context);
      showMessage(context, msg ?? 'Withdrawal requested.');
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final phone = ref.watch(currentUserProvider)?.phone;
    return AlertDialog(
      title: const Text('Withdraw to M-Pesa'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('Sent to your registered number ${phone ?? ''}. Larger amounts are checked by AfriCart first.'),
          Gap.m,
          FormErrorBanner(_error),
          TextField(
            controller: _amount,
            autofocus: true,
            keyboardType: TextInputType.number,
            inputFormatters: [FilteringTextInputFormatter.digitsOnly],
            decoration: InputDecoration(
              labelText: 'Amount',
              prefixText: 'KES ',
              helperText: 'Available: ${formatKes(widget.wallet.availableCents)}',
            ),
          ),
          TextButton(
            onPressed: () => setState(() => _amount.text = '${widget.wallet.availableCents ~/ 100}'),
            child: const Text('Withdraw everything'),
          ),
        ],
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(
          style: FilledButton.styleFrom(minimumSize: const Size(0, 44)),
          onPressed: _busy ? null : _send,
          child: Text(_busy ? 'Sending…' : 'Withdraw'),
        ),
      ],
    );
  }
}
