import '../../africart_core.dart';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

/// Step 1: email -> a code is sent (the answer is the same whether or not the
/// account exists). Step 2: code + new password.
class ForgotPasswordScreen extends ConsumerStatefulWidget {
  const ForgotPasswordScreen({super.key, required this.onDone});
  final VoidCallback onDone;

  @override
  ConsumerState<ForgotPasswordScreen> createState() => _ForgotPasswordScreenState();
}

class _ForgotPasswordScreenState extends ConsumerState<ForgotPasswordScreen> {
  final _form = GlobalKey<FormState>();
  final _email = TextEditingController();
  final _code = TextEditingController();
  final _password = TextEditingController();
  bool _codeSent = false;
  bool _busy = false;
  Object? _error;

  @override
  void dispose() {
    for (final c in [_email, _code, _password]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _run(Future<void> Function() action) async {
    if (!_form.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action();
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _sendCode() => _run(() async {
    final msg = await ref.read(accountRepositoryProvider).forgotPassword(_email.text);
    if (!mounted) return;
    setState(() => _codeSent = true);
    showMessage(context, msg ?? 'Check your email for a code.');
  });

  Future<void> _reset() => _run(() async {
    final msg = await ref.read(accountRepositoryProvider).resetPassword(_email.text, _code.text, _password.text);
    if (!mounted) return;
    showMessage(context, msg ?? 'Password updated. Please sign in.');
    widget.onDone();
  });

  @override
  Widget build(BuildContext context) {
    final fieldErrors = fieldErrorsOf(_error);
    return Scaffold(
      appBar: AppBar(title: const Text('Reset your password')),
      body: Form(
        key: _form,
        child: FormPage(
          children: [
            Text(_codeSent ? 'Enter the code from your email and choose a new password.' : 'Enter your email and we will send you a code.'),
            Gap.l,
            FormErrorBanner(_error),
            TextFormField(
              controller: _email,
              enabled: !_codeSent,
              keyboardType: TextInputType.emailAddress,
              decoration: InputDecoration(
                labelText: 'Email',
                errorText: fieldErrors['email'],
                prefixIcon: const Icon(Icons.mail_outline_rounded),
              ),
              validator: Validators.email,
            ),
            if (_codeSent) ...[
              Gap.m,
              TextFormField(
                controller: _code,
                keyboardType: TextInputType.number,
                inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(6)],
                decoration: InputDecoration(labelText: '6-digit code', errorText: fieldErrors['code']),
                validator: Validators.sixDigitCode,
              ),
              Gap.m,
              PasswordField(
                controller: _password,
                label: 'New password',
                autofillHints: const [AutofillHints.newPassword],
                serverError: fieldErrors['newPassword'],
                validator: Validators.newPassword,
              ),
            ],
            Gap.l,
            PrimaryButton(label: _codeSent ? 'Set new password' : 'Send code', busy: _busy, onPressed: _codeSent ? _reset : _sendCode),
            if (_codeSent) TextButton(onPressed: () => setState(() => _codeSent = false), child: const Text('Use a different email')),
          ],
        ),
      ),
    );
  }
}
