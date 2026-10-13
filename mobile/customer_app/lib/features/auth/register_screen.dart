import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/account.dart';

/// Customer registration (spec Section 7): name, email, phone, password, county,
/// sub-county, and consent to use location, explained before any OS prompt.
class RegisterScreen extends ConsumerStatefulWidget {
  const RegisterScreen({super.key});

  @override
  ConsumerState<RegisterScreen> createState() => _RegisterScreenState();
}

class _RegisterScreenState extends ConsumerState<RegisterScreen> {
  final _form = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _email = TextEditingController();
  final _phone = TextEditingController();
  final _password = TextEditingController();
  int? _countyId;
  int? _subCountyId;
  bool _locationConsent = true;
  bool _marketing = false;
  bool _terms = false;
  bool _busy = false;
  Object? _error;

  @override
  void dispose() {
    for (final c in [_name, _email, _phone, _password]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _submit() async {
    final valid = _form.currentState!.validate();
    if (!_terms) {
      setState(
        () => _error = const ApiException(
          status: 422,
          errorCode: 'TERMS',
          message: 'Please accept the Terms and Privacy Policy to continue.',
        ),
      );
    }
    if (!valid || !_terms) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final data = await ref
          .read(accountRepositoryProvider)
          .registerCustomer(
            fullName: _name.text,
            email: _email.text,
            phone: _phone.text,
            password: _password.text,
            countyId: _countyId!,
            subCountyId: _subCountyId,
            locationConsent: _locationConsent,
            marketingConsent: _marketing,
          );
      await ref.read(authProvider.notifier).completeSignIn(data);
      if (mounted) context.go('/verify-email');
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final fieldErrors = fieldErrorsOf(_error);
    final counties = ref.watch(countiesProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Create your account')),
      body: Form(
        key: _form,
        child: AutofillGroup(
          child: FormPage(
            children: [
              FormErrorBanner(_error),
              TextFormField(
                controller: _name,
                textCapitalization: TextCapitalization.words,
                autofillHints: const [AutofillHints.name],
                textInputAction: TextInputAction.next,
                decoration: InputDecoration(
                  labelText: 'Full name',
                  errorText: fieldErrors['fullName'],
                  prefixIcon: const Icon(Icons.badge_outlined),
                ),
                validator: Validators.fullName,
              ),
              Gap.m,
              TextFormField(
                controller: _email,
                keyboardType: TextInputType.emailAddress,
                autofillHints: const [AutofillHints.email],
                textInputAction: TextInputAction.next,
                decoration: InputDecoration(
                  labelText: 'Email',
                  errorText: fieldErrors['email'],
                  prefixIcon: const Icon(Icons.mail_outline_rounded),
                ),
                validator: Validators.email,
              ),
              Gap.m,
              TextFormField(
                controller: _phone,
                keyboardType: TextInputType.phone,
                autofillHints: const [AutofillHints.telephoneNumber],
                textInputAction: TextInputAction.next,
                decoration: InputDecoration(
                  labelText: 'Phone number (M-Pesa)',
                  hintText: '0712 345 678',
                  errorText: fieldErrors['phone'],
                  prefixIcon: const Icon(Icons.phone_iphone_rounded),
                ),
                validator: Validators.kenyanPhone,
              ),
              Gap.m,
              PasswordField(
                controller: _password,
                autofillHints: const [AutofillHints.newPassword],
                textInputAction: TextInputAction.next,
                serverError: fieldErrors['password'],
                validator: Validators.newPassword,
              ),
              const Padding(
                padding: EdgeInsets.fromLTRB(12, 4, 12, 0),
                child: Text('At least 8 characters, with letters and numbers.', style: TextStyle(fontSize: 12)),
              ),
              Gap.m,
              AsyncView(
                value: counties,
                onRetry: () => ref.invalidate(countiesProvider),
                loading: const LinearProgressIndicator(),
                data: (list) => DropdownButtonFormField<int>(
                  initialValue: _countyId,
                  isExpanded: true,
                  decoration: InputDecoration(
                    labelText: 'County',
                    errorText: fieldErrors['countyId'],
                    prefixIcon: const Icon(Icons.map_outlined),
                  ),
                  items: [for (final c in list) DropdownMenuItem(value: c.id, child: Text(c.name))],
                  onChanged: (v) => setState(() {
                    _countyId = v;
                    _subCountyId = null;
                  }),
                  validator: (v) => v == null ? 'Choose your county' : null,
                ),
              ),
              if (_countyId != null) ...[
                Gap.m,
                Consumer(
                  builder: (context, ref, _) {
                    final subs = ref.watch(subCountiesProvider(_countyId!));
                    return AsyncView(
                      value: subs,
                      loading: const LinearProgressIndicator(),
                      data: (list) => DropdownButtonFormField<int>(
                        key: ValueKey(_countyId),
                        initialValue: _subCountyId,
                        isExpanded: true,
                        decoration: InputDecoration(labelText: 'Sub-county (optional)', errorText: fieldErrors['subCountyId']),
                        items: [for (final c in list) DropdownMenuItem(value: c.id, child: Text(c.name))],
                        onChanged: (v) => setState(() => _subCountyId = v),
                      ),
                    );
                  },
                ),
              ],
              Gap.l,
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(4),
                  child: Column(
                    children: [
                      SwitchListTile(
                        value: _locationConsent,
                        onChanged: (v) => setState(() => _locationConsent = v),
                        secondary: const Icon(Icons.my_location_rounded),
                        title: const Text('Use my location when needed'),
                        subtitle: const Text(
                          'To find shops within 50 km, work out delivery, and show local offers. '
                          'Your exact location is never shown to shops or other customers. You can change this later.',
                        ),
                      ),
                      SwitchListTile(
                        value: _marketing,
                        onChanged: (v) => setState(() => _marketing = v),
                        secondary: const Icon(Icons.local_offer_outlined),
                        title: const Text('Send me offers'),
                        subtitle: const Text('Optional. You can stop them any time.'),
                      ),
                    ],
                  ),
                ),
              ),
              Gap.m,
              CheckboxListTile(
                value: _terms,
                onChanged: (v) => setState(() => _terms = v ?? false),
                controlAffinity: ListTileControlAffinity.leading,
                contentPadding: EdgeInsets.zero,
                title: const Text('I accept the AfriCart Terms and Privacy Policy'),
              ),
              Gap.m,
              PrimaryButton(label: 'Create account', busy: _busy, onPressed: _submit),
              Gap.m,
              TextButton(onPressed: () => context.pushReplacement('/login'), child: const Text('Already have an account? Sign in')),
            ],
          ),
        ),
      ),
    );
  }
}
