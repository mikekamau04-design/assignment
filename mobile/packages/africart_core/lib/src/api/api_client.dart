import 'dart:async';

import 'package:dio/dio.dart';

import '../auth/token_store.dart';
import '../config.dart';
import '../models/json.dart';
import 'api_exception.dart';

/// The `data`, `meta` and `message` of a successful API envelope.
class ApiResponse {
  const ApiResponse(this.data, {this.meta = const {}, this.message});
  final Object? data;
  final Json meta;
  final String? message;

  Json get json => asJson(data);
  List<Json> get list => asJsonList(data);
  bool get hasMore => meta['hasMore'] == true || (asInt(meta['page']) * asInt(meta['limit'], 1) < asInt(meta['total']));
}

/// Talks to the AfriCart API.
///
/// - The access token (15 minutes) is kept in memory only; the refresh token is in
///   the phone's secure storage (Android Keystore / iOS Keychain).
/// - On a 401 the client refreshes once, shared by every request waiting at that
///   moment, then retries. If the refresh token is refused the session is over.
class ApiClient {
  ApiClient({required this.config, required this.tokens, Dio? dio})
    : _dio =
          dio ??
          Dio(
            BaseOptions(
              connectTimeout: const Duration(seconds: 15),
              receiveTimeout: const Duration(seconds: 30),
              sendTimeout: const Duration(seconds: 60),
              // Every status is handled here, so Dio never throws for an API refusal.
              validateStatus: (_) => true,
              responseType: ResponseType.json,
            ),
          );

  final AppConfig config;
  final TokenStore tokens;
  final Dio _dio;

  /// Kept in memory only (15 minutes); never written to storage.
  String? accessToken;

  /// Sent with every request (the seller app puts the chosen branch here: X-Shop-Id).
  final Map<String, String> defaultHeaders = {};
  Future<bool>? _refreshing;
  final _sessionEnded = StreamController<void>.broadcast();

  /// Fires when the session cannot continue (refresh refused, signed out elsewhere).
  Stream<void> get sessionEnded => _sessionEnded.stream;

  Future<ApiResponse> get(String path, {Map<String, Object?>? query}) => send('GET', path, query: query);
  Future<ApiResponse> post(String path, [Object? body = const <String, Object?>{}, Map<String, String>? headers]) =>
      send('POST', path, body: body, headers: headers);
  Future<ApiResponse> patch(String path, Object? body) => send('PATCH', path, body: body);
  Future<ApiResponse> put(String path, Object? body) => send('PUT', path, body: body);
  Future<ApiResponse> delete(String path, [Object? body]) => send('DELETE', path, body: body);

  /// Multipart upload (photos, documents). [files] maps a field name to (bytes, filename) pairs.
  Future<ApiResponse> upload(
    String method,
    String path, {
    Map<String, String> fields = const {},
    Map<String, List<(List<int>, String)>> files = const {},
  }) {
    FormData build() {
      final form = FormData();
      fields.forEach((k, v) => form.fields.add(MapEntry(k, v)));
      files.forEach((name, list) {
        for (final (bytes, filename) in list) {
          form.files.add(MapEntry(name, MultipartFile.fromBytes(bytes, filename: filename)));
        }
      });
      return form;
    }

    return send(method, path, formBuilder: build);
  }

  Future<ApiResponse> send(
    String method,
    String path, {
    Object? body,
    Map<String, Object?>? query,
    Map<String, String>? headers,
    FormData Function()? formBuilder,
  }) async {
    var res = await _raw(method, path, body: body, query: query, headers: headers, formBuilder: formBuilder);
    final isAuthCall = path.startsWith('/auth/login') || path.startsWith('/auth/refresh') || path.startsWith('/auth/register');
    if (res.statusCode == 401 && !isAuthCall && await refresh()) {
      res = await _raw(method, path, body: body, query: query, headers: headers, formBuilder: formBuilder);
    }
    return _parse(res);
  }

  /// Uses the stored refresh token for a new pair. Concurrent callers share one refresh.
  Future<bool> refresh() => _refreshing ??= _doRefresh().whenComplete(() => _refreshing = null);

  Future<bool> _doRefresh() async {
    final refreshToken = await tokens.readRefreshToken();
    if (refreshToken == null) return false;
    final Response<Object?> res;
    try {
      res = await _raw('POST', '/auth/refresh', body: {'refreshToken': refreshToken}, authenticate: false);
    } on ApiException {
      return false; // offline: keep the session and let the caller show the error
    }
    if (res.statusCode == 200) {
      final t = asJson(asJson(asJson(res.data)['data'])['tokens']);
      accessToken = '${t['accessToken']}';
      await tokens.saveRefreshToken('${t['refreshToken']}');
      return true;
    }
    // A server hiccup keeps the session; a refused token ends it.
    if (res.statusCode == 401) await endSession();
    return false;
  }

  /// Stores a fresh pair after sign-in or registration.
  Future<void> startSession(String accessToken, String refreshToken) async {
    this.accessToken = accessToken;
    await tokens.saveRefreshToken(refreshToken);
  }

  /// Forgets every token on this phone and tells the app to show the sign-in screen.
  Future<void> endSession() async {
    accessToken = null;
    await tokens.clear();
    _sessionEnded.add(null);
  }

  Future<Response<Object?>> _raw(
    String method,
    String path, {
    Object? body,
    Map<String, Object?>? query,
    Map<String, String>? headers,
    FormData Function()? formBuilder,
    bool authenticate = true,
  }) async {
    final cleanQuery = <String, Object?>{
      for (final e in (query ?? const <String, Object?>{}).entries)
        if (e.value != null && '${e.value}'.isNotEmpty) e.key: e.value,
    };
    try {
      return await _dio.request<Object?>(
        '${config.apiUrl}$path',
        data: formBuilder != null ? formBuilder() : (method == 'GET' ? null : body),
        queryParameters: cleanQuery,
        options: Options(
          method: method,
          headers: {
            'Accept': 'application/json',
            if (authenticate && accessToken != null) 'Authorization': 'Bearer $accessToken',
            ...defaultHeaders,
            ...?headers,
          },
        ),
      );
    } on DioException catch (e) {
      final r = e.response;
      if (r != null) return r;
      throw ApiException.network;
    }
  }

  ApiResponse _parse(Response<Object?> res) {
    if (res.statusCode == 204) return const ApiResponse(null);
    final body = asJson(res.data);
    if (body['success'] == true) {
      return ApiResponse(body['data'], meta: asJson(body['meta']), message: asStringOrNull(body['message']));
    }
    if (body.isEmpty) {
      throw ApiException(
        status: res.statusCode ?? 0,
        errorCode: 'BAD_RESPONSE',
        message: 'AfriCart sent an unexpected answer (HTTP ${res.statusCode}). Please try again.',
      );
    }
    final fields = <String, String>{};
    for (final d in asJsonList(body['details'])) {
      final f = '${d['field'] ?? ''}';
      if (f.isNotEmpty) fields.putIfAbsent(f, () => '${d['message']}');
    }
    throw ApiException(
      status: res.statusCode ?? 0,
      errorCode: '${body['errorCode'] ?? 'UNKNOWN_ERROR'}',
      message: '${body['message'] ?? 'Something went wrong.'}',
      fieldErrors: fields,
      requestId: asStringOrNull(body['requestId']),
    );
  }

  void dispose() => _sessionEnded.close();
}
