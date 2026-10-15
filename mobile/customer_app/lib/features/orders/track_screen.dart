import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/orders.dart';
import 'order_status.dart';

/// Live rider tracking (spec Sections 36 and 39): position, ETA, rider and vehicle,
/// pickup progress, and the PIN to give the rider only when the order is handed over.
class TrackScreen extends ConsumerWidget {
  const TrackScreen({super.key, required this.orderId});
  final String orderId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tracking = ref.watch(trackingProvider(orderId));
    return Scaffold(
      appBar: AppBar(title: const Text('Track your order')),
      body: AsyncView(
        value: tracking,
        onRetry: () => ref.invalidate(trackingProvider(orderId)),
        data: (t) => ListView(
          padding: EdgeInsets.zero,
          children: [
            SizedBox(height: 280, child: _RiderMap(tracking: t)),
            Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  StatusChip(t.status, label: orderStatusLabel(t.status)),
                  if (t.etaMinutes != null) ...[
                    Gap.s,
                    Text(
                      'About ${t.etaMinutes} min to you',
                      style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700),
                    ),
                    Text('Estimate, updated as the rider moves', style: Theme.of(context).textTheme.bodySmall),
                  ],
                  if (t.rider != null) ...[Gap.m, _RiderCard(rider: t.rider!, orderId: orderId)],
                  if (t.deliveryPin != null) ...[Gap.m, _PinCard(pin: t.deliveryPin!)],
                  const SectionHeader('Pickups'),
                  for (final s in t.stops.where((s) => s.type == 'PICKUP'))
                    ListTile(
                      contentPadding: EdgeInsets.zero,
                      leading: Icon(
                        s.status == 'COMPLETED' ? Icons.check_circle_rounded : Icons.storefront_outlined,
                        color: s.status == 'COMPLETED' ? AfriCartColors.good : null,
                      ),
                      title: Text(s.shopName ?? 'Shop ${s.sequence}'),
                      trailing: StatusChip(s.status),
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// OpenStreetMap: the shops to collect from (numbered), your address, and the rider.
class _RiderMap extends StatelessWidget {
  const _RiderMap({required this.tracking});
  final Tracking tracking;

  @override
  Widget build(BuildContext context) {
    final t = tracking;
    final pickups = t.stops.where((s) => s.type == 'PICKUP' && s.location != null).toList();
    final waiting = pickups.where((s) => s.status != 'COMPLETED' && s.status != 'SKIPPED').map((s) => s.location!).toList();
    final pins = [
      for (final s in pickups)
        MapPin(
          point: s.location!,
          kind: PinKind.pickup,
          badge: '${s.sequence}',
          label: '${s.sequence}. ${s.shopName ?? 'Shop'}${s.status == 'COMPLETED' ? ' (collected)' : ''}',
          color: s.status == 'COMPLETED' ? Colors.grey : null,
        ),
      if (t.dropoff != null) MapPin(point: t.dropoff!, kind: PinKind.dropoff, label: 'Your delivery address'),
      if (t.riderLocation != null)
        MapPin(
          point: t.riderLocation!,
          kind: PinKind.rider,
          label: t.riderSeenAt == null ? 'Your rider' : 'Your rider, seen ${timeAgo(t.riderSeenAt!)}',
        ),
    ];
    return Stack(
      children: [
        Positioned.fill(
          child: OsmMap(
            // Re-frames when the rider first appears; live moves just move the pin.
            key: ValueKey(t.riderLocation == null),
            semanticLabel: 'Map of your delivery',
            pins: pins,
            path: [if (t.riderLocation != null) t.riderLocation!, ...waiting, if (t.dropoff != null) t.dropoff!],
          ),
        ),
        if (t.riderLocation == null)
          Positioned(
            left: 12,
            right: 12,
            top: 12,
            child: Card(
              child: Padding(
                padding: const EdgeInsets.all(10),
                child: Text('The rider’s position appears once they start moving.', style: Theme.of(context).textTheme.bodySmall),
              ),
            ),
          ),
      ],
    );
  }
}

class _RiderCard extends StatelessWidget {
  const _RiderCard({required this.rider, required this.orderId});
  final RiderInfo rider;
  final String orderId;

  @override
  Widget build(BuildContext context) => Card(
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        ListTile(
          leading: CircleAvatar(
            backgroundImage: rider.photoUrl == null ? null : NetworkImage(rider.photoUrl!),
            child: rider.photoUrl == null ? const Icon(Icons.person_rounded) : null,
          ),
          title: Text(rider.name),
          subtitle: Text(
            [
              if (rider.vehicle != null) rider.vehicle!,
              if (rider.plateNumber != null) rider.plateNumber!,
              if (rider.ratingAverage != null && rider.ratingAverage! > 0) '★ ${rider.ratingAverage!.toStringAsFixed(1)}',
            ].join(' · '),
          ),
        ),
        // Masked: AfriCart connects the call; neither of you sees the other's number (UPDATE-11).
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
          child: ContactButtons(
            basePath: '/orders/$orderId',
            callLabel: 'Call the rider',
            onMessage: () => context.push('/order/$orderId/chat'),
          ),
        ),
      ],
    ),
  );
}

class _PinCard extends StatefulWidget {
  const _PinCard({required this.pin});
  final String pin;
  @override
  State<_PinCard> createState() => _PinCardState();
}

class _PinCardState extends State<_PinCard> {
  bool _shown = false;

  @override
  Widget build(BuildContext context) => Card(
    color: AfriCartColors.warnBg,
    child: Padding(
      padding: const EdgeInsets.all(16),
      child: Row(
        children: [
          const Icon(Icons.pin_rounded, color: AfriCartColors.warn),
          Gap.m,
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text('Delivery PIN', style: TextStyle(fontWeight: FontWeight.w700)),
                const Text('Give it to the rider only when you have your items.', style: TextStyle(fontSize: 12)),
                Gap.s,
                Text(_shown ? widget.pin : '• • • •', style: const TextStyle(fontSize: 28, fontWeight: FontWeight.w800, letterSpacing: 8)),
              ],
            ),
          ),
          TextButton(onPressed: () => setState(() => _shown = !_shown), child: Text(_shown ? 'Hide' : 'Show')),
        ],
      ),
    ),
  );
}
