import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Where the refresh token lives. Never in plain storage (spec Section 34).
abstract class TokenStore {
  Future<String?> readRefreshToken();
  Future<void> saveRefreshToken(String token);
  Future<void> clear();
}

/// Android Keystore / iOS Keychain (encrypted storage on the web).
class SecureTokenStore implements TokenStore {
  SecureTokenStore(String app, {FlutterSecureStorage? storage})
    : _key = 'africart.${app.toLowerCase()}.refresh_token',
      _storage = storage ?? const FlutterSecureStorage();

  final String _key;
  final FlutterSecureStorage _storage;

  @override
  Future<String?> readRefreshToken() => _storage.read(key: _key);
  @override
  Future<void> saveRefreshToken(String token) => _storage.write(key: _key, value: token);
  @override
  Future<void> clear() => _storage.delete(key: _key);
}

/// For tests.
class MemoryTokenStore implements TokenStore {
  String? token;
  @override
  Future<String?> readRefreshToken() async => token;
  @override
  Future<void> saveRefreshToken(String t) async => token = t;
  @override
  Future<void> clear() async => token = null;
}
