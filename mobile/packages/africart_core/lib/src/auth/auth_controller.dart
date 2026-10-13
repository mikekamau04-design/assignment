import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/api_client.dart';
import '../api/api_exception.dart';
import '../config.dart';
import '../models/account.dart';
import '../models/json.dart';
import 'token_store.dart';

/// Overridden in each app's main(): which app this is and where the API is.
final appConfigProvider = Provider<AppConfig>((ref) => throw UnimplementedError('Override appConfigProvider in main()'));

final tokenStoreProvider = Provider<TokenStore>((ref) => SecureTokenStore(ref.watch(appConfigProvider).app.code));

final apiClientProvider = Provider<ApiClient>((ref) {
  final client = ApiClient(config: ref.watch(appConfigProvider), tokens: ref.watch(tokenStoreProvider));
  ref.onDispose(client.dispose);
  return client;
});

sealed class AuthState {
  const AuthState();
}

/// Checking for a saved session at app start (the splash screen shows).
class AuthRestoring extends AuthState {
  const AuthRestoring();
}

class SignedOut extends AuthState {
  const SignedOut();
}

class SignedIn extends AuthState {
  const SignedIn(this.user);
  final AppUser user;
}

final authProvider = NotifierProvider<AuthController, AuthState>(AuthController.new);

/// Convenience: the signed-in user, or null.
final currentUserProvider = Provider<AppUser?>((ref) {
  final s = ref.watch(authProvider);
  return s is SignedIn ? s.user : null;
});

class AuthController extends Notifier<AuthState> {
  ApiClient get _api => ref.read(apiClientProvider);

  /// Steps that must run while still signed in (e.g. unregistering this phone from push).
  /// Registered by other providers, so this controller does not depend on them.
  final _beforeSignOut = <Future<void> Function()>[];

  void addBeforeSignOut(Future<void> Function() step) => _beforeSignOut.add(step);

  @override
  AuthState build() {
    final sub = ref.watch(apiClientProvider).sessionEnded.listen((_) {
      if (ref.mounted) state = const SignedOut();
    });
    ref.onDispose(sub.cancel);
    unawaited(Future.microtask(_restore));
    return const AuthRestoring();
  }

  /// A saved refresh token brings the person straight back in, without the password.
  Future<void> _restore() async {
    try {
      if (!await _api.refresh()) {
        if (ref.mounted) state = const SignedOut();
        return;
      }
      final me = await _api.get('/auth/me');
      if (ref.mounted) state = SignedIn(AppUser.fromJson(me.data));
    } on ApiException catch (e) {
      // Offline at start-up: the person can retry from the sign-in screen.
      if (ref.mounted) state = const SignedOut();
      if (!e.isNetwork) await _api.endSession();
    }
  }

  Future<void> signIn(String identifier, String password) async {
    final res = await _api.post('/auth/login', {
      'identifier': identifier.trim(),
      'password': password,
      'app': ref.read(appConfigProvider).app.code,
    });
    await completeSignIn(res.json);
  }

  /// After sign-in or registration: `{ user, tokens }` from the API.
  Future<void> completeSignIn(Json data) async {
    final tokens = TokenPair.fromJson(data['tokens']);
    await _api.startSession(tokens.accessToken, tokens.refreshToken);
    state = SignedIn(AppUser.fromJson(data['user']));
  }

  /// Reloads the profile (e.g. after verifying an email address).
  Future<AppUser> reloadUser() async {
    final user = AppUser.fromJson((await _api.get('/auth/me')).data);
    state = SignedIn(user);
    return user;
  }

  Future<void> signOut() async {
    // First, while still signed in: e.g. this phone stops receiving the account's notifications.
    for (final step in _beforeSignOut) {
      try {
        await step();
      } catch (_) {
        // Never block signing out.
      }
    }
    try {
      await _api.post('/auth/logout');
    } on ApiException {
      // Signing out on this phone must work even offline.
    }
    await _api.endSession();
    state = const SignedOut();
  }
}
