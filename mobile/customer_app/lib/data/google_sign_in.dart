import 'package:africart_core/africart_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:google_sign_in/google_sign_in.dart';

/// Sign in with Google (customers only). The phone's Google account picker gives an ID
/// token; the AfriCart API verifies it with Google's keys and signs the customer in
/// (or creates the account, after the Terms are accepted). No Google secret is in the app:
/// only the public "server client ID", passed at build time:
///   flutter build appbundle --dart-define=GOOGLE_SERVER_CLIENT_ID=1234-abc.apps.googleusercontent.com
abstract class GoogleIdTokens {
  /// False when this build has no Google client ID, or on the web (test builds).
  bool get available;

  /// The ID token, or null if the person closed the account picker.
  Future<String?> idToken();
}

class DeviceGoogleIdTokens implements GoogleIdTokens {
  static const _serverClientId = String.fromEnvironment('GOOGLE_SERVER_CLIENT_ID');
  bool _ready = false;

  @override
  bool get available => !kIsWeb && _serverClientId.isNotEmpty;

  @override
  Future<String?> idToken() async {
    final g = GoogleSignIn.instance;
    if (!_ready) {
      await g.initialize(serverClientId: _serverClientId);
      _ready = true;
    }
    try {
      final account = await g.authenticate();
      return account.authentication.idToken;
    } on GoogleSignInException catch (e) {
      if (e.code == GoogleSignInExceptionCode.canceled) return null;
      rethrow;
    }
  }
}

final googleIdTokensProvider = Provider<GoogleIdTokens>((ref) => DeviceGoogleIdTokens());

/// The whole flow, from the button: picker -> API -> (Terms for a new account) -> signed in.
/// Returns false if the person stopped on the way.
/// [busy] is told when the app is working (the picker, the API), and not while the person
/// is reading the Terms dialog.
Future<bool> continueWithGoogle(BuildContext context, WidgetRef ref, {void Function(bool working)? busy}) async {
  busy?.call(true);
  final token = await ref.read(googleIdTokensProvider).idToken();
  if (token == null) return false;
  final api = ref.read(apiClientProvider);
  Json data;
  try {
    data = (await api.post('/auth/google', {'idToken': token, 'app': 'CUSTOMER'})).json;
  } on ApiException catch (e) {
    if (e.errorCode != 'TERMS_REQUIRED' || !context.mounted) rethrow;
    busy?.call(false);
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('Create your AfriCart account'),
        content: const Text(
          'We will create an account with your Google name and email. '
          'You can add your phone number later; it is needed before your first order.\n\n'
          'By continuing you accept the AfriCart Terms and Privacy Policy.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('Accept and continue')),
        ],
      ),
    );
    if (ok != true) return false;
    busy?.call(true);
    data = (await api.post('/auth/google', {'idToken': token, 'app': 'CUSTOMER', 'acceptTerms': true})).json;
  }
  await ref.read(authProvider.notifier).completeSignIn(data);
  return true;
}

/// "Continue with Google". Hidden when this build cannot sign in with Google.
class GoogleSignInButton extends ConsumerStatefulWidget {
  const GoogleSignInButton({super.key});

  @override
  ConsumerState<GoogleSignInButton> createState() => _GoogleSignInButtonState();
}

class _GoogleSignInButtonState extends ConsumerState<GoogleSignInButton> {
  bool _busy = false;

  @override
  Widget build(BuildContext context) {
    if (!ref.watch(googleIdTokensProvider).available) return const SizedBox.shrink();
    return OutlinedButton.icon(
      onPressed: _busy
          ? null
          : () async {
              try {
                await continueWithGoogle(
                  context,
                  ref,
                  busy: (w) {
                    if (mounted) setState(() => _busy = w);
                  },
                );
              } catch (e) {
                if (context.mounted) showError(context, e);
              } finally {
                if (mounted) setState(() => _busy = false);
              }
            },
      icon: _busy ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const _GoogleG(),
      label: const Text('Continue with Google'),
    );
  }
}

/// Google's four-colour "G", drawn (no image file needed).
class _GoogleG extends StatelessWidget {
  const _GoogleG();

  @override
  Widget build(BuildContext context) => SizedBox(width: 20, height: 20, child: CustomPaint(painter: _GPainter()));
}

class _GPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final r = size.width / 2;
    final rect = Rect.fromCircle(center: Offset(r, r), radius: r * 0.8);
    final p = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = r * 0.36;
    const arcs = [
      (Color(0xFFEA4335), -2.6, 1.55),
      (Color(0xFFFBBC05), 2.0, 1.2),
      (Color(0xFF34A853), 0.75, 1.3),
      (Color(0xFF4285F4), -0.35, 1.1),
    ];
    for (final (color, start, sweep) in arcs) {
      canvas.drawArc(rect, start, sweep, false, p..color = color);
    }
    canvas.drawLine(Offset(r, r), Offset(r * 1.8, r), p..color = const Color(0xFF4285F4));
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}
