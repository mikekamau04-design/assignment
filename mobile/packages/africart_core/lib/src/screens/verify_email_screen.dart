import '../../africart_core.dart';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

/// Enter the 6-digit code sent by email.
class VerifyEmailScreen extends ConsumerStatefulWidget {
  const VerifyEmailScreen({super.key, required this.onDone, this.why = 'Verifying your email is needed before you place an order.'});
  final VoidCallback onDone;
  final String why;

  @override
  ConsumerState<VerifyEmailScreen> createState() => _VerifyEmailScreenState();
}

class _VerifyEmailScreenState extends ConsumerState<VerifyEmailScreen> {
  final _code = TextEditingController();
  bool _busy = false;
  bool _sending = false;
  Object? _error;

  @override
  void dispose() {
    _code.dispose();
    super.dispose();
  }

  void _continue() => widget.onDone();

  Future<void> _verify() async {
    final problem = Validators.sixDigitCode(_code.text);
    if (problem != null) return setState(() => _error = ApiException(status: 422, errorCode: 'CODE', message: problem));
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(accountRepositoryProvider).verifyEmail(_code.text);
      await ref.read(authProvider.notifier).reloadUser();
      if (!mounted) return;
      showMessage(context, 'Email verified. Thank you!');
      _continue();
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _resend() async {
    setState(() => _sending = true);
    try {
      await ref.read(accountRepositoryProvider).sendEmailCode();
      if (mounted) showMessage(context, 'A new code is on its way.');
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = ref.watch(currentUserProvider);
    if (user?.emailVerified ?? false) {
      return Scaffold(
        appBar: AppBar(title: const Text('Email verified')),
        body: FormPage(
          children: [
            const Icon(Icons.verified_rounded, size: 64, color: AfriCartColors.good),
            Gap.m,
            Text('${user!.email} is verified.', textAlign: TextAlign.center),
            Gap.l,
            FilledButton(onPressed: _continue, child: const Text('Continue')),
          ],
        ),
      );
    }
    return Scaffold(
      appBar: AppBar(title: const Text('Verify your email')),
      body: FormPage(
        children: [
          const Icon(Icons.mark_email_unread_outlined, size: 64, color: AfriCartColors.brand),
          Gap.m,
          Text('We sent a 6-digit code to ${user?.email ?? 'your email'}.', textAlign: TextAlign.center),
          Gap.s,
          Text(widget.why, textAlign: TextAlign.center),
          Gap.l,
          FormErrorBanner(_error),
          TextField(
            controller: _code,
            autofocus: true,
            keyboardType: TextInputType.number,
            autofillHints: const [AutofillHints.oneTimeCode],
            inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(6)],
            textAlign: TextAlign.center,
            style: const TextStyle(fontSize: 28, letterSpacing: 10, fontWeight: FontWeight.w700),
            // A label, not just a hint, so screen readers announce what the box is for.
            decoration: const InputDecoration(labelText: '6-digit code', hintText: '••••••'),
            onSubmitted: (_) => _verify(),
          ),
          Gap.m,
          PrimaryButton(label: 'Verify', busy: _busy, onPressed: _verify),
          Gap.s,
          TextButton(onPressed: _sending ? null : _resend, child: Text(_sending ? 'Sending…' : 'Send a new code')),
          TextButton(onPressed: _continue, child: const Text('Do this later')),
        ],
      ),
    );
  }
}
