import '../api/api_exception.dart';
import '../theme/africart_theme.dart';

import 'package:flutter/material.dart';

/// A password field with a show/hide button.
class PasswordField extends StatefulWidget {
  const PasswordField({
    super.key,
    required this.controller,
    this.label = 'Password',
    this.validator,
    this.serverError,
    this.autofillHints = const [AutofillHints.password],
    this.textInputAction = TextInputAction.done,
    this.onSubmitted,
  });
  final TextEditingController controller;
  final String label;
  final FormFieldValidator<String>? validator;
  final String? serverError;
  final Iterable<String> autofillHints;
  final TextInputAction textInputAction;
  final ValueChanged<String>? onSubmitted;

  @override
  State<PasswordField> createState() => _PasswordFieldState();
}

class _PasswordFieldState extends State<PasswordField> {
  bool _hidden = true;

  @override
  Widget build(BuildContext context) => TextFormField(
    controller: widget.controller,
    obscureText: _hidden,
    autofillHints: widget.autofillHints,
    textInputAction: widget.textInputAction,
    onFieldSubmitted: widget.onSubmitted,
    validator: widget.validator,
    decoration: InputDecoration(
      labelText: widget.label,
      errorText: widget.serverError,
      prefixIcon: const Icon(Icons.lock_outline_rounded),
      suffixIcon: IconButton(
        tooltip: _hidden ? 'Show password' : 'Hide password',
        icon: Icon(_hidden ? Icons.visibility_outlined : Icons.visibility_off_outlined),
        onPressed: () => setState(() => _hidden = !_hidden),
      ),
    ),
  );
}

/// A red box with the API's message (and its reference) above a form.
class FormErrorBanner extends StatelessWidget {
  const FormErrorBanner(this.error, {super.key});
  final Object? error;

  @override
  Widget build(BuildContext context) {
    if (error == null) return const SizedBox.shrink();
    final ref = error is ApiException ? (error as ApiException).requestId : null;
    return Container(
      margin: const EdgeInsets.only(bottom: 16),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(color: AfriCartColors.badBg, borderRadius: BorderRadius.circular(10)),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Icon(Icons.error_outline_rounded, color: AfriCartColors.bad),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              ref == null ? errorMessage(error!) : '${errorMessage(error!)}\nReference: $ref',
              style: const TextStyle(color: AfriCartColors.bad),
            ),
          ),
        ],
      ),
    );
  }
}

/// Field messages from a VALIDATION_ERROR, so each field shows its own.
Map<String, String> fieldErrorsOf(Object? error) => error is ApiException ? error.fieldErrors : const {};

/// Centres a form and keeps it readable on tablets.
///
/// Every field is built at once (not lazily like a ListView): a form only checks
/// fields that exist, so a field scrolled out of view must still be validated.
class FormPage extends StatelessWidget {
  const FormPage({super.key, required this.children});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => SafeArea(
    child: SingleChildScrollView(
      padding: const EdgeInsets.all(20),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 480),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: children),
        ),
      ),
    ),
  );
}
