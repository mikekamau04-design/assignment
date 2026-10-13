import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../auth/auth_controller.dart';
import '../models/json.dart';
import '../realtime/live_client.dart';

/// Vendor and rider wallets: earnings are credited on delivery, and withdrawn to
/// the registered M-Pesa number. Customers have no wallet.
class WalletEntry {
  const WalletEntry({
    required this.direction,
    required this.amountCents,
    required this.type,
    required this.createdAt,
    this.orderNumber,
    this.description,
  });
  factory WalletEntry.fromJson(Json j) => WalletEntry(
    direction: '${j['direction']}',
    amountCents: asInt(j['amountCents']),
    type: '${j['type']}',
    orderNumber: asStringOrNull(j['orderNumber']),
    description: asStringOrNull(j['description']),
    createdAt: asDate(j['createdAt']) ?? DateTime.now(),
  );
  final String direction;
  final int amountCents;
  final String type;
  final String? orderNumber;
  final String? description;
  final DateTime createdAt;

  bool get isCredit => direction == 'CREDIT';
}

class Wallet {
  const Wallet({
    required this.balanceCents,
    required this.pendingWithdrawalsCents,
    required this.availableCents,
    required this.minimumWithdrawalCents,
    required this.todayCents,
    required this.last7DaysCents,
    required this.allTimeCents,
    required this.entries,
  });
  factory Wallet.fromJson(Object? json) {
    final j = asJson(json);
    final e = asJson(j['earnings']);
    return Wallet(
      balanceCents: asInt(j['balanceCents']),
      pendingWithdrawalsCents: asInt(j['pendingWithdrawalsCents']),
      availableCents: asInt(j['availableCents']),
      minimumWithdrawalCents: asInt(j['minimumWithdrawalCents'], 10000),
      todayCents: asInt(e['todayCents']),
      last7DaysCents: asInt(e['last7DaysCents']),
      allTimeCents: asInt(e['allTimeCents']),
      entries: asJsonList(j['entries']).map(WalletEntry.fromJson).toList(),
    );
  }
  final int balanceCents;
  final int pendingWithdrawalsCents;
  final int availableCents;
  final int minimumWithdrawalCents;
  final int todayCents;
  final int last7DaysCents;
  final int allTimeCents;
  final List<WalletEntry> entries;
}

class Withdrawal {
  const Withdrawal({
    required this.id,
    required this.amountCents,
    required this.status,
    required this.requestedAt,
    this.phone,
    this.reference,
    this.failureReason,
  });
  factory Withdrawal.fromJson(Json j) => Withdrawal(
    id: '${j['id']}',
    amountCents: asInt(j['amountCents']),
    status: '${j['status']}',
    phone: asStringOrNull(j['phone']),
    reference: asStringOrNull(j['reference']),
    failureReason: asStringOrNull(j['failureReason']),
    requestedAt: asDate(j['requestedAt']) ?? DateTime.now(),
  );
  final String id;
  final int amountCents;
  final String status;
  final String? phone;
  final String? reference;
  final String? failureReason;
  final DateTime requestedAt;
}

/// The wallet, reloaded when an earning or a withdrawal update arrives live.
final walletProvider = FutureProvider.autoDispose<Wallet>((ref) async {
  final sub = ref.watch(liveClientProvider).notifications.listen((n) {
    if (n.type.contains('EARNING') || n.type.contains('WITHDRAWAL') || n.type == 'DELIVERY_COMPLETED') ref.invalidateSelf();
  });
  ref.onDispose(sub.cancel);
  return Wallet.fromJson((await ref.watch(apiClientProvider).get('/wallets/me', query: {'limit': 50})).data);
});

final withdrawalsProvider = FutureProvider.autoDispose<List<Withdrawal>>((ref) async {
  final res = await ref.watch(apiClientProvider).get('/wallets/me/withdrawals', query: {'limit': 50});
  return res.list.map(Withdrawal.fromJson).toList();
});

/// Withdraws to the registered M-Pesa number (whole shillings only).
Future<String?> withdrawFrom(WidgetRef ref, int amountCents) async {
  final res = await ref.read(apiClientProvider).post('/wallets/me/withdrawals', {'amountCents': amountCents});
  ref.invalidate(walletProvider);
  ref.invalidate(withdrawalsProvider);
  return res.message;
}
