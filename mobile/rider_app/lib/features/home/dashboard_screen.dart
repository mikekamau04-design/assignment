import 'dart:async';

import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/location_reporter.dart';
import '../../data/models.dart';
import '../../data/rider.dart';

/// Online/offline, delivery requests, the current delivery and today's earnings.
class DashboardScreen extends ConsumerWidget {
  const DashboardScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final rider = ref.watch(riderProvider);
    final user = ref.watch(currentUserProvider);
    final unread = ref.watch(unreadCountProvider);
    return Scaffold(
      appBar: AppBar(
        title: Text(user == null ? 'AfriCart Rider' : 'Hi, ${user.fullName.split(' ').first}'),
        actions: [
          IconButton(
            tooltip: 'Notifications',
            onPressed: () => context.push('/notifications'),
            icon: Badge(isLabelVisible: unread > 0, label: Text('$unread'), child: const Icon(Icons.notifications_none_rounded)),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () async {
          ref.invalidate(riderProvider);
          ref.invalidate(offerProvider);
          ref.invalidate(currentDeliveryProvider);
          ref.invalidate(walletProvider);
        },
        child: AsyncView(
          value: rider,
          onRetry: () => ref.invalidate(riderProvider),
          data: (r) => ListView(
            padding: const EdgeInsets.all(16),
            children: [
              _StatusBanner(rider: r),
              const PushPrompt(why: 'Delivery requests ring even when the app is closed or the phone is locked.'),
              _OnlineCard(rider: r),
              Gap.m,
              if (r.onDelivery) const _CurrentDelivery() else if (r.isOnline) const _Requests(),
              Gap.m,
              const _Numbers(),
            ],
          ),
        ),
      ),
    );
  }
}

class _StatusBanner extends StatelessWidget {
  const _StatusBanner({required this.rider});
  final RiderProfile rider;

  @override
  Widget build(BuildContext context) {
    final (bg, fg, icon, title, body, action) = switch (rider) {
      RiderProfile(status: 'PENDING_VERIFICATION') => (
        AfriCartColors.warnBg,
        AfriCartColors.warn,
        Icons.hourglass_top_rounded,
        'Your documents are being checked',
        'You can go online once AfriCart has verified you. We will notify you.',
        null as (String, String)?,
      ),
      RiderProfile(rejected: true) => (
        AfriCartColors.badBg,
        AfriCartColors.bad,
        Icons.error_outline_rounded,
        'Your application was not approved',
        rider.rejectionReason!,
        ('Send new documents', '/documents'),
      ),
      RiderProfile(status: 'SUSPENDED') => (
        AfriCartColors.badBg,
        AfriCartColors.bad,
        Icons.block_rounded,
        'Your rider account is suspended',
        'You cannot receive deliveries. You can still withdraw what you have earned. Contact AfriCart support.',
        null,
      ),
      RiderProfile(status: 'INACTIVE') => (
        AfriCartColors.badBg,
        AfriCartColors.bad,
        Icons.pause_circle_outline_rounded,
        'Your rider account is not active',
        'Contact AfriCart support to reactivate it.',
        null,
      ),
      _ => (null, null, null, null, null, null),
    };
    if (bg == null) return const SizedBox.shrink();
    return Card(
      color: bg,
      margin: const EdgeInsets.only(bottom: 12),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(icon, color: fg),
            Gap.m,
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title!,
                    style: TextStyle(color: fg, fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 4),
                  Text(body!),
                  if (action != null) TextButton(onPressed: () => context.push(action.$2), child: Text(action.$1)),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _OnlineCard extends ConsumerStatefulWidget {
  const _OnlineCard({required this.rider});
  final RiderProfile rider;

  @override
  ConsumerState<_OnlineCard> createState() => _OnlineCardState();
}

class _OnlineCardState extends ConsumerState<_OnlineCard> {
  bool _busy = false;

  Future<void> _toggle(bool online) async {
    final rider = ref.read(riderProvider.notifier);
    if (online) {
      // Explain BEFORE the phone asks (spec Section 32), and only when it would ask.
      if (!await ref.read(positionSourceProvider).hasPermission()) {
        if (!mounted) return;
        final go = await explainLocation(
          context,
          title: 'Share your location while online',
          message:
              'While you are online, AfriCart uses your location to offer you deliveries nearby, and shows it '
              'to a customer only during their own delivery. Go offline at any time to stop sharing.',
        );
        if (!go) return;
      }
    } else if (!await confirm(
      context,
      title: 'Go offline?',
      message: 'You will stop receiving delivery requests and your location will no longer be shared.',
      confirmLabel: 'Go offline',
    )) {
      return;
    }
    setState(() => _busy = true);
    try {
      online ? await rider.goOnline() : await rider.goOffline();
      if (mounted) showMessage(context, online ? 'You are online.' : 'You are offline. Your location is no longer shared.');
    } on LocationUnavailable catch (e) {
      if (mounted) showMessage(context, e.message);
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final r = widget.rider;
    final sharing = ref.watch(locationReporterProvider);
    final t = Theme.of(context).textTheme;
    return Card(
      color: r.isOnline ? AfriCartColors.brand : null,
      child: Column(
        children: [
          SwitchListTile(
            value: r.isOnline,
            // On a delivery the rider stays online until it is finished (API rule).
            onChanged: !r.verified || _busy || r.onDelivery ? null : _toggle,
            secondary: Icon(
              r.isOnline ? Icons.wifi_tethering_rounded : Icons.wifi_tethering_off_rounded,
              color: r.isOnline ? Colors.white : AfriCartColors.neutral,
            ),
            title: Text(
              r.onDelivery ? 'On a delivery' : (r.isOnline ? 'You are online' : 'You are offline'),
              style: t.titleMedium?.copyWith(fontWeight: FontWeight.w800, color: r.isOnline ? Colors.white : null),
            ),
            subtitle: Text(
              !r.verified
                  ? 'You can go online once you are verified.'
                  : r.onDelivery
                  ? 'Finish this delivery to go offline.'
                  : r.isOnline
                  ? 'Waiting for delivery requests near you.'
                  : 'Go online to receive delivery requests.',
              style: TextStyle(color: r.isOnline ? Colors.white70 : null),
            ),
          ),
          if (r.isOnline && sharing.problem != null)
            ListTile(
              tileColor: AfriCartColors.warnBg,
              leading: const Icon(Icons.location_off_rounded, color: AfriCartColors.warn),
              title: Text(sharing.problem!),
              onTap: () async {
                await ref.read(positionSourceProvider).current().then((_) => null, onError: (_) => null);
                ref.read(locationReporterProvider.notifier).retry();
              },
            )
          else if (r.isOnline && sharing.active)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
              child: Row(
                children: [
                  const Icon(Icons.my_location_rounded, size: 16, color: Colors.white70),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      'Sharing your location every ${sharing.everySeconds} s'
                      '${sharing.lastSentAt == null ? '' : ' · last sent ${formatTime(sharing.lastSentAt!)}'}',
                      style: t.bodySmall?.copyWith(color: Colors.white70),
                    ),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

/// While online and free: the request waiting for an answer, or a waiting note.
class _Requests extends ConsumerWidget {
  const _Requests();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final offer = ref.watch(offerProvider);
    final o = offer.value;
    if (o != null) return OfferCard(offer: o);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(20),
        child: Column(
          children: [
            const Icon(Icons.radar_rounded, size: 40, color: AfriCartColors.brand),
            Gap.s,
            Text('Looking for deliveries near you', style: Theme.of(context).textTheme.titleMedium),
            Gap.s,
            const Text('Keep the app open. A request appears here, and you have a short time to accept it.', textAlign: TextAlign.center),
          ],
        ),
      ),
    );
  }
}

/// A delivery request: what it pays, how far, where from and to which area. The
/// customer's address is not shown until everything is collected.
class OfferCard extends ConsumerStatefulWidget {
  const OfferCard({super.key, required this.offer});
  final DeliveryOffer offer;

  @override
  ConsumerState<OfferCard> createState() => _OfferCardState();
}

class _OfferCardState extends ConsumerState<OfferCard> {
  Timer? _tick;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _tick = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted) return;
      setState(() {});
      if (_left == Duration.zero) {
        _tick?.cancel();
        ref.invalidate(offerProvider); // expired: it has gone to another rider
      }
    });
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  Duration get _left {
    final d = widget.offer.expiresAt.difference(DateTime.now());
    return d.isNegative ? Duration.zero : d;
  }

  Future<void> _accept() async {
    setState(() => _busy = true);
    try {
      final msg = await ref.read(deliveryActionsProvider).accept(widget.offer.offerId);
      if (!mounted) return;
      showMessage(context, msg ?? 'Delivery accepted.');
      unawaited(context.push('/delivery'));
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _decline() async {
    setState(() => _busy = true);
    try {
      await ref.read(deliveryActionsProvider).decline(widget.offer.offerId);
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final o = widget.offer;
    final t = Theme.of(context).textTheme;
    final secs = _left.inSeconds;
    return Card(
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: const BorderSide(color: AfriCartColors.accent, width: 2),
      ),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Icon(Icons.notifications_active_rounded, color: AfriCartColors.accent),
                Gap.s,
                Expanded(
                  child: Text('New delivery request', style: t.titleMedium?.copyWith(fontWeight: FontWeight.w800)),
                ),
                Text(
                  '$secs s',
                  style: t.titleMedium?.copyWith(color: secs <= 10 ? AfriCartColors.bad : null, fontWeight: FontWeight.w700),
                ),
              ],
            ),
            Gap.s,
            Text(
              formatKes(o.earningCents),
              style: t.headlineMedium?.copyWith(fontWeight: FontWeight.w800, color: AfriCartColors.good),
            ),
            Text(
              '${formatDistance(o.routeKm)} trip'
              '${o.distanceToFirstPickupKm == null ? '' : ' · first shop ${formatDistance(o.distanceToFirstPickupKm!)} away'}',
            ),
            const Divider(height: 24),
            for (final (i, shop) in o.pickups.indexed)
              _Leg(icon: Icons.storefront_rounded, text: shop, label: o.pickups.length > 1 ? 'Pickup ${i + 1}' : 'Pickup'),
            _Leg(icon: Icons.place_rounded, text: o.dropoffArea, label: 'Deliver to'),
            Gap.m,
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(onPressed: _busy ? null : _decline, child: const Text('Decline')),
                ),
                Gap.m,
                Expanded(
                  flex: 2,
                  child: PrimaryButton(label: 'Accept', busy: _busy, onPressed: secs == 0 ? null : _accept),
                ),
              ],
            ),
            Gap.s,
            Text(o.orderNumber, style: t.bodySmall),
          ],
        ),
      ),
    );
  }
}

class _Leg extends StatelessWidget {
  const _Leg({required this.icon, required this.text, required this.label});
  final IconData icon;
  final String text;
  final String label;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 4),
    child: Row(
      children: [
        Icon(icon, size: 20, color: AfriCartColors.brand),
        Gap.s,
        SizedBox(width: 80, child: Text(label, style: Theme.of(context).textTheme.bodySmall)),
        Expanded(
          child: Text(text, style: const TextStyle(fontWeight: FontWeight.w600)),
        ),
      ],
    ),
  );
}

class _CurrentDelivery extends ConsumerWidget {
  const _CurrentDelivery();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    ref.watch(followDeliveryProvider);
    return AsyncView(
      value: ref.watch(currentDeliveryProvider),
      onRetry: () => ref.invalidate(currentDeliveryProvider),
      isEmpty: (d) => d == null,
      empty: const SizedBox.shrink(),
      data: (d) {
        final next = d!.nextPickup;
        return Card(
          child: ListTile(
            contentPadding: const EdgeInsets.all(16),
            leading: const Icon(Icons.two_wheeler_rounded, size: 36, color: AfriCartColors.brand),
            title: Text(deliveryStatusText[d.status] ?? humanize(d.status), style: const TextStyle(fontWeight: FontWeight.w800)),
            subtitle: Text(
              [d.orderNumber, if (next != null) 'Next: ${next.shopName}' else 'Next: the customer', formatKes(d.earningCents)].join('\n'),
            ),
            isThreeLine: true,
            trailing: const Icon(Icons.chevron_right_rounded),
            onTap: () => context.push('/delivery'),
          ),
        );
      },
    );
  }
}

class _Numbers extends ConsumerWidget {
  const _Numbers();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final wallet = ref.watch(walletProvider).value;
    final rating = ref.watch(riderProvider).value?.rating;
    Widget tile(String label, String value, IconData icon, String to) => Expanded(
      child: Card(
        child: InkWell(
          borderRadius: BorderRadius.circular(12),
          onTap: () => context.go(to),
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(icon, size: 20, color: AfriCartColors.brand),
                const SizedBox(height: 6),
                Text(value, style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
                Text(label, style: Theme.of(context).textTheme.bodySmall),
              ],
            ),
          ),
        ),
      ),
    );
    return Row(
      children: [
        tile('Earned today', wallet == null ? '–' : formatKes(wallet.todayCents), Icons.payments_outlined, '/earnings'),
        Gap.s,
        tile(
          'Rating',
          rating == null || rating.count == 0 ? 'New' : rating.average.toStringAsFixed(1),
          Icons.star_outline_rounded,
          '/account',
        ),
      ],
    );
  }
}
