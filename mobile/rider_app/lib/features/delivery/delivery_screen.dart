import 'dart:async';

import 'package:africart_core/africart_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../data/location_reporter.dart';
import '../../data/models.dart';
import '../../data/rider.dart';

/// The current delivery, step by step: each shop (arrive, collect with the shop's code),
/// then the customer (whose address appears only now), and the customer's PIN.
class DeliveryScreen extends ConsumerWidget {
  const DeliveryScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    ref.watch(followDeliveryProvider); // live: a shop marking the order ready updates this page
    final delivery = ref.watch(currentDeliveryProvider);
    final d = delivery.value;
    return Scaffold(
      appBar: AppBar(
        title: Text(d?.orderNumber ?? 'Delivery'),
        actions: [if (d != null) _MoreMenu(delivery: d)],
      ),
      body: RefreshIndicator(
        onRefresh: () async => ref.invalidate(currentDeliveryProvider),
        child: AsyncView(
          value: delivery,
          onRetry: () => ref.invalidate(currentDeliveryProvider),
          isEmpty: (d) => d == null,
          empty: EmptyView(
            icon: Icons.check_circle_outline_rounded,
            title: 'No delivery in progress',
            message: 'Accepted deliveries appear here.',
            action: FilledButton(onPressed: () => context.go('/home'), child: const Text('Back to home')),
          ),
          // Extra space at the end, so the next step's button can scroll clear of messages at the bottom.
          data: (d) => ListView(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 96),
            children: [
              _Summary(delivery: d!),
              Gap.m,
              for (final s in d.pickups) _PickupCard(delivery: d, stop: s),
              if (d.dropoff != null) _DropoffCard(delivery: d, stop: d.dropoff!),
              Gap.m,
              _RouteMap(delivery: d),
            ],
          ),
        ),
      ),
    );
  }
}

class _Summary extends StatelessWidget {
  const _Summary({required this.delivery});
  final Delivery delivery;

  @override
  Widget build(BuildContext context) {
    final d = delivery;
    final collected = d.pickups.where((s) => s.done).length;
    return Card(
      color: AfriCartColors.brand,
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    deliveryStatusText[d.status] ?? humanize(d.status),
                    style: Theme.of(context).textTheme.titleMedium?.copyWith(color: Colors.white, fontWeight: FontWeight.w800),
                  ),
                  Text(
                    'Collected $collected of ${d.pickups.length} · ${formatDistance(d.routeKm)} trip',
                    style: const TextStyle(color: Colors.white70),
                  ),
                ],
              ),
            ),
            Column(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                Text(
                  formatKes(d.earningCents),
                  style: Theme.of(context).textTheme.titleLarge?.copyWith(color: Colors.white, fontWeight: FontWeight.w800),
                ),
                const Text('you earn', style: TextStyle(color: Colors.white70)),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// Runs one step, shows the API's message or error, and keeps the button busy meanwhile.
mixin _Step<T extends ConsumerStatefulWidget> on ConsumerState<T> {
  bool busy = false;

  /// [quiet]: the caller shows its own result (no message at the bottom).
  Future<bool> run(Future<String?> Function(DeliveryActions a) step, {String? done, bool quiet = false}) async {
    setState(() => busy = true);
    try {
      final msg = await step(ref.read(deliveryActionsProvider));
      if (!quiet && mounted && (msg ?? done) != null) showMessage(context, (msg ?? done)!);
      return true;
    } catch (e) {
      if (mounted) showError(context, e);
      return false;
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }
}

/// Directions to a stop. On a phone, a geo: link opens the rider's own maps app (OsmAnd,
/// Organic Maps, or any other); on the web, OpenStreetMap's directions page.
Future<void> _navigate(GeoPoint to, String vehicleType) async {
  final ll = '${to.lat},${to.lng}';
  if (!kIsWeb && await launchUrl(Uri.parse('geo:$ll?q=$ll'), mode: LaunchMode.externalApplication)) return;
  final engine = vehicleType == 'BICYCLE' ? 'fossgis_osrm_bike' : 'fossgis_osrm_car';
  await launchUrl(
    Uri.parse('https://www.openstreetmap.org/directions?engine=$engine&route=%3B$ll#map=16/${to.lat}/${to.lng}'),
    mode: LaunchMode.externalApplication,
  );
}

/// The trip on an OpenStreetMap map: shops to collect from (numbered, grey once collected),
/// the customer's drop-off, and where you are, with the route still to go.
class _RouteMap extends ConsumerWidget {
  const _RouteMap({required this.delivery});
  final Delivery delivery;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final d = delivery;
    final me = ref.watch(locationReporterProvider.select((s) => s.lastPoint));
    final vehicle = ref.watch(riderProvider).value?.vehicle.type ?? 'MOTORBIKE';
    final stops = [...d.pickups, if (d.dropoff != null) d.dropoff!].where((s) => s.location != null).toList();
    if (stops.isEmpty) return const SizedBox.shrink();
    final ahead = stops.where((s) => !s.done).map((s) => s.location!).toList();
    return Card(
      clipBehavior: Clip.antiAlias,
      child: SizedBox(
        height: 240,
        child: OsmMap(
          key: ValueKey(me == null),
          semanticLabel: 'Map of this delivery',
          pins: [
            for (final s in stops)
              MapPin(
                point: s.location!,
                kind: s.type == 'PICKUP' ? PinKind.pickup : PinKind.dropoff,
                badge: '${s.sequence}',
                label: s.type == 'PICKUP'
                    ? '${s.sequence}. Collect from ${s.shopName ?? 'the shop'}${s.done ? ' (collected)' : ''}'
                    : '${s.sequence}. Hand over to ${s.customerName ?? 'the customer'}',
                color: s.done ? Colors.grey : null,
                onTap: () => _navigate(s.location!, vehicle),
              ),
            if (me != null) MapPin(point: me, kind: PinKind.rider, label: 'You'),
          ],
          path: [?me, ...ahead],
        ),
      ),
    );
  }
}

Future<void> _call(String phone) => launchUrl(Uri.parse('tel:$phone'));

/// Directions and call, side by side.
class _Buttons extends StatelessWidget {
  const _Buttons(this.buttons);
  final List<Widget> buttons;

  @override
  Widget build(BuildContext context) => Row(
    children: [
      for (final (i, b) in buttons.indexed) ...[if (i > 0) Gap.s, Expanded(child: b)],
    ],
  );
}

class _PickupCard extends ConsumerStatefulWidget {
  const _PickupCard({required this.delivery, required this.stop});
  final Delivery delivery;
  final RouteStop stop;

  @override
  ConsumerState<_PickupCard> createState() => _PickupCardState();
}

class _PickupCardState extends ConsumerState<_PickupCard> with _Step {
  Future<void> _collect() async {
    final s = widget.stop;
    final code = await askCode(
      context,
      title: 'Pickup code from ${s.shopName}',
      message: 'Check every item, then ask the shop for its 4-digit pickup code.',
    );
    if (code == null) return;
    await run((a) => a.pickedUp(widget.delivery.deliveryId, s.stopId, code));
  }

  @override
  Widget build(BuildContext context) {
    final d = widget.delivery;
    final s = widget.stop;
    final isNext = d.nextPickup?.stopId == s.stopId;
    final vehicle = ref.watch(riderProvider).value?.vehicle.type ?? 'MOTORBIKE';
    final t = Theme.of(context).textTheme;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(
                  s.done ? Icons.check_circle_rounded : Icons.storefront_rounded,
                  color: s.done ? AfriCartColors.good : AfriCartColors.brand,
                ),
                Gap.s,
                Expanded(
                  child: Text(s.shopName ?? 'Shop', style: t.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
                ),
                if (s.done)
                  const StatusChip('ACTIVE', label: 'Collected')
                else
                  StatusChip(s.shopReady ? 'ACTIVE' : 'PENDING', label: s.shopReady ? 'Ready' : 'Being prepared'),
              ],
            ),
            if (s.shopAddress != null) Padding(padding: const EdgeInsets.only(top: 4), child: Text(s.shopAddress!)),
            Gap.s,
            for (final i in s.items) Text('${i.quantity} × ${i.name}', style: t.bodyMedium),
            if (!s.done) ...[
              Gap.s,
              _Buttons([
                if (s.location != null)
                  OutlinedButton.icon(
                    onPressed: () => _navigate(s.location!, vehicle),
                    icon: const Icon(Icons.navigation_outlined),
                    label: const Text('Directions'),
                  ),
                if (s.shopPhone != null)
                  OutlinedButton.icon(
                    onPressed: () => _call(s.shopPhone!),
                    icon: const Icon(Icons.call_outlined),
                    label: const Text('Call shop'),
                  ),
              ]),
            ],
            if (isNext) ...[
              Gap.m,
              if (d.status == 'ASSIGNED')
                PrimaryButton(label: 'Start: head to ${s.shopName}', busy: busy, onPressed: () => run((a) => a.start(d.deliveryId)))
              else if (!s.arrived)
                PrimaryButton(
                  label: 'I have arrived at the shop',
                  busy: busy,
                  onPressed: () => run((a) => a.arrived(d.deliveryId, s.stopId)),
                )
              else ...[
                if (!s.shopReady)
                  const Padding(
                    padding: EdgeInsets.only(bottom: 8),
                    child: Text('The shop has not marked the order ready yet. This page updates when it does.'),
                  ),
                PrimaryButton(label: 'Collect: enter pickup code', busy: busy, onPressed: s.shopReady ? _collect : null),
              ],
            ],
          ],
        ),
      ),
    );
  }
}

class _DropoffCard extends ConsumerStatefulWidget {
  const _DropoffCard({required this.delivery, required this.stop});
  final Delivery delivery;
  final RouteStop stop;

  @override
  ConsumerState<_DropoffCard> createState() => _DropoffCardState();
}

class _DropoffCardState extends ConsumerState<_DropoffCard> with _Step {
  Future<void> _complete() async {
    final pin = await askCode(
      context,
      title: 'Customer’s delivery PIN',
      message:
          'Hand over the order, then ask ${widget.stop.customerName ?? 'the customer'} for the 4-digit PIN shown in their AfriCart app.',
    );
    if (pin == null || !mounted) return;
    // Completing ends the delivery, so this card disappears as soon as the page refreshes:
    // keep hold of the navigator and router to show the result and go home anyway.
    final appContext = Navigator.of(context, rootNavigator: true).context;
    final router = GoRouter.of(context);
    final earned = widget.delivery.earningCents;
    final ok = await run((a) => a.complete(widget.delivery.deliveryId, pin), quiet: true);
    if (!ok || !appContext.mounted) return;
    await showDialog<void>(
      context: appContext,
      builder: (c) => AlertDialog(
        icon: const Icon(Icons.check_circle_rounded, color: AfriCartColors.good, size: 48),
        title: const Text('Delivered. Well done!'),
        content: Text('${formatKes(earned)} will be added to your earnings.'),
        actions: [FilledButton(onPressed: () => Navigator.pop(c), child: const Text('Done'))],
      ),
    );
    router.go('/home');
  }

  @override
  Widget build(BuildContext context) {
    final d = widget.delivery;
    final s = widget.stop;
    final vehicle = ref.watch(riderProvider).value?.vehicle.type ?? 'MOTORBIKE';
    final t = Theme.of(context).textTheme;
    final revealed = s.address != null || s.location != null;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Icon(Icons.place_rounded, color: AfriCartColors.brand),
                Gap.s,
                Expanded(
                  child: Text(
                    revealed ? 'Deliver to ${s.customerName ?? 'the customer'}' : 'Customer',
                    style: t.titleMedium?.copyWith(fontWeight: FontWeight.w700),
                  ),
                ),
              ],
            ),
            if (s.area != null) Text(s.area!),
            if (!revealed)
              const Padding(
                padding: EdgeInsets.only(top: 8),
                child: Text('The customer’s address and phone appear once you have collected everything.'),
              )
            else ...[
              if (s.address != null)
                Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Text(s.address!, style: const TextStyle(fontWeight: FontWeight.w600)),
                ),
              if (s.instructions != null) Padding(padding: const EdgeInsets.only(top: 4), child: Text('Note: ${s.instructions}')),
              Gap.s,
              _Buttons([
                if (s.location != null)
                  OutlinedButton.icon(
                    onPressed: () => _navigate(s.location!, vehicle),
                    icon: const Icon(Icons.navigation_outlined),
                    label: const Text('Directions'),
                  ),
              ]),
              // Masked: AfriCart connects the call, and the customer's number is never shown (UPDATE-11).
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: ContactButtons(
                  basePath: '/deliveries/${d.deliveryId}',
                  callLabel: 'Call the customer',
                  onMessage: () => context.push('/delivery/chat/${d.deliveryId}'),
                ),
              ),
              Gap.m,
              if (d.status == 'ALL_COLLECTED')
                PrimaryButton(label: 'Start the delivery to the customer', busy: busy, onPressed: () => run((a) => a.depart(d.deliveryId)))
              else if (d.outForDelivery) ...[
                if (!s.arrived) ...[
                  OutlinedButton(
                    onPressed: busy
                        ? null
                        : () => run((a) => a.arrived(d.deliveryId, s.stopId), done: 'The customer has been told you are here.'),
                    child: const Text('I have arrived (tell the customer)'),
                  ),
                  Gap.s,
                ],
                PrimaryButton(label: 'Hand over: enter customer’s PIN', busy: busy, onPressed: _complete),
              ],
            ],
          ],
        ),
      ),
    );
  }
}

/// Hand back (before the first shop) or report that the hand-over failed (on the way to the customer).
class _MoreMenu extends ConsumerWidget {
  const _MoreMenu({required this.delivery});
  final Delivery delivery;

  Future<void> _withReason(BuildContext context, WidgetRef ref, {required bool handBack}) async {
    final reason = await askReason(
      context,
      title: handBack ? 'Hand back this delivery?' : 'Could not deliver?',
      message: handBack
          ? 'It will be offered to another rider. Handing back often affects which requests you receive.'
          : 'Tell us what happened (for example: customer not reachable after several calls). AfriCart support takes it from here.',
      confirmLabel: handBack ? 'Hand back' : 'Report',
    );
    if (reason == null || !context.mounted) return;
    // The delivery ends, so this menu disappears when the page refreshes: keep what we need.
    final messenger = ScaffoldMessenger.of(context);
    final router = GoRouter.of(context);
    try {
      final a = ref.read(deliveryActionsProvider);
      final msg = handBack ? await a.handBack(delivery.deliveryId, reason) : await a.fail(delivery.deliveryId, reason);
      messenger
        ..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(msg ?? 'Done.')));
      router.go('/home');
    } catch (e) {
      if (context.mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (!delivery.canHandBack && !delivery.outForDelivery) return const SizedBox.shrink();
    return PopupMenuButton<bool>(
      tooltip: 'More',
      onSelected: (handBack) => _withReason(context, ref, handBack: handBack),
      itemBuilder: (_) => [
        if (delivery.canHandBack) const PopupMenuItem(value: true, child: Text('Hand back this delivery')),
        if (delivery.outForDelivery) const PopupMenuItem(value: false, child: Text('Could not deliver')),
      ],
    );
  }
}

/// Asks for a 4-digit code (shop pickup code or customer PIN). Returns null if cancelled.
Future<String?> askCode(BuildContext context, {required String title, required String message}) => showDialog<String>(
  context: context,
  builder: (c) => _CodeDialog(title: title, message: message),
);

class _CodeDialog extends StatefulWidget {
  const _CodeDialog({required this.title, required this.message});
  final String title;
  final String message;

  @override
  State<_CodeDialog> createState() => _CodeDialogState();
}

class _CodeDialogState extends State<_CodeDialog> {
  final _code = TextEditingController();

  @override
  void dispose() {
    _code.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final valid = RegExp(r'^\d{4}$').hasMatch(_code.text);
    return AlertDialog(
      title: Text(widget.title),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(widget.message),
          Gap.m,
          TextField(
            controller: _code,
            autofocus: true,
            maxLength: 4,
            keyboardType: TextInputType.number,
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.headlineMedium?.copyWith(letterSpacing: 12),
            inputFormatters: [FilteringTextInputFormatter.digitsOnly],
            decoration: const InputDecoration(labelText: '4-digit code', counterText: ''),
            onChanged: (_) => setState(() {}),
            onSubmitted: (v) {
              if (valid) Navigator.pop(context, v);
            },
          ),
        ],
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(
          style: FilledButton.styleFrom(minimumSize: const Size(0, 44)),
          onPressed: valid ? () => Navigator.pop(context, _code.text) : null,
          child: const Text('Confirm'),
        ),
      ],
    );
  }
}

/// Asks for a reason of at least 5 characters (the API's rule). Returns null if cancelled.
Future<String?> askReason(BuildContext context, {required String title, required String message, required String confirmLabel}) =>
    showDialog<String>(
      context: context,
      builder: (c) => _ReasonDialog(title: title, message: message, confirmLabel: confirmLabel),
    );

class _ReasonDialog extends StatefulWidget {
  const _ReasonDialog({required this.title, required this.message, required this.confirmLabel});
  final String title;
  final String message;
  final String confirmLabel;

  @override
  State<_ReasonDialog> createState() => _ReasonDialogState();
}

class _ReasonDialogState extends State<_ReasonDialog> {
  final _text = TextEditingController();

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final valid = _text.text.trim().length >= 5;
    return AlertDialog(
      title: Text(widget.title),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(widget.message),
          Gap.m,
          TextField(
            controller: _text,
            autofocus: true,
            maxLength: 300,
            maxLines: 3,
            decoration: const InputDecoration(labelText: 'Reason', helperText: 'At least 5 characters'),
            onChanged: (_) => setState(() {}),
          ),
        ],
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(
          style: FilledButton.styleFrom(minimumSize: const Size(0, 44)),
          onPressed: valid ? () => Navigator.pop(context, _text.text.trim()) : null,
          child: Text(widget.confirmLabel),
        ),
      ],
    );
  }
}
