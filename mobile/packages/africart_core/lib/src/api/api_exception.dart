/// An error the API (or the network) gave. Apps switch on [errorCode], never on [message].
class ApiException implements Exception {
  const ApiException({required this.status, required this.errorCode, required this.message, this.fieldErrors = const {}, this.requestId});

  static const network = ApiException(
    status: 0,
    errorCode: 'NETWORK_ERROR',
    message: 'Cannot reach AfriCart. Check your internet connection and try again.',
  );

  final int status;
  final String errorCode;
  final String message;

  /// Validation messages by field name (from `details` on VALIDATION_ERROR).
  final Map<String, String> fieldErrors;

  /// Quote this to support: it finds the request in the server logs.
  final String? requestId;

  bool get isNetwork => status == 0;
  bool get isUnauthenticated => status == 401;

  /// A refusal that retrying will not fix (validation, permission, not found...).
  bool get isClientError => status >= 400 && status < 500;

  @override
  String toString() => 'ApiException($status $errorCode: $message)';
}

/// A friendly sentence for any error shown to a person.
String errorMessage(Object error) {
  if (error is ApiException) return error.message;
  return 'Something went wrong. Please try again.';
}
