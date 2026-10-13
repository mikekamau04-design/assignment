import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

/// Name and home county. Email and phone are sign-in identities and are changed
/// through support (the API does not allow editing them here).
class EditProfileScreen extends ConsumerStatefulWidget {
  const EditProfileScreen({super.key});

  @override
  ConsumerState<EditProfileScreen> createState() => _EditProfileScreenState();
}

class _EditProfileScreenState extends ConsumerState<EditProfileScreen> {
  final _form = GlobalKey<FormState>();
  late final _name = TextEditingController(text: ref.read(currentUserProvider)?.fullName);
  late int? _countyId = ref.read(currentUserProvider)?.county?.id;
  bool _busy = false;
  Object? _error;

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (!_form.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(accountRepositoryProvider).updateProfile(fullName: _name.text.trim(), countyId: _countyId);
      if (!mounted) return;
      showMessage(context, 'Profile updated.');
      context.pop();
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = ref.watch(currentUserProvider);
    final counties = ref.watch(countiesProvider).value ?? const <County>[];
    return Scaffold(
      appBar: AppBar(title: const Text('Edit profile')),
      body: Form(
        key: _form,
        child: FormPage(
          children: [
            FormErrorBanner(_error),
            TextFormField(
              controller: _name,
              textCapitalization: TextCapitalization.words,
              decoration: InputDecoration(labelText: 'Full name', errorText: fieldErrorsOf(_error)['fullName']),
              validator: Validators.fullName,
            ),
            Gap.m,
            DropdownButtonFormField<int>(
              initialValue: counties.any((c) => c.id == _countyId) ? _countyId : null,
              isExpanded: true,
              decoration: const InputDecoration(labelText: 'Home county'),
              items: [for (final c in counties) DropdownMenuItem(value: c.id, child: Text(c.name))],
              onChanged: (v) => setState(() => _countyId = v),
            ),
            Gap.m,
            ListTile(contentPadding: EdgeInsets.zero, leading: const Icon(Icons.mail_outline_rounded), title: Text(user?.email ?? '')),
            ListTile(contentPadding: EdgeInsets.zero, leading: const Icon(Icons.phone_iphone_rounded), title: Text(user?.phone ?? '')),
            const Text('To change your email or phone number, contact AfriCart support.', style: TextStyle(fontSize: 12)),
            Gap.l,
            PrimaryButton(label: 'Save', busy: _busy, onPressed: _save),
          ],
        ),
      ),
    );
  }
}
