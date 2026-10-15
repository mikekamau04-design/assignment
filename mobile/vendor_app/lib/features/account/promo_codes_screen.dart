import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/vendor.dart';

/// One of this shop's promo codes.
class ShopPromo {
  const ShopPromo({
    required this.id,
    required this.code,
    required this.summary,
    required this.isActive,
    this.uses = 0,
    this.discountGivenCents = 0,
    this.endsAt,
    this.maxUses,
  });
  factory ShopPromo.fromJson(Json j) => ShopPromo(
    id: '${j['id']}',
    code: '${j['code']}',
    summary: '${j['summary']}',
    isActive: asBool(j['isActive']),
    uses: asInt(j['uses']),
    discountGivenCents: asInt(j['discountGivenCents']),
    endsAt: asDate(j['endsAt']),
    maxUses: asIntOrNull(j['maxUses']),
  );
  final String id;
  final String code;
  final String summary;
  final bool isActive;
  final int uses;
  final int discountGivenCents;
  final DateTime? endsAt;
  final int? maxUses;
}

final shopPromosProvider = FutureProvider.autoDispose<List<ShopPromo>>((ref) async {
  ref.watch(currentBranchProvider);
  final res = await ref.watch(apiClientProvider).get('/vendors/me/promo-codes', query: {'limit': 50});
  return res.list.map(ShopPromo.fromJson).toList();
});

/// The shop's own promo codes. Their discounts come off this shop's earnings (AfriCart's
/// commission is then on the lower price); AfriCart's own codes never cost the shop anything.
class PromoCodesScreen extends ConsumerWidget {
  const PromoCodesScreen({super.key});

  Future<void> _toggle(BuildContext context, WidgetRef ref, ShopPromo p) async {
    try {
      await ref.read(apiClientProvider).patch('/vendors/me/promo-codes/${p.id}', {'isActive': !p.isActive});
      ref.invalidate(shopPromosProvider);
    } catch (e) {
      if (context.mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final promos = ref.watch(shopPromosProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Promo codes')),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const _NewPromoScreen())),
        icon: const Icon(Icons.add_rounded),
        label: const Text('New code'),
      ),
      body: AsyncView(
        value: promos,
        onRetry: () => ref.invalidate(shopPromosProvider),
        isEmpty: (l) => l.isEmpty,
        empty: const EmptyView(
          icon: Icons.local_offer_outlined,
          title: 'No promo codes yet',
          message: 'Make a code for your customers, e.g. 10% off this week. Its discount comes off your earnings.',
        ),
        data: (list) => ListView.separated(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 96),
          itemCount: list.length + 1,
          separatorBuilder: (_, _) => const SizedBox(height: 8),
          itemBuilder: (_, i) {
            if (i == 0) {
              return const Text(
                'Discounts from your codes come off this shop’s earnings, and AfriCart’s commission is on the lower price.',
                style: TextStyle(fontSize: 13),
              );
            }
            final p = list[i - 1];
            return Card(
              child: SwitchListTile(
                value: p.isActive,
                onChanged: (_) => _toggle(context, ref, p),
                title: Text(p.code, style: const TextStyle(fontWeight: FontWeight.w800, letterSpacing: 1)),
                subtitle: Text(
                  [
                    p.summary,
                    '${p.uses} used${p.maxUses == null ? '' : ' of ${p.maxUses}'} · ${formatKes(p.discountGivenCents)} given',
                    if (p.endsAt != null) 'Ends ${formatDate(p.endsAt!)}',
                  ].join('\n'),
                ),
                isThreeLine: true,
              ),
            );
          },
        ),
      ),
    );
  }
}

class _NewPromoScreen extends ConsumerStatefulWidget {
  const _NewPromoScreen();

  @override
  ConsumerState<_NewPromoScreen> createState() => _NewPromoScreenState();
}

class _NewPromoScreenState extends ConsumerState<_NewPromoScreen> {
  final _form = GlobalKey<FormState>();
  final _code = TextEditingController();
  final _value = TextEditingController();
  final _cap = TextEditingController();
  final _min = TextEditingController();
  final _maxUses = TextEditingController();
  bool _percent = true;
  DateTime? _endsAt;
  bool _busy = false;
  Object? _error;

  @override
  void dispose() {
    for (final c in [_code, _value, _cap, _min, _maxUses]) {
      c.dispose();
    }
    super.dispose();
  }

  int? _shillings(TextEditingController c) => c.text.trim().isEmpty ? null : int.parse(c.text.trim());

  Future<void> _save() async {
    if (!_form.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(apiClientProvider).post('/vendors/me/promo-codes', {
        'code': _code.text.trim(),
        if (_percent) 'percent': int.parse(_value.text.trim()) else 'amountCents': int.parse(_value.text.trim()) * 100,
        if (_percent && _shillings(_cap) != null) 'maxDiscountCents': _shillings(_cap)! * 100,
        if (_shillings(_min) != null) 'minOrderCents': _shillings(_min)! * 100,
        if (_shillings(_maxUses) != null) 'maxUses': _shillings(_maxUses),
        if (_endsAt != null) 'endsAt': _endsAt!.toUtc().toIso8601String(),
      });
      ref.invalidate(shopPromosProvider);
      if (!mounted) return;
      showMessage(context, 'Promo code created.');
      Navigator.of(context).pop();
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final fe = fieldErrorsOf(_error);
    final digits = [FilteringTextInputFormatter.digitsOnly];
    return Scaffold(
      appBar: AppBar(title: const Text('New promo code')),
      body: Form(
        key: _form,
        child: FormPage(
          children: [
            FormErrorBanner(_error),
            TextFormField(
              controller: _code,
              textCapitalization: TextCapitalization.characters,
              decoration: InputDecoration(labelText: 'Code', hintText: 'e.g. MAMA10', errorText: fe['code']),
              validator: (v) =>
                  RegExp(r'^[A-Za-z0-9][A-Za-z0-9-]{2,19}$').hasMatch((v ?? '').trim()) ? null : '3 to 20 letters, numbers or dashes',
            ),
            Gap.m,
            SegmentedButton<bool>(
              segments: const [
                ButtonSegment(value: true, label: Text('% off')),
                ButtonSegment(value: false, label: Text('KES off')),
              ],
              selected: {_percent},
              onSelectionChanged: (s) => setState(() => _percent = s.first),
            ),
            Gap.m,
            TextFormField(
              controller: _value,
              keyboardType: TextInputType.number,
              inputFormatters: digits,
              decoration: InputDecoration(
                labelText: _percent ? 'Percent off' : 'Amount off',
                prefixText: _percent ? null : 'KES ',
                suffixText: _percent ? '%' : null,
                errorText: fe[_percent ? 'percent' : 'amountCents'],
              ),
              validator: (v) {
                final n = int.tryParse((v ?? '').trim()) ?? 0;
                if (_percent) return n < 1 || n > 90 ? 'Between 1% and 90%' : null;
                return n < 1 ? 'At least KES 1' : null;
              },
            ),
            if (_percent) ...[
              Gap.m,
              TextFormField(
                controller: _cap,
                keyboardType: TextInputType.number,
                inputFormatters: digits,
                decoration: const InputDecoration(labelText: 'Most it can take off (optional)', prefixText: 'KES '),
              ),
            ],
            Gap.m,
            TextFormField(
              controller: _min,
              keyboardType: TextInputType.number,
              inputFormatters: digits,
              decoration: const InputDecoration(labelText: 'Customer spends at least (optional)', prefixText: 'KES '),
            ),
            Gap.m,
            TextFormField(
              controller: _maxUses,
              keyboardType: TextInputType.number,
              inputFormatters: digits,
              decoration: const InputDecoration(
                labelText: 'How many times in total (optional)',
                helperText: 'Each customer can use it once.',
              ),
            ),
            Gap.m,
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.event_rounded),
              title: Text(_endsAt == null ? 'No end date' : 'Ends ${formatDate(_endsAt!)}'),
              trailing: TextButton(
                onPressed: () async {
                  final now = DateTime.now();
                  final d = await showDatePicker(
                    context: context,
                    firstDate: now,
                    lastDate: now.add(const Duration(days: 365)),
                    initialDate: _endsAt ?? now.add(const Duration(days: 7)),
                  );
                  if (d != null) setState(() => _endsAt = DateTime(d.year, d.month, d.day, 23, 59));
                },
                child: Text(_endsAt == null ? 'Set end date' : 'Change'),
              ),
            ),
            Gap.l,
            PrimaryButton(label: 'Create code', busy: _busy, onPressed: _save),
            Gap.s,
            const Text(
              'The discount comes off this shop’s earnings. AfriCart’s commission is then worked out on the lower price.',
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 12),
            ),
          ],
        ),
      ),
    );
  }
}
