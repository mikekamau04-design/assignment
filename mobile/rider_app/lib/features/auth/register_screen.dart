import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/models.dart';
import '../../data/rider.dart';

/// Rider registration (spec Section 9) in three steps: about you, vehicle and area, documents.
/// AfriCart verifies the documents before the rider can go online. The National ID number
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
    for (final k in [
      'fullName',
      'email',
      'phone',
      'password',
      'nationalId',
      'plateNumber',
      'drivingLicenceNo',
      'vehicleMake',
      'vehicleColor',
    ])
      k: TextEditingController(),
  };
  String _vehicleType = 'MOTORBIKE';
  GeoPoint? _point;
  IdName? _county;
  final Map<String, Upload> _files = {};
  bool _terms = false;
  bool _consent = false;
  bool _busy = false;
  bool _locating = false;
  Object? _error;

  bool get _bicycle => _vehicleType == 'BICYCLE';

  @override
  void dispose() {
    for (final c in _c.values) {
      c.dispose();
    }
    super.dispose();
  }

  String _t(String k) => _c[k]!.text.trim();

  void _fail(String code, String message) => setState(() => _error = ApiException(status: 422, errorCode: code, message: message));

  Future<void> _locate() async {
    final go = await explainLocation(
      context,
      title: 'Where will you work?',
      message:
          'AfriCart uses your location now to find your county. Later, it is shared only while you are online, '
          'so shops and customers near you can be matched with you. Offline, it is never shared.',
    );
    if (!go) return;
    setState(() {
      _locating = true;
      _error = null;
    });
    try {
      final p = await currentPosition();
      final where = await resolvePoint(ref.read(apiClientProvider), p);
      if (!where.inServiceArea || where.county == null) {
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
      _fail('LOCATION', e.message);
    } catch (e) {
      setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _locating = false);
    }
  }

  void _next() {
    setState(() => _error = null);
    if (!_forms[_step].currentState!.validate()) return;
    if (_step == 1 && _point == null) return _fail('LOCATION', 'Set your working area (use your location).');
    setState(() => _step++);
  }

  Future<void> _submit() async {
    final missing = [
      if (_files['profilePhoto'] == null) 'a photo of your face',
      if (_files['nationalIdFront'] == null || _files['nationalIdBack'] == null) 'both sides of your National ID',
      if (!_bicycle && _files['drivingLicence'] == null) 'your driving licence',
    ];
    if (missing.isNotEmpty) return _fail('FILE_REQUIRED', 'Please add ${missing.join(', ')}.');
    if (!_terms) return _fail('TERMS', 'Please accept the Rider Terms and Privacy Policy.');
    if (!_consent) return _fail('CONSENT', 'Riders must allow location sharing while online to receive deliveries.');
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final data = await registerRider(
        ref.read(apiClientProvider),
        fields: {
          'fullName': _t('fullName'),
          'email': _t('email'),
          'phone': _t('phone'),
          'password': _c['password']!.text,
          'nationalId': _t('nationalId'),
          'vehicleType': _vehicleType,
          if (!_bicycle) 'plateNumber': _t('plateNumber'),
          if (!_bicycle) 'drivingLicenceNo': _t('drivingLicenceNo').toUpperCase(),
          if (_t('vehicleMake').isNotEmpty) 'vehicleMake': _t('vehicleMake'),
          if (_t('vehicleColor').isNotEmpty) 'vehicleColor': _t('vehicleColor'),
          'countyId': '${_county!.id}',
          'lat': '${_point!.lat}',
          'lng': '${_point!.lng}',
        },
        files: {
          for (final e in _files.entries)
            if (!_bicycle || e.key != 'drivingLicence') e.key: e.value,
        },
      );
      await ref.read(authProvider.notifier).completeSignIn(data);
      if (mounted) context.go('/verify-email');
    } on ApiException catch (e) {
      // Send the person back to the step with the problem.
      const youFields = {'fullName', 'email', 'phone', 'password', 'nationalId'};
      const vehicleFields = {'vehicleType', 'plateNumber', 'drivingLicenceNo', 'vehicleMake', 'vehicleColor', 'countyId', 'lat', 'lng'};
      setState(() {
        _error = e;
        if (e.fieldErrors.keys.any(youFields.contains) || const {'EMAIL_TAKEN', 'PHONE_TAKEN', 'NATIONAL_ID_TAKEN'}.contains(e.errorCode)) {
          _step = 0;
        } else if (e.fieldErrors.keys.any(vehicleFields.contains) ||
            const {'PLATE_TAKEN', 'OUTSIDE_SERVICE_AREA', 'INVALID_LOCATION'}.contains(e.errorCode)) {
          _step = 1;
        }
      });
    } catch (e) {
      setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  FileSlot _slot(String field, String label, {bool required = false, String? hint, bool photo = false}) => FileSlot(
    label: label,
    required: required,
    hint: hint,
    file: _files[field],
    onPick: () async {
      final f = photo ? await pickPhoto(context, cameraOnly: true, frontCamera: true) : await pickDocument(context);
      if (f != null) setState(() => _files[field] = f);
    },
  );

  @override
  Widget build(BuildContext context) {
    final fe = fieldErrorsOf(_error);
    TextFormField field(
      String key,
      String label, {
      FormFieldValidator<String>? validator,
      TextInputType? type,
      String? hint,
      TextCapitalization caps = TextCapitalization.none,
    }) => TextFormField(
      controller: _c[key],
      keyboardType: type,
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
          ],
        ),
      ),
      // 2. Vehicle and area
      Form(
        key: _forms[1],
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            DropdownButtonFormField<String>(
              initialValue: _vehicleType,
              isExpanded: true,
              decoration: InputDecoration(labelText: 'How will you deliver?', errorText: fe['vehicleType']),
              items: [for (final e in vehicleTypes.entries) DropdownMenuItem(value: e.key, child: Text(e.value))],
              onChanged: (v) => setState(() => _vehicleType = v ?? 'MOTORBIKE'),
            ),
            if (!_bicycle) ...[
              Gap.m,
              field(
                'plateNumber',
                'Number plate',
                hint: 'KMFB 123A',
                caps: TextCapitalization.characters,
                validator: (v) => RegExp(r'^[A-Z]{2,4}\d{3,4}[A-Z]?$').hasMatch((v ?? '').toUpperCase().replaceAll(RegExp(r'\s+'), ''))
                    ? null
                    : 'Enter the number plate, e.g. KMFB 123A',
              ),
              Gap.m,
              field(
                'drivingLicenceNo',
                'Driving licence number',
                caps: TextCapitalization.characters,
                validator: (v) =>
                    RegExp(r'^[A-Z0-9]{5,15}$').hasMatch((v ?? '').trim().toUpperCase()) ? null : 'Enter your driving licence number',
              ),
            ],
            Gap.m,
            Row(
              children: [
                Expanded(
                  child: field('vehicleMake', 'Make (optional)', hint: 'e.g. Boxer', caps: TextCapitalization.words),
                ),
                Gap.m,
                Expanded(
                  child: field('vehicleColor', 'Colour (optional)', hint: 'e.g. Blue', caps: TextCapitalization.words),
                ),
              ],
            ),
            Gap.m,
            Card(
              child: ListTile(
                leading: Icon(
                  _point == null ? Icons.location_searching_rounded : Icons.location_on_rounded,
                  color: _point == null ? null : AfriCartColors.good,
                ),
                title: Text(_county == null ? 'Working area' : '${_county!.name} County'),
                subtitle: const Text('Where you will mostly deliver. Use your location to set it.'),
                trailing: _locating
                    ? const SizedBox(width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 2.5))
                    : TextButton(onPressed: _locate, child: Text(_point == null ? 'Use my location' : 'Update')),
              ),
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
            const Text('AfriCart checks these before you can go online. They are stored privately and never shown to customers.'),
            Gap.m,
            _slot(
              'profilePhoto',
              'Photo of your face',
              required: true,
              photo: true,
              hint: 'Taken now with the front camera. Customers see it during a delivery.',
            ),
            _slot('nationalIdFront', 'National ID (front)', required: true),
            _slot('nationalIdBack', 'National ID (back)', required: true),
            if (!_bicycle) ...[
              _slot('drivingLicence', 'Driving licence', required: true),
              _slot('vehicleLogbook', 'Vehicle logbook'),
              _slot('insurance', 'Insurance'),
            ],
            CheckboxListTile(
              value: _consent,
              onChanged: (v) => setState(() => _consent = v ?? false),
              controlAffinity: ListTileControlAffinity.leading,
              contentPadding: EdgeInsets.zero,
              title: const Text('Share my location with AfriCart while I am online'),
              subtitle: const Text(
                'Needed to receive deliveries. Customers see it only during their own delivery. Going offline stops it.',
              ),
            ),
            CheckboxListTile(
              value: _terms,
              onChanged: (v) => setState(() => _terms = v ?? false),
              controlAffinity: ListTileControlAffinity.leading,
              contentPadding: EdgeInsets.zero,
              title: const Text('I accept the AfriCart Rider Terms and Privacy Policy'),
            ),
          ],
        ),
      ),
    ];

    const titles = ['About you', 'Vehicle and area', 'Documents'];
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
