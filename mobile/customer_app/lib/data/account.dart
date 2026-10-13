import 'package:africart_core/africart_core.dart';

/// Customer registration (spec Section 7). Shared account actions (codes,
/// passwords, profile, deletion) live in africart_core's AccountRepository.
extension CustomerRegistration on AccountRepository {
  Future<Json> registerCustomer({
    required String fullName,
    required String email,
    required String phone,
    required String password,
    required int countyId,
    int? subCountyId,
    required bool locationConsent,
    bool marketingConsent = false,
  }) async {
    final res = await api.post('/auth/register/customer', {
      'fullName': fullName.trim(),
      'email': email.trim(),
      'phone': phone.trim(),
      'password': password,
      'countyId': countyId,
      'subCountyId': ?subCountyId,
      'acceptTerms': true,
      'locationConsent': locationConsent,
      'marketingConsent': marketingConsent,
    });
    return res.json;
  }
}
