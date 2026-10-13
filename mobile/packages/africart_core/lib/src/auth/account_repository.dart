import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/api_client.dart';
import 'auth_controller.dart';

/// Account actions that are the same in every app: verification codes,
/// passwords, profile, and deleting the account.
class AccountRepository {
  AccountRepository(this.ref);
  final Ref ref;
  ApiClient get api => ref.read(apiClientProvider);

  Future<void> sendEmailCode() => api.post('/auth/email/send-code');
  Future<void> verifyEmail(String code) => api.post('/auth/email/verify', {'code': code.trim()});
  Future<void> sendPhoneCode() => api.post('/auth/phone/send-code');
  Future<void> verifyPhone(String code) => api.post('/auth/phone/verify', {'code': code.trim()});

  /// The answer is the same whether or not the account exists.
  Future<String?> forgotPassword(String email) async => (await api.post('/auth/password/forgot', {'email': email.trim()})).message;
  Future<String?> resetPassword(String email, String code, String newPassword) async =>
      (await api.post('/auth/password/reset', {'email': email.trim(), 'code': code.trim(), 'newPassword': newPassword})).message;
  Future<void> changePassword(String current, String next) =>
      api.post('/auth/password/change', {'currentPassword': current, 'newPassword': next});

  Future<void> updateProfile({String? fullName, int? countyId, int? subCountyId}) async {
    await api.patch('/users/me', {'fullName': ?fullName, 'countyId': ?countyId, 'subCountyId': ?subCountyId});
    await ref.read(authProvider.notifier).reloadUser();
  }

  /// Data Protection Act: the account is anonymised; records the law needs are kept without the name.
  Future<void> deleteAccount(String password) async {
    await api.delete('/users/me', {'password': password, 'confirm': 'DELETE'});
    await api.endSession();
  }
}

final accountRepositoryProvider = Provider<AccountRepository>(AccountRepository.new);
