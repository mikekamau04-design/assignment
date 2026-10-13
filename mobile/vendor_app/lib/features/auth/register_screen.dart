import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/vendor.dart';

/// Vendor registration (spec Section 8) in three steps: about you, your shop, documents.
/// AfriCart reviews the documents before the shop can open. The National ID number
/// is encrypted by the API and only its last 4 digits are ever shown again.
class RegisterScreen extends ConsumerStatefulWidget {
  const RegisterScreen({super.key});

  @override
  ConsumerState<RegisterScreen> createState() => _RegisterScreenState();
}

class _RegisterScreenState extends ConsumerState<RegisterScreen> {
  int _step = 0;
  final _forms = [GlobalKey<FormState>(), GlobalKey<FormState>(), GlobalKey<FormState>()];
  final _c = {
    for (final k in ['fullName', 'email', 'phone', 'password', 'nationalId', 'kraPin', 'shopName', 'shopDescription', 'addressText'])
      k: TextEditingController(),
  };
  int? _categoryId;
  GeoPoint? _point;
  IdName? _county;
  String? _nameProblem;
  Upload? _idFront, _idBack, _permit, _logo;
  bool _terms = false;
  bool _busy = false;
  bool _locating = false;
  Object? _error;

  @override
  void dispose() {
    for (final c in _c.values) {
      c.dispose();
    }
    super.dispose();
  }

  String _t(String k) => _c[k]!.text.trim();

  Future<void> _checkName() async {
    if (_t('shopName').length < 2) return;
    try {
      final free = await shopNameAvailable(ref.read(apiClientProvider), _t('shopName'));
      if (mounted) setState(() => _nameProblem = free ? null : 'This shop name is already taken. Choose another.');
    } on ApiException {
      // checked again when submitting
    }
  }

  Future<void> _locate() async {
    final go = await explainLocation(
      context,
      title: 'Pin your shop’s location',
      message:
          'Stand inside your shop. Customers within 50 km will find you, and riders navigate here. '
          'After approval the location is locked; moving later needs AfriCart’s approval.',
    );
    if (!go) return;
    setState(() {
      _locating = true;
      _error = null;
    });
    try {
      final p = await currentPosition();
      final where = await resolvePoint(ref.read(apiClientProvider), p);
      if (!where.inServiceArea) {
        throw const ApiException(
          status: 422,
          errorCode: 'OUTSIDE_SERVICE_AREA',
          message: 'AfriCart only operates in Kenya. This location is outside our service area.',
        );
      }
      setState(() {
        _point = p;
        _county = where.county;
      });
    } on LocationUnavailable catch (e) {
      setState(() => _error = ApiException(status: 0, errorCode: 'LOCATION', message: e.message));
    } catch (e) {
      setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _locating = false);
    }
  }

  void _next() {
    setState(() => _error = null);
    if (!_forms[_step].currentState!.validate()) return;
    if (_step == 1) {
      if (_nameProblem != null) return;
      if (_point == null) {
        return setState(
          () => _error = const ApiException(
            status: 422,
            errorCode: 'LOCATION',
            message: 'Pin the shop’s location (use your location while inside the shop).',
          ),
        );
      }
    }
    setState(() => _step++);
  }

  Future<void> _submit() async {
    if (_idFront == null || _idBack == null) {
      return setState(
        () => _error = const ApiException(status: 422, errorCode: 'FILE_REQUIRED', message: 'Add both sides of your National ID.'),
      );
    }
    if (!_terms) {
      return setState(
        () => _error = const ApiException(status: 422, errorCode: 'TERMS', message: 'Please accept the Terms and Privacy Policy.'),
      );
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final data = await registerVendor(
        ref.read(apiClientProvider),
        fields: {
          'fullName': _t('fullName'),
          'email': _t('email'),
          'phone': _t('phone'),
          'password': _c['password']!.text,
          'nationalId': _t('nationalId'),
          if (_t('kraPin').isNotEmpty) 'kraPin': _t('kraPin').toUpperCase(),
          'shopName': _t('shopName'),
          if (_t('shopDescription').isNotEmpty) 'shopDescription': _t('shopDescription'),
          'categoryId': '$_categoryId',
          'lat': '${_point!.lat}',
          'lng': '${_point!.lng}',
          if (_county != null) 'countyId': '${_county!.id}',
          'addressText': _t('addressText'),
        },
        idFront: _idFront!,
        idBack: _idBack!,
        permit: _permit,
        logo: _logo,
      );
      await ref.read(authProvider.notifier).completeSignIn(data);
      if (mounted) context.go('/verify-email');
    } on ApiException catch (e) {
      // Send the person back to the step with the problem.
      const shopFields = {'shopName', 'categoryId', 'addressText', 'lat', 'lng', 'shopDescription'};
      const youFields = {'fullName', 'email', 'phone', 'password', 'nationalId', 'kraPin'};
      setState(() {
        _error = e;
        if (e.fieldErrors.keys.any(youFields.contains) ||
            e.errorCode == 'EMAIL_TAKEN' ||
            e.errorCode == 'PHONE_TAKEN' ||
            e.errorCode == 'NATIONAL_ID_TAKEN') {
          _step = 0;
        } else if (e.fieldErrors.keys.any(shopFields.contains) || e.errorCode == 'SHOP_NAME_TAKEN') {
          _step = 1;
        }
      });
    } catch (e) {
      setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final fe = fieldErrorsOf(_error);
    TextFormField field(
      String key,
      String label, {
      FormFieldValidator<String>? validator,
      TextInputType? type,
      String? hint,
      int maxLines = 1,
      TextCapitalization caps = TextCapitalization.none,
    }) => TextFormField(
      controller: _c[key],
      keyboardType: type,
      maxLines: maxLines,
      textCapitalization: caps,
      decoration: InputDecoration(labelText: label, hintText: hint, errorText: fe[key]),
      validator: validator,
    );

    final steps = [
      // 1. About you
      Form(
        key: _forms[0],
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            field('fullName', 'Full name (as on your ID)', validator: Validators.fullName, caps: TextCapitalization.words),
            Gap.m,
            field('email', 'Email', validator: Validators.email, type: TextInputType.emailAddress),
            Gap.m,
            field(
              'phone',
              'Phone number (M-Pesa, for payouts)',
              validator: Validators.kenyanPhone,
              type: TextInputType.phone,
              hint: '0712 345 678',
            ),
            Gap.m,
            PasswordField(
              controller: _c['password']!,
              serverError: fe['password'],
              validator: Validators.newPassword,
              autofillHints: const [AutofillHints.newPassword],
            ),
            Gap.m,
            field(
              'nationalId',
              'National ID number',
              validator: (v) => RegExp(r'^\d{6,9}$').hasMatch((v ?? '').trim()) ? null : 'Enter your National ID number (digits only)',
              type: TextInputType.number,
            ),
            Gap.m,
            field(
              'kraPin',
              'KRA PIN (optional)',
              hint: 'A123456789B',
              caps: TextCapitalization.characters,
              validator: (v) => (v ?? '').trim().isEmpty || RegExp(r'^[AP]\d{9}[A-Z]$').hasMatch(v!.trim().toUpperCase())
                  ? null
                  : 'KRA PIN looks like A123456789B',
            ),
          ],
        ),
      ),
      // 2. Your shop
      Form(
        key: _forms[1],
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Focus(
              onFocusChange: (has) {
                if (!has) _checkName();
              },
              child: TextFormField(
                controller: _c['shopName'],
                textCapitalization: TextCapitalization.words,
                onChanged: (_) => setState(() => _nameProblem = null),
                decoration: InputDecoration(labelText: 'Shop name', errorText: _nameProblem ?? fe['shopName']),
                validator: (v) {
                  final s = (v ?? '').trim();
                  if (s.length < 2 || s.length > 80) return 'Shop name must be 2 to 80 characters';
                  if (!RegExp(r"^[\p{L}\p{M}\p{N} &'.,()-]+$", unicode: true).hasMatch(s)) {
                    return "Use letters, numbers, spaces and & ' . , ( ) - only";
                  }
                  return null;
                },
              ),
            ),
            Gap.m,
            Consumer(
              builder: (context, ref, _) {
                final cats = ref.watch(categoriesProvider).value ?? const <Category>[];
                return DropdownButtonFormField<int>(
                  initialValue: _categoryId,
                  isExpanded: true,
                  decoration: InputDecoration(labelText: 'What do you sell?', errorText: fe['categoryId']),
                  items: [for (final c in cats) DropdownMenuItem(value: c.id, child: Text(c.name))],
                  onChanged: (v) => setState(() => _categoryId = v),
                  validator: (v) => v == null ? 'Choose a category' : null,
                );
              },
            ),
            Gap.m,
            field('shopDescription', 'Short description (optional)', maxLines: 3, hint: 'e.g. Fresh vegetables from Limuru every morning'),
            Gap.m,
            Card(
              child: ListTile(
                leading: Icon(
                  _point == null ? Icons.location_searching_rounded : Icons.location_on_rounded,
                  color: _point == null ? null : AfriCartColors.good,
                ),
                title: Text(_point == null ? 'Shop location' : 'Location pinned${_county == null ? '' : ' · ${_county!.name} County'}'),
                subtitle: const Text('Use your location while standing in the shop.'),
                trailing: _locating
                    ? const SizedBox(width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 2.5))
                    : TextButton(onPressed: _locate, child: Text(_point == null ? 'Use my location' : 'Update')),
              ),
            ),
            Gap.m,
            field(
              'addressText',
              'Where is it?',
              hint: 'e.g. Westlands Market, stall 12',
              validator: (v) => (v ?? '').trim().length < 3 ? 'Describe where the shop is (street, building, landmark)' : null,
            ),
          ],
        ),
      ),
      // 3. Documents
      Form(
        key: _forms[2],
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text('AfriCart checks these before your shop goes live. They are stored privately and never shown to customers.'),
            Gap.m,
            FileSlot(
              label: 'National ID (front)',
              required: true,
              file: _idFront,
              onPick: () async {
                final f = await pickDocument(context);
                if (f != null) setState(() => _idFront = f);
              },
            ),
            FileSlot(
              label: 'National ID (back)',
              required: true,
              file: _idBack,
              onPick: () async {
                final f = await pickDocument(context);
                if (f != null) setState(() => _idBack = f);
              },
            ),
            FileSlot(
              label: 'Business permit',
              file: _permit,
              onPick: () async {
                final f = await pickDocument(context);
                if (f != null) setState(() => _permit = f);
              },
            ),
            FileSlot(
              label: 'Shop logo',
              file: _logo,
              hint: 'A square photo works best',
              onPick: () async {
                final f = await pickPhoto(context);
                if (f != null) setState(() => _logo = f);
              },
            ),
            CheckboxListTile(
              value: _terms,
              onChanged: (v) => setState(() => _terms = v ?? false),
              controlAffinity: ListTileControlAffinity.leading,
              contentPadding: EdgeInsets.zero,
              title: const Text('I accept the AfriCart Seller Terms and Privacy Policy'),
            ),
          ],
        ),
      ),
    ];

    const titles = ['About you', 'Your shop', 'Documents'];
    return Scaffold(
      appBar: AppBar(
        title: Text('Register · ${titles[_step]}'),
        leading: _step == 0
            ? null
            : IconButton(tooltip: 'Back', icon: const Icon(Icons.arrow_back), onPressed: () => setState(() => _step--)),
      ),
      body: FormPage(
        children: [
          LinearProgressIndicator(value: (_step + 1) / 3, borderRadius: BorderRadius.circular(4)),
          Gap.s,
          Text('Step ${_step + 1} of 3', style: Theme.of(context).textTheme.labelMedium),
          Gap.m,
          FormErrorBanner(_error),
          // Every step stays built, so typed values are kept when going back.
          IndexedStack(index: _step, children: steps),
          Gap.l,
          if (_step < 2)
            FilledButton(onPressed: _next, child: const Text('Next'))
          else
            PrimaryButton(label: 'Send application', busy: _busy, onPressed: _submit),
          Gap.s,
          if (_step == 0) TextButton(onPressed: () => context.pushReplacement('/login'), child: const Text('Already registered? Sign in')),
        ],
      ),
    );
  }
}
