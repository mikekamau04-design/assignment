/// Test helpers for the AfriCart apps: a fake API that answers like the real one,
/// and the provider overrides that start an app against it. Used only by tests.
library;

import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/misc.dart' show Override;

import 'africart_core.dart';

typedef FakeHandler = FutureOr<(int, Object?)> Function(RequestOptions r);

/// Routes like 'GET /cart' or 'POST /vendors/me/orders/:id/accept' answer with (status, body).
class FakeApi implements HttpClientAdapter {
  FakeApi(this.routes);
  final Map<String, FakeHandler> routes;
  final requests = <RequestOptions>[];

  List<RequestOptions> calls(String method, String path) =>
      requests.where((r) => r.method == method && r.uri.path == '/api/v1$path').toList();

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    requests.add(options);
    // Like the API: no list endpoint gives more than 50 items a page to the apps.
    final limit = int.tryParse(options.uri.queryParameters['limit'] ?? '');
    if (limit != null && limit > 50) {
      return ResponseBody.fromString(
        jsonEncode(refuse('VALIDATION_ERROR', 'limit must be at most 50')),
        422,
        headers: {
          Headers.contentTypeHeader: [Headers.jsonContentType],
        },
      );
    }
    final path = options.uri.path.replaceFirst('/api/v1', '');
    final key = '${options.method} $path';
    final handler =
        routes[key] ??
        routes.entries
            .where((e) {
              final parts = e.key.split(' ');
              final pattern = RegExp('^${parts[1].replaceAll(RegExp(r':[^/]+'), '[^/]+')}\$');
              return parts[0] == options.method && pattern.hasMatch(path);
            })
            .map((e) => e.value)
            .firstOrNull;
    final (status, body) = handler == null ? (404, refuse('ROUTE_NOT_FOUND', 'No fake for $key')) : await handler(options);
    return ResponseBody.fromString(
      jsonEncode(body),
      status,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

Map<String, Object?> ok(Object? data, {String? message, Map<String, Object?>? meta}) => {
  'success': true,
  'data': data,
  'message': ?message,
  'meta': ?meta,
};

Map<String, Object?> refuse(String code, [String message = 'Refused', List<Map<String, String>>? details]) => {
  'success': false,
  'errorCode': code,
  'message': message,
  'requestId': 'req-test',
  'details': ?details,
};

/// Overrides that point an app at [fake]. A saved refresh token means "already signed in".
List<Override> fakeApiOverrides(FakeApi fake, AppKind app, {bool signedIn = true, FakePush? push}) {
  final dio = Dio(BaseOptions(validateStatus: (_) => true))..httpClientAdapter = fake;
  final tokens = MemoryTokenStore()..token = signedIn ? 'refresh-1' : null;
  final config = AppConfig(app: app, apiBaseUrl: 'http://api.test');
  return [
    appConfigProvider.overrideWithValue(config),
    tokenStoreProvider.overrideWithValue(tokens),
    apiClientProvider.overrideWith((ref) => ApiClient(config: config, tokens: tokens, dio: dio)),
    // No real socket in widget tests.
    liveClientProvider.overrideWith((ref) => LiveClient(ref.watch(apiClientProvider))),
    pushTransportProvider.overrideWithValue(push ?? FakePush(available: false)),
    preferenceStoreProvider.overrideWithValue(MemoryPreferenceStore()),
  ];
}

/// A phone's notification system, for tests. [available]: whether this build has Firebase.
class FakePush implements PushTransport {
  FakePush({this.available = true, this.allowed = PushPermission.notAsked, this.answer = true});
  final bool available;
  PushPermission allowed;

  /// What the person answers at the phone's prompt.
  final bool answer;
  int prompts = 0;
  final shown = <PushMessage>[];
  final _foreground = StreamController<PushMessage>.broadcast();
  final _opened = StreamController<PushMessage>.broadcast();
  PushMessage? launchedFrom;

  /// Simulates a notification arriving while the app is open, or a tap on one.
  void arrive(PushMessage m) => _foreground.add(m);
  void tap(PushMessage m) => _opened.add(m);

  @override
  Future<bool> start(AppKind app, {required void Function(PushMessage) onLocalTap}) async => available;
  @override
  Future<PushPermission> permission() async => allowed;
  @override
  Future<bool> requestPermission() async {
    prompts++;
    allowed = answer ? PushPermission.granted : PushPermission.denied;
    return answer;
  }

  @override
  Future<String?> token() async => 'fcm-test-token-0123456789abcdef';
  @override
  Stream<String> get tokenRefresh => const Stream.empty();
  @override
  Stream<PushMessage> get foreground => _foreground.stream;
  @override
  Stream<PushMessage> get opened => _opened.stream;
  @override
  Future<PushMessage?> initialMessage() async => launchedFrom;
  @override
  Future<void> showLocal(PushMessage m) async => shown.add(m);
  @override
  String get platform => 'ANDROID';
}

/// The routes every signed-in app needs (session restore, profile, inbox).
Map<String, FakeHandler> sessionRoutes(Map<String, Object?> user) => {
  'POST /auth/refresh': (_) => (
    200,
    ok({
      'tokens': {'accessToken': 'access-1', 'refreshToken': 'refresh-2'},
    }),
  ),
  'GET /auth/me': (_) => (200, ok(user)),
  'GET /notifications': (_) => (200, ok({'items': [], 'unread': 0})),
};
