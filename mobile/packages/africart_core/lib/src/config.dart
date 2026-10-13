import 'package:flutter/foundation.dart';

/// Which AfriCart app this is (the API only lets an account into apps it has a role for).
enum AppKind {
  customer('CUSTOMER'),
  vendor('VENDOR'),
  rider('RIDER');

  const AppKind(this.code);
  final String code;
}

/// Where the API is. No secrets are ever compiled into the app (spec Section 34):
/// the address comes from `--dart-define=API_BASE_URL=https://api.africart.co.ke`.
class AppConfig {
  const AppConfig({required this.app, required this.apiBaseUrl});

  factory AppConfig.fromEnvironment(AppKind app) {
    const fromDefine = String.fromEnvironment('API_BASE_URL');
    return AppConfig(app: app, apiBaseUrl: fromDefine.isNotEmpty ? fromDefine : _developmentDefault());
  }

  /// The Android emulator reaches the computer's localhost as 10.0.2.2.
  static String _developmentDefault() {
    if (kIsWeb) return 'http://localhost:4000';
    return defaultTargetPlatform == TargetPlatform.android ? 'http://10.0.2.2:4000' : 'http://localhost:4000';
  }

  final AppKind app;
  final String apiBaseUrl;

  String get apiUrl => '${apiBaseUrl.replaceAll(RegExp(r'/+$'), '')}/api/v1';
}
