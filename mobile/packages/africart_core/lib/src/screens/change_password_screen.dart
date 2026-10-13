import '../../africart_core.dart';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

class ChangePasswordScreen extends ConsumerStatefulWidget {
  const ChangePasswordScreen({super.key});

  @override
  ConsumerState<ChangePasswordScreen> createState() => _ChangePasswordScreenState();
}

class _ChangePasswordScreenState extends ConsumerState<ChangePasswordScreen> {
  final _form = GlobalKey<FormState>();
  final _current = TextEditingController();
  final _next = TextEditingController();
  bool _busy = false;
  Object? _error;

  @override
  void dispose() {
    _current.dispose();
    _next.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (!_form.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(accountRepositoryProvider).changePassword(_current.text, _next.text);
      if (!mounted) return;
      showMessage(context, 'Password changed. Other devices have been signed out.');
      Navigator.of(context).pop();
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final fieldErrors = fieldErrorsOf(_error);
    return Scaffold(
      appBar: AppBar(title: const Text('Change password')),
      body: Form(
        key: _form,
        child: FormPage(
          children: [
            FormErrorBanner(_error),
            PasswordField(
              controller: _current,
              label: 'Current password',
              serverError: fieldErrors['currentPassword'],
              validator: Validators.anyPassword,
            ),
            Gap.m,
            PasswordField(
              controller: _next,
              label: 'New password',
              autofillHints: const [AutofillHints.newPassword],
              serverError: fieldErrors['newPassword'],
              validator: Validators.newPassword,
            ),
            Gap.l,
            PrimaryButton(label: 'Change password', busy: _busy, onPressed: _save),
          ],
        ),
      ),
    );
  }
}
