import 'dart:async';

import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/orders.dart';

/// M-Pesa STK Push: the customer confirms on their phone with their PIN. The app
/// never decides a payment succeeded; it waits for the server, which verifies it
/// with Safaricom (business rule 20).
class PaymentScreen extends ConsumerStatefulWidget {
  const PaymentScreen({super.key, required this.orderId});
  final String orderId;

  @override
  ConsumerState<PaymentScreen> createState() => _PaymentScreenState();
}

class _PaymentScreenState extends ConsumerState<PaymentScreen> {
  final _phone = TextEditingController();
  String _key = OrdersRepository.newIdempotencyKey();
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
    final phone = normalizeKenyanPhone(_phone.text);
    if (phone == null) {
      return setState(
        () => _error = const ApiException(status: 422, errorCode: 'PHONE', message: 'Enter the M-Pesa number, e.g. 0712 345 678'),
      );
    }
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      final p = await ref.read(ordersRepositoryProvider).payWithMpesa(orderId: widget.orderId, phone: phone, idempotencyKey: _key);
      setState(() => _payment = p);
      _startPolling(p.paymentId);
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  /// Checks every 3 s for up to about 2 minutes. The live order update usually arrives first.
  void _startPolling(String paymentId) {
    _poll?.cancel();
    _polls = 0;
    _poll = Timer.periodic(const Duration(seconds: 3), (t) async {
      _polls++;
      try {
        final p = await ref.read(ordersRepositoryProvider).payment(paymentId);
        if (!mounted) return;
        setState(() => _payment = p);
        if (p.isFinal || _polls > 40) t.cancel();
        if (p.succeeded) _done();
        if (p.isFinal && !p.succeeded) _key = OrdersRepository.newIdempotencyKey(); // a new attempt is a new request
      } on ApiException {
        // keep waiting; the server is the authority
      }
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
    // A live "payment confirmed" from the server ends the wait at once.
    ref.listen(orderProvider(widget.orderId), (_, next) {
      final o = next.value;
      if (o != null && o.paymentStatus == 'SUCCESSFUL' && mounted) _done();
    });
    final waiting = _payment != null && !_payment!.isFinal;
    return Scaffold(
      appBar: AppBar(title: const Text('Pay with M-Pesa')),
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
            ],
            Gap.l,
            TextButton(onPressed: () => context.pushReplacement('/order/${o.id}'), child: const Text('View order')),
          ],
        ),
      ),
    );
  }
}
