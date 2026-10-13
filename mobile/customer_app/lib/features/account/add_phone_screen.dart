import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

/// For accounts created with Google: the phone number, needed before the first order
/// (the rider calls it, and M-Pesa payments are made from it). It can be set once here;
/// changing it later goes through AfriCart support.
class AddPhoneScreen extends ConsumerStatefulWidget {
  const AddPhoneScreen({super.key, this.next});
  final String? next;

  @override
  ConsumerState<AddPhoneScreen> createState() => _AddPhoneScreenState();
}

class _AddPhoneScreenState extends ConsumerState<AddPhoneScreen> {
  final _form = GlobalKey<FormState>();
  final _phone = TextEditingController();
  bool _busy = false;
  Object? _error;

  @override
  void dispose() {
    _phone.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (!_form.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(apiClientProvider).post('/users/me/phone', {'phone': _phone.text.trim()});
      await ref.read(authProvider.notifier).reloadUser();
      if (!mounted) return;
      showMessage(context, 'Phone number saved.');
      final next = widget.next;
      if (next != null && next.startsWith('/')) {
        context.pushReplacement(next);
      } else {
        context.pop();
      }
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Your phone number')),
    body: Form(
      key: _form,
      child: FormPage(
        children: [
          const Icon(Icons.phone_iphone_rounded, size: 48, color: AfriCartColors.brand),
          Gap.m,
          const Text(
            'Your rider calls this number when they arrive, and you pay with M-Pesa from it. '
            'AfriCart never shows it to shops.',
            textAlign: TextAlign.center,
          ),
          Gap.l,
          FormErrorBanner(_error),
          TextFormField(
            controller: _phone,
            keyboardType: TextInputType.phone,
            autofocus: true,
            validator: Validators.kenyanPhone,
            decoration: InputDecoration(
              labelText: 'Phone number (M-Pesa)',
              hintText: '0712 345 678',
              errorText: fieldErrorsOf(_error)['phone'],
            ),
            onFieldSubmitted: (_) => _save(),
          ),
          Gap.l,
          PrimaryButton(label: 'Save phone number', busy: _busy, onPressed: _save),
        ],
      ),
    ),
  );
}
