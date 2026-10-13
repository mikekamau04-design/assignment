import '../../africart_core.dart';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

/// Sign in with email or phone. The app (CUSTOMER, VENDOR or RIDER) comes from appConfigProvider.
class LoginScreen extends ConsumerStatefulWidget {
  const LoginScreen({
    super.key,
    required this.onForgotPassword,
    required this.onRegister,
    this.registerLabel = 'New to AfriCart? Create an account',
    this.subtitle = 'Sign in with your email or phone number.',
    this.alternative,
  });
  final VoidCallback onForgotPassword;
  final VoidCallback onRegister;
  final String registerLabel;
  final String subtitle;

  /// Another way to sign in, under the button (e.g. "Continue with Google" in the customer app).
  final Widget? alternative;

  @override
  ConsumerState<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends ConsumerState<LoginScreen> {
  final _form = GlobalKey<FormState>();
  final _identifier = TextEditingController();
  final _password = TextEditingController();
  bool _busy = false;
  Object? _error;

  @override
  void dispose() {
    _identifier.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!_form.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(authProvider.notifier).signIn(_identifier.text, _password.text);
      // The router moves on by itself once signed in.
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Sign in')),
      body: Form(
        key: _form,
        child: AutofillGroup(
          child: FormPage(
            children: [
              Text('Welcome back', style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
              Gap.s,
              Text(widget.subtitle),
              Gap.l,
              FormErrorBanner(_error),
              TextFormField(
                controller: _identifier,
                keyboardType: TextInputType.emailAddress,
                autofillHints: const [AutofillHints.username, AutofillHints.email],
                textInputAction: TextInputAction.next,
                decoration: const InputDecoration(labelText: 'Email or phone', prefixIcon: Icon(Icons.person_outline_rounded)),
                validator: (v) => Validators.required(v, 'Enter your email or phone number'),
              ),
              Gap.m,
              PasswordField(controller: _password, validator: Validators.anyPassword, onSubmitted: (_) => _submit()),
              Align(
                alignment: Alignment.centerRight,
                child: TextButton(onPressed: widget.onForgotPassword, child: const Text('Forgot password?')),
              ),
              Gap.s,
              PrimaryButton(label: 'Sign in', busy: _busy, onPressed: _submit),
              if (widget.alternative != null) ...[
                Gap.m,
                const Row(
                  children: [
                    Expanded(child: Divider()),
                    Padding(padding: EdgeInsets.symmetric(horizontal: 12), child: Text('or')),
                    Expanded(child: Divider()),
                  ],
                ),
                Gap.m,
                widget.alternative!,
              ],
              Gap.m,
              TextButton(onPressed: widget.onRegister, child: Text(widget.registerLabel)),
            ],
          ),
        ),
      ),
    );
  }
}
