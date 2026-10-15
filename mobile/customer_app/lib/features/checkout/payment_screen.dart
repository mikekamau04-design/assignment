import 'dart:async';

import 'package:africart_core/africart_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../data/orders.dart';

/// Opens the card company's page: a secure in-app browser on phones (it shows the real
/// address), a new tab on the web. Tests replace it (there is no browser there).
final cardPageOpenerProvider = Provider<Future<bool> Function(String url)>(
  (ref) =>
      (url) => launchUrl(Uri.parse(url), mode: kIsWeb ? LaunchMode.platformDefault : LaunchMode.inAppBrowserView),
);

/// Paying an order: M-Pesa (a PIN prompt on the phone) or a Visa/Mastercard card (on the
/// card company's secure page; AfriCart never sees the card number). The app never decides
/// a payment succeeded: it waits for the server, which verifies it with the provider
/// (business rule 20).
class PaymentScreen extends ConsumerStatefulWidget {
  const PaymentScreen({super.key, required this.orderId});
  final String orderId;

  @override
  ConsumerState<PaymentScreen> createState() => _PaymentScreenState();
}

class _PaymentScreenState extends ConsumerState<PaymentScreen> {
  final _phone = TextEditingController();
  String _key = OrdersRepository.newIdempotencyKey();
  PaymentMethod _method = PaymentMethod.mpesa;
  Payment? _payment;
  Object? _error;
  bool _sending = false;
  Timer? _poll;
  int _polls = 0;

  @override
  void initState() {
    super.initState();
    _phone.text = ref.read(currentUserProvider)?.phone.replaceFirst('+254', '0') ?? '';
  }

  @override
  void dispose() {
    _poll?.cancel();
    _phone.dispose();
    super.dispose();
  }

  Future<void> _pay() async {
    final repo = ref.read(ordersRepositoryProvider);
    String? phone;
    if (_method == PaymentMethod.mpesa) {
      phone = normalizeKenyanPhone(_phone.text);
      if (phone == null) {
        return setState(
          () => _error = const ApiException(status: 422, errorCode: 'PHONE', message: 'Enter the M-Pesa number, e.g. 0712 345 678'),
        );
      }
    }
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      final p = _method == PaymentMethod.card
          ? await repo.payWithCard(orderId: widget.orderId, idempotencyKey: _key)
          : await repo.payWithMpesa(orderId: widget.orderId, phone: phone, idempotencyKey: _key);
      setState(() => _payment = p);
      _startPolling(p);
      if (p.checkoutUrl != null) await _openCardPage(p.checkoutUrl!);
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _openCardPage(String url) async {
    final opened = await ref.read(cardPageOpenerProvider)(url);
    if (!opened && mounted) {
      setState(
        () => _error = const ApiException(status: 0, errorCode: 'BROWSER', message: 'Could not open the card payment page. Try again.'),
      );
    }
  }

  /// Checks every 3 s: about 2 minutes for an M-Pesa PIN, about 10 for a card (3-D Secure
  /// can take a while). The live order update usually arrives first.
  void _startPolling(Payment started) {
    _poll?.cancel();
    _polls = 0;
    final maxPolls = started.method == PaymentMethod.card ? 200 : 40;
    _poll = Timer.periodic(const Duration(seconds: 3), (t) async {
      _polls++;
      try {
        final p = await ref.read(ordersRepositoryProvider).payment(started.paymentId);
        if (!mounted) return;
        setState(() => _payment = p);
        if (p.isFinal || _polls > maxPolls) t.cancel();
        if (p.succeeded) _done();
        if (p.isFinal && !p.succeeded) _key = OrdersRepository.newIdempotencyKey(); // a new attempt is a new request
      } on ApiException {
        // keep waiting; the server is the authority
      }
    });
  }

  /// Leaves an open card page for M-Pesa (the server closes the card payment when M-Pesa starts).
  void _switchToMpesa() {
    _poll?.cancel();
    setState(() {
      _payment = null;
      _method = PaymentMethod.mpesa;
      _key = OrdersRepository.newIdempotencyKey();
    });
  }

  bool _finished = false;

  /// Paid: show the order with fresh data (the cached copy still says "waiting for payment").
  /// Runs once, whether the poll or the live update notices first.
  void _done() {
    if (_finished || !mounted) return;
    _finished = true;
    _poll?.cancel();
    ref.invalidate(ordersProvider);
    ref.invalidate(orderProvider(widget.orderId));
    context.pushReplacement('/order/${widget.orderId}');
  }

  @override
  Widget build(BuildContext context) {
    final order = ref.watch(orderProvider(widget.orderId));
    final methods = ref.watch(paymentMethodsProvider).value ?? const PaymentMethods();
    // A live "payment confirmed" from the server ends the wait at once.
    ref.listen(orderProvider(widget.orderId), (_, next) {
      final o = next.value;
      if (o != null && o.paymentStatus == 'SUCCESSFUL' && mounted) _done();
    });
    final waiting = _payment != null && !_payment!.isFinal;
    final byCard = _method == PaymentMethod.card && methods.card;
    return Scaffold(
      appBar: AppBar(title: const Text('Pay for your order')),
      body: AsyncView(
        value: order,
        onRetry: () => ref.invalidate(orderProvider(widget.orderId)),
        data: (o) => FormPage(
          children: [
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  children: [
                    Text('Order ${o.orderNumber}', style: Theme.of(context).textTheme.titleMedium),
                    Gap.s,
                    Text(formatKes(o.totalCents), style: Theme.of(context).textTheme.headlineMedium?.copyWith(fontWeight: FontWeight.w800)),
                    if (o.paymentDueAt != null) Text('Pay by ${formatTime(o.paymentDueAt!)} to keep your order'),
                  ],
                ),
              ),
            ),
            Gap.l,
            if (!o.awaitingPayment)
              StatusChip(o.status, label: o.paymentStatus == 'SUCCESSFUL' ? 'Paid' : humanize(o.status))
            else if (waiting && _payment!.method == PaymentMethod.card)
              ..._cardWaiting(context)
            else if (waiting) ...[
              const Center(child: CircularProgressIndicator()),
              Gap.m,
              Text('Check your phone', textAlign: TextAlign.center, style: Theme.of(context).textTheme.titleLarge),
              Gap.s,
              Text(
                'Enter your M-Pesa PIN on ${_payment!.phone ?? 'your phone'} to pay ${formatKes(_payment!.amountCents)}.',
                textAlign: TextAlign.center,
              ),
              Gap.s,
              const Text('Waiting for M-Pesa to confirm…', textAlign: TextAlign.center),
            ] else ...[
              if (_payment != null && !_payment!.succeeded)
                FormErrorBanner(
                  ApiException(
                    status: 402,
                    errorCode: 'PAYMENT_FAILED',
                    message: _payment!.failureReason ?? 'The payment did not go through. You can try again.',
                  ),
                ),
              FormErrorBanner(_error),
              Text('How would you like to pay?', style: Theme.of(context).textTheme.titleMedium),
              Gap.s,
              _MethodTile(
                selected: !byCard,
                icon: Icons.phone_iphone_rounded,
                title: 'M-Pesa',
                subtitle: 'A PIN prompt on your phone',
                onTap: () => setState(() => _method = PaymentMethod.mpesa),
              ),
              if (methods.card) ...[
                Gap.s,
                _MethodTile(
                  selected: byCard,
                  icon: Icons.credit_card_rounded,
                  title: 'Card',
                  subtitle: 'Visa or Mastercard, on a secure card page',
                  brands: methods.cardBrands,
                  onTap: () => setState(() => _method = PaymentMethod.card),
                ),
              ],
              Gap.l,
              if (!byCard) ...[
                TextField(
                  controller: _phone,
                  keyboardType: TextInputType.phone,
                  decoration: const InputDecoration(labelText: 'M-Pesa number', prefixIcon: Icon(Icons.phone_iphone_rounded)),
                ),
                Gap.m,
                PrimaryButton(label: 'Pay ${formatKes(o.totalCents)}', icon: Icons.lock_rounded, busy: _sending, onPressed: _pay),
                Gap.s,
                const Text(
                  'You will get an M-Pesa prompt on this phone number.',
                  textAlign: TextAlign.center,
                  style: TextStyle(fontSize: 12),
                ),
              ] else ...[
                PrimaryButton(label: 'Pay ${formatKes(o.totalCents)} by card', icon: Icons.lock_rounded, busy: _sending, onPressed: _pay),
                Gap.s,
                const Text(
                  'You finish on the card company’s secure page (Flutterwave). AfriCart never sees your card number. '
                  'The total is the same as with M-Pesa.',
                  textAlign: TextAlign.center,
                  style: TextStyle(fontSize: 12),
                ),
              ],
            ],
            Gap.l,
            TextButton(onPressed: () => context.pushReplacement('/order/${o.id}'), child: const Text('View order')),
          ],
        ),
      ),
    );
  }

  List<Widget> _cardWaiting(BuildContext context) => [
    const Center(child: CircularProgressIndicator()),
    Gap.m,
    Text('Finish paying on the card page', textAlign: TextAlign.center, style: Theme.of(context).textTheme.titleLarge),
    Gap.s,
    Text(
      'Enter your card details and confirm with your bank to pay ${formatKes(_payment!.amountCents)}. '
      'This page updates by itself when the payment is confirmed.',
      textAlign: TextAlign.center,
    ),
    Gap.m,
    if (_payment!.checkoutUrl != null)
      OutlinedButton.icon(
        onPressed: () => _openCardPage(_payment!.checkoutUrl!),
        icon: const Icon(Icons.open_in_new_rounded),
        label: const Text('Open the card page again'),
      ),
    TextButton(onPressed: _switchToMpesa, child: const Text('Pay with M-Pesa instead')),
  ];
}

/// One way of paying, chosen by tapping (shown as a radio choice to screen readers).
class _MethodTile extends StatelessWidget {
  const _MethodTile({
    required this.selected,
    required this.icon,
    required this.title,
    required this.subtitle,
    required this.onTap,
    this.brands = const [],
  });
  final bool selected;
  final IconData icon;
  final String title;
  final String subtitle;
  final List<String> brands;
  final VoidCallback onTap;

  static const _brandNames = {'VISA': 'Visa', 'MASTERCARD': 'Mastercard'};

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Semantics(
      inMutuallyExclusiveGroup: true,
      checked: selected,
      button: true,
      label: '$title. $subtitle',
      excludeSemantics: true,
      child: Card(
        margin: EdgeInsets.zero,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(14),
          side: BorderSide(color: selected ? scheme.primary : scheme.outlineVariant, width: selected ? 2 : 1),
        ),
        child: InkWell(
          borderRadius: BorderRadius.circular(14),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.all(14),
            child: Row(
              children: [
                Icon(icon, size: 28, color: selected ? scheme.primary : null),
                Gap.m,
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(title, style: const TextStyle(fontWeight: FontWeight.w700)),
                      Text(subtitle, style: Theme.of(context).textTheme.bodySmall),
                      if (brands.isNotEmpty) ...[
                        const SizedBox(height: 6),
                        Wrap(
                          spacing: 6,
                          children: [
                            for (final b in brands)
                              Container(
                                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                                decoration: BoxDecoration(
                                  borderRadius: BorderRadius.circular(6),
                                  border: Border.all(color: scheme.outlineVariant),
                                ),
                                child: Text(_brandNames[b] ?? b, style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w700)),
                              ),
                          ],
                        ),
                      ],
                    ],
                  ),
                ),
                Icon(
                  selected ? Icons.radio_button_checked_rounded : Icons.radio_button_off_rounded,
                  color: selected ? scheme.primary : null,
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
