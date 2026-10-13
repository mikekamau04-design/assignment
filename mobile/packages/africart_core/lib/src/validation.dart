/// Form checks that mirror the API's own rules exactly (backend/src/validators/common.validators.js),
/// so the app never accepts something the server will refuse. The server still checks everything.
library;

const _commonPasswords = {
  'password1',
  'password123',
  'qwerty123',
  'iloveyou1',
  'abc12345',
  'admin123',
  'welcome1',
  'letmein1', //
  'kenya123',
  'kenya2026',
  'nairobi1',
  'nairobi123',
  'mpesa123',
  'safaricom1',
  'africart1',
  'africart123',
};

/// "0712 345 678", "712345678", "+254 712-345-678" -> "+254712345678", or null if not a Kenyan mobile number.
String? normalizeKenyanPhone(String input) {
  var digits = input.replaceAll(RegExp(r'[\s\-().]'), '');
  if (digits.startsWith('+')) digits = digits.substring(1);
  if (!RegExp(r'^\d+$').hasMatch(digits)) return null;
  if (RegExp(r'^0[17]\d{8}$').hasMatch(digits)) {
    digits = '254${digits.substring(1)}';
  } else if (RegExp(r'^[17]\d{8}$').hasMatch(digits)) {
    digits = '254$digits';
  }
  return RegExp(r'^254[17]\d{8}$').hasMatch(digits) ? '+$digits' : null;
}

class Validators {
  static String? required(String? v, [String message = 'This is required']) => (v == null || v.trim().isEmpty) ? message : null;

  static String? fullName(String? v) {
    final s = (v ?? '').trim();
    if (s.length < 2) return 'Enter your full name';
    if (s.length > 120) return 'Name is too long';
    if (!RegExp(r"^[\p{L}\p{M}' .-]+$", unicode: true).hasMatch(s)) {
      return 'Name can only contain letters, spaces, apostrophes, dots and hyphens';
    }
    return null;
  }

  static String? email(String? v) {
    final s = (v ?? '').trim();
    if (s.isEmpty) return 'Enter your email address';
    if (s.length > 254 || !RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]{2,}$').hasMatch(s)) return 'Enter a valid email address';
    return null;
  }

  static String? kenyanPhone(String? v) =>
      normalizeKenyanPhone(v ?? '') == null ? 'Enter a valid Kenyan mobile number, e.g. 0712 345 678' : null;

  static String? newPassword(String? v) {
    final p = v ?? '';
    if (p.length < 8) return 'Password must be at least 8 characters';
    if (p.length > 128) return 'Password must be at most 128 characters';
    if (!RegExp(r'\p{L}', unicode: true).hasMatch(p) || !RegExp(r'\d').hasMatch(p)) {
      return 'Password must contain both letters and numbers';
    }
    if (_commonPasswords.contains(p.toLowerCase())) return 'This password is too common. Choose another.';
    return null;
  }

  /// Sign-in never reveals the password rules.
  static String? anyPassword(String? v) => (v == null || v.isEmpty) ? 'Enter your password' : null;

  static String? sixDigitCode(String? v) => RegExp(r'^\d{6}$').hasMatch((v ?? '').trim()) ? null : 'Enter the 6-digit code';
}
