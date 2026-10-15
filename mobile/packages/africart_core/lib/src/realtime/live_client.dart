import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;

import '../api/api_client.dart';
import '../auth/auth_controller.dart';
import '../models/account.dart';
import '../models/json.dart';

/// A status change of an order, one shop's part, or the delivery (`order:status`).
class OrderStatusEvent {
  const OrderStatusEvent({required this.orderId, required this.scope, required this.to, this.from});
  factory OrderStatusEvent.fromJson(Json j) =>
      OrderStatusEvent(orderId: '${j['orderId']}', scope: '${j['scope']}', from: asStringOrNull(j['from']), to: '${j['to']}');
  final String orderId;
  final String scope;
  final String? from;
  final String to;
}

/// The rider's latest reported position (`rider:location`).
class RiderLocationEvent {
  const RiderLocationEvent({required this.orderId, required this.point, required this.at});
  factory RiderLocationEvent.fromJson(Json j) => RiderLocationEvent(
    orderId: '${j['orderId']}',
    point: GeoPoint(asDoubleOrNull(j['lat']) ?? 0, asDoubleOrNull(j['lng']) ?? 0),
    at: asDate(j['recordedAt']) ?? DateTime.now(),
  );
  final String orderId;
  final GeoPoint point;
  final DateTime at;
}

/// A support message or status change in one of my conversations (`support:message`, `support:status`).
class SupportEvent {
  const SupportEvent({required this.conversationId, this.status});
  factory SupportEvent.fromJson(Json j) => SupportEvent(conversationId: '${j['conversationId']}', status: asStringOrNull(j['status']));
  final String conversationId;
  final String? status;
}

/// A new message in a delivery chat (`delivery:message`, UPDATE-11).
class DeliveryMessageEvent {
  const DeliveryMessageEvent({required this.orderId, required this.deliveryId});
  factory DeliveryMessageEvent.fromJson(Json j) => DeliveryMessageEvent(orderId: '${j['orderId']}', deliveryId: '${j['deliveryId']}');
  final String orderId;
  final String deliveryId;
}

/// The live connection (Socket.IO, WebSocket only). The server decides who may
/// watch which order; the app only asks. Events arrive only for orders on screen,
/// which keeps battery and data use low (spec Section 36).
class LiveClient {
  LiveClient(this._api);

  final ApiClient _api;
  io.Socket? _socket;
  final _notifications = StreamController<AppNotification>.broadcast();
  final _orderStatus = StreamController<OrderStatusEvent>.broadcast();
  final _riderLocation = StreamController<RiderLocationEvent>.broadcast();
  final _support = StreamController<SupportEvent>.broadcast();
  final _deliveryMessages = StreamController<DeliveryMessageEvent>.broadcast();
  final _connected = StreamController<bool>.broadcast();
  final Set<String> _watching = {};
  int _authRetries = 0;

  Stream<AppNotification> get notifications => _notifications.stream;
  Stream<OrderStatusEvent> get orderStatus => _orderStatus.stream;
  Stream<RiderLocationEvent> get riderLocation => _riderLocation.stream;
  Stream<SupportEvent> get support => _support.stream;
  Stream<DeliveryMessageEvent> get deliveryMessages => _deliveryMessages.stream;
  Stream<bool> get connectionChanges => _connected.stream;
  bool get isConnected => _socket?.connected ?? false;

  void connect() {
    if (_socket != null) return;
    final s = io.io(
      _api.config.apiBaseUrl,
      io.OptionBuilder()
          .setPath('/socket.io')
          .setTransports(['websocket'])
          .setAuth({'token': _api.accessToken})
          .disableAutoConnect()
          .enableReconnection()
          .setReconnectionDelayMax(15000)
          .build(),
    );
    s.onConnect((_) {
      _authRetries = 0;
      _connected.add(true);
      for (final id in _watching) {
        s.emitWithAck('subscribe', {'orderId': id}, ack: (_) {});
      }
    });
    s.onDisconnect((_) => _connected.add(false));
    s.onConnectError((err) async {
      // A refused or expired token: refresh it once, then try again with the new one.
      // (The server refuses a handshake for good, so without this the app would stay offline.)
      final authProblem = '$err'.contains('TOKEN_EXPIRED') || '$err'.contains('UNAUTHENTICATED');
      if (authProblem && _authRetries < 2 && await _api.refresh()) {
        _authRetries++;
        s.auth = {'token': _api.accessToken};
        s.connect();
      }
    });
    s.onReconnectAttempt((_) => s.auth = {'token': _api.accessToken});
    s.on('notification:new', (d) => _notifications.add(AppNotification.fromJson(asJson(d))));
    s.on('order:status', (d) => _orderStatus.add(OrderStatusEvent.fromJson(asJson(d))));
    s.on('rider:location', (d) => _riderLocation.add(RiderLocationEvent.fromJson(asJson(d))));
    s.on('support:message', (d) => _support.add(SupportEvent.fromJson(asJson(d))));
    s.on('support:status', (d) => _support.add(SupportEvent.fromJson(asJson(d))));
    s.on('delivery:message', (d) => _deliveryMessages.add(DeliveryMessageEvent.fromJson(asJson(d))));
    s.on('session:ended', (_) => s.disconnect());
    _socket = s..connect();
  }

  /// Starts receiving live events for one order (only allowed for the people involved).
  void watchOrder(String orderId) {
    _watching.add(orderId);
    if (isConnected) _socket!.emitWithAck('subscribe', {'orderId': orderId}, ack: (_) {});
  }

  void unwatchOrder(String orderId) {
    _watching.remove(orderId);
    if (isConnected) _socket!.emitWithAck('unsubscribe', {'orderId': orderId}, ack: (_) {});
  }

  void disconnect() {
    _socket?.dispose();
    _socket = null;
    _watching.clear();
  }

  void dispose() {
    disconnect();
    _notifications.close();
    _orderStatus.close();
    _riderLocation.close();
    _support.close();
    _connected.close();
  }
}

/// Connected while someone is signed in; closed on sign-out.
final liveClientProvider = Provider<LiveClient>((ref) {
  final live = LiveClient(ref.watch(apiClientProvider));
  ref.onDispose(live.dispose);
  ref.listen<AuthState>(authProvider, (_, next) {
    if (next is SignedIn) {
      live.connect();
    } else {
      live.disconnect();
    }
  }, fireImmediately: true);
  return live;
});
