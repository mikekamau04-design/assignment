import 'dart:async';
import 'dart:convert';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/api_exception.dart';
import '../auth/auth_controller.dart';
import '../config.dart';

/// Phone notifications (Firebase Cloud Messaging), so new orders and delivery requests
/// reach people with the app closed. The in-app inbox and live updates work without them.
///
/// Firebase is configured per app by a file that is never in git
/// (`android/app/google-services.json`, `ios/Runner/GoogleService-Info.plist`).
/// Without it, push is simply unavailable and everything else works as before.

/// A notification from the API: its type (e.g. DELIVERY_OFFER) and data (deliveryId, orderId…).
class PushMessage {
  const PushMessage({required this.type, this.title, this.body, this.data = const {}});
  final String type;
  final String? title;
  final String? body;
  final Map<String, String> data;

  factory PushMessage.fromData(Map<String, dynamic> data, {String? title, String? body}) =>
      PushMessage(type: '${data['type'] ?? ''}', title: title, body: body, data: data.map((k, v) => MapEntry(k, '$v')));

  String encode() => jsonEncode({'title': title, 'body': body, 'data': data});

  static PushMessage? decode(String? payload) {
    if (payload == null || payload.isEmpty) return null;
    try {
      final j = jsonDecode(payload) as Map<String, dynamic>;
      return PushMessage.fromData((j['data'] as Map).cast<String, dynamic>(), title: j['title'] as String?, body: j['body'] as String?);
    } catch (_) {
      return null;
    }
  }
}

/// Matches the API's push channels (backend: providers/push).
const urgentTypes = {'DELIVERY_OFFER', 'DELIVERY_ASSIGNED', 'DELIVERY_REASSIGNED', 'NEW_ORDER', 'PICKUP_REMINDER'};

enum PushPermission { granted, denied, notAsked }

/// The phone side of push (Firebase and local notifications). Replaced in tests.
abstract class PushTransport {
  /// Starts Firebase. False when this build has no Firebase configuration (or on the web).
  Future<bool> start(AppKind app, {required void Function(PushMessage) onLocalTap});
  Future<PushPermission> permission();

  /// Shows the operating system's prompt. Call only after explaining why ([PushPrompt]).
  Future<bool> requestPermission();
  Future<String?> token();
  Stream<String> get tokenRefresh;

  /// Messages that arrive while the app is open (the phone shows nothing by itself then).
  Stream<PushMessage> get foreground;

  /// The person tapped a notification while the app was in the background.
  Stream<PushMessage> get opened;

  /// The notification that started the app, if any.
  Future<PushMessage?> initialMessage();

  /// Shows a notification now (for urgent messages while the app is open).
  Future<void> showLocal(PushMessage m);
  String get platform;
}

class FirebasePushTransport implements PushTransport {
  final _local = FlutterLocalNotificationsPlugin();
  FirebaseMessaging get _fm => FirebaseMessaging.instance;
  AppKind _app = AppKind.customer;

  static const _urgent = 'africart_urgent';
  static const _general = 'africart_general';

  String get _urgentName => switch (_app) {
    AppKind.rider => 'Delivery requests',
    AppKind.vendor => 'New orders',
    AppKind.customer => 'Important updates',
  };

  @override
  String get platform => defaultTargetPlatform == TargetPlatform.iOS ? 'IOS' : 'ANDROID';

  @override
  Future<bool> start(AppKind app, {required void Function(PushMessage) onLocalTap}) async {
    if (kIsWeb) return false; // web builds are for testing only
    _app = app;
    try {
      // Reads google-services.json / GoogleService-Info.plist; throws when the file is missing.
      if (Firebase.apps.isEmpty) await Firebase.initializeApp();
    } catch (e) {
      debugPrint('Push notifications are off: Firebase is not configured in this build ($e)');
      return false;
    }
    await _local.initialize(
      settings: const InitializationSettings(
        android: AndroidInitializationSettings('@mipmap/ic_launcher'),
        iOS: DarwinInitializationSettings(requestAlertPermission: false, requestBadgePermission: false, requestSoundPermission: false),
      ),
      onDidReceiveNotificationResponse: (r) {
        final m = PushMessage.decode(r.payload);
        if (m != null) onLocalTap(m);
      },
    );
    final android = _local.resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>();
    await android?.createNotificationChannel(
      AndroidNotificationChannel(_urgent, _urgentName, description: 'Needs you within minutes. Plays a sound.', importance: Importance.max),
    );
    await android?.createNotificationChannel(
      const AndroidNotificationChannel(_general, 'Updates', description: 'Order progress, payouts and your account.'),
    );
    // iPhone: show banners for messages that arrive while the app is open.
    await _fm.setForegroundNotificationPresentationOptions(alert: false, badge: true, sound: false);
    return true;
  }

  @override
  Future<PushPermission> permission() async {
    final s = await _fm.getNotificationSettings();
    return switch (s.authorizationStatus) {
      AuthorizationStatus.authorized || AuthorizationStatus.provisional => PushPermission.granted,
      AuthorizationStatus.denied || AuthorizationStatus.deniedPermanently => PushPermission.denied,
      AuthorizationStatus.notDetermined => PushPermission.notAsked,
    };
  }

  @override
  Future<bool> requestPermission() async {
    final s = await _fm.requestPermission();
    return s.authorizationStatus == AuthorizationStatus.authorized || s.authorizationStatus == AuthorizationStatus.provisional;
  }

  @override
  Future<String?> token() => _fm.getToken();

  @override
  Stream<String> get tokenRefresh => _fm.onTokenRefresh;

  PushMessage _from(RemoteMessage m) => PushMessage.fromData(m.data, title: m.notification?.title, body: m.notification?.body);

  @override
  Stream<PushMessage> get foreground => FirebaseMessaging.onMessage.map(_from);

  @override
  Stream<PushMessage> get opened => FirebaseMessaging.onMessageOpenedApp.map(_from);

  @override
  Future<PushMessage?> initialMessage() async {
    final m = await _fm.getInitialMessage();
    return m == null ? null : _from(m);
  }

  @override
  Future<void> showLocal(PushMessage m) => _local.show(
    id: m.hashCode,
    title: m.title,
    body: m.body,
    payload: m.encode(),
    notificationDetails: NotificationDetails(
      android: AndroidNotificationDetails(_urgent, _urgentName, importance: Importance.max, priority: Priority.high),
      iOS: const DarwinNotificationDetails(presentSound: true, presentAlert: true),
    ),
  );
}

final pushTransportProvider = Provider<PushTransport>((ref) => FirebasePushTransport());

/// What the app can show about notifications.
enum PushStatus {
  /// Not set up yet, or this build has no Firebase configuration (web, development).
  unavailable,

  /// Firebase works but the person has not been asked: show [PushPrompt].
  needsPermission,

  /// The person said no; they can change it in the phone settings.
  denied,

  /// This phone is registered: notifications arrive with the app closed.
  on,
}

/// Registers this phone for the signed-in account, keeps the registration current,
/// removes it on sign-out, and routes taps on notifications to the app.
class PushController extends Notifier<PushStatus> {
  PushTransport get _t => ref.read(pushTransportProvider);
  bool _started = false;
  String? _registered;
  final _subs = <StreamSubscription<Object?>>[];
  void Function(PushMessage)? _onOpen;
  PushMessage? _pendingOpen;

  @override
  PushStatus build() {
    ref.onDispose(() {
      for (final s in _subs) {
        unawaited(s.cancel());
      }
    });
    ref.read(authProvider.notifier).addBeforeSignOut(forgetDevice);
    ref.listen(authProvider, (_, next) {
      if (next is SignedIn) unawaited(_signedIn());
    }, fireImmediately: true);
    return PushStatus.unavailable;
  }

  /// Each app says where a tapped notification leads (e.g. a delivery request → home).
  set onOpen(void Function(PushMessage) handler) {
    _onOpen = handler;
    final pending = _pendingOpen;
    if (pending != null && ref.read(authProvider) is SignedIn) {
      _pendingOpen = null;
      handler(pending);
    }
  }

  void _open(PushMessage m) {
    if (_onOpen != null && ref.read(authProvider) is SignedIn) {
      _onOpen!(m);
    } else {
      _pendingOpen = m; // delivered once the session is restored and the app is ready
    }
  }

  Future<void> _signedIn() async {
    if (!_started) {
      _started = true;
      final app = ref.read(appConfigProvider).app;
      if (!await _t.start(app, onLocalTap: _open)) return;
      _subs
        ..add(_t.opened.listen(_open))
        ..add(
          _t.foreground.listen((m) {
            // The app is open: live updates already refresh the screens. Urgent ones still ring.
            if (urgentTypes.contains(m.type)) unawaited(_t.showLocal(m));
          }),
        )
        ..add(
          _t.tokenRefresh.listen((token) {
            if (ref.read(authProvider) is SignedIn) unawaited(_register(token));
          }),
        );
      final initial = await _t.initialMessage();
      if (initial != null) _open(initial);
    }
    final pending = _pendingOpen;
    if (pending != null && _onOpen != null) {
      _pendingOpen = null;
      _onOpen!(pending);
    }
    await _refreshStatus();
  }

  Future<void> _refreshStatus() async {
    if (!_started || !ref.mounted) return;
    final p = await _t.permission();
    if (!ref.mounted) return;
    switch (p) {
      case PushPermission.granted:
        final token = await _t.token();
        if (token != null) await _register(token);
      case PushPermission.denied:
        state = PushStatus.denied;
      case PushPermission.notAsked:
        state = PushStatus.needsPermission;
    }
  }

  Future<void> _register(String token) async {
    try {
      await ref.read(apiClientProvider).post('/users/me/device-tokens', {'token': token, 'platform': _t.platform});
      _registered = token;
      if (ref.mounted) state = PushStatus.on;
    } on ApiException catch (e) {
      debugPrint('Could not register for notifications: ${e.message}');
    }
  }

  /// After the explanation: the phone's prompt, then registration.
  Future<bool> enable() async {
    if (!await _t.requestPermission()) {
      state = PushStatus.denied;
      return false;
    }
    await _refreshStatus();
    return state == PushStatus.on;
  }

  /// Before signing out: this phone stops receiving the account's notifications.
  Future<void> forgetDevice() async {
    if (!ref.mounted) return;
    final token = _registered;
    if (token == null) return;
    _registered = null;
    try {
      await ref.read(apiClientProvider).delete('/users/me/device-tokens', {'token': token});
    } on ApiException {
      // Offline: the next account to sign in on this phone takes the token over anyway.
    }
    state = PushStatus.unavailable;
  }
}

final pushProvider = NotifierProvider<PushController, PushStatus>(PushController.new);
