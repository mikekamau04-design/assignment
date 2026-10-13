import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/addresses.dart';

/// Explains why AfriCart wants the location BEFORE the phone asks (spec Section 32).
Future<bool> explainShoppingLocation(BuildContext context) => explainLocation(
  context,
  title: 'Use your location?',
  message:
      'AfriCart uses your location only to show shops within 50 km and to plan delivery. '
      'Shops and riders never see where you are unless you order and choose this as your delivery address.',
);

/// "Use my location": explanation, OS prompt, check it is in Kenya, then shop from there.
Future<void> useCurrentLocation(BuildContext context, WidgetRef ref) async {
  if (!await explainShoppingLocation(context)) return;
  try {
    final point = await currentPosition();
    final where = await resolvePoint(ref.read(apiClientProvider), point);
    if (!where.inServiceArea) {
      if (context.mounted) showMessage(context, 'AfriCart only delivers in Kenya. This location is outside our service area.');
      return;
    }
    ref.read(shoppingLocationProvider.notifier).useGps(point);
  } on LocationUnavailable catch (e) {
    if (context.mounted) showMessage(context, e.message);
  } catch (e) {
    if (context.mounted) showError(context, e);
  }
}

/// Choose where to shop for: a saved address, the current location, or a new address.
Future<void> showLocationSheet(BuildContext context, WidgetRef ref) {
  return showModalBottomSheet<void>(
    context: context,
    showDragHandle: true,
    isScrollControlled: true,
    builder: (c) => Consumer(
      builder: (c, ref, _) {
        final addresses = ref.watch(addressesProvider).value ?? const [];
        final current = ref.watch(shoppingLocationProvider);
        return SafeArea(
          child: ConstrainedBox(
            constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(c).height * .7),
            child: ListView(
              shrinkWrap: true,
              padding: const EdgeInsets.only(bottom: 16),
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
                  child: Text('Deliver to', style: Theme.of(c).textTheme.titleLarge),
                ),
                for (final a in addresses)
                  ListTile(
                    leading: Icon(a.label?.toLowerCase() == 'work' ? Icons.work_outline_rounded : Icons.home_outlined),
                    title: Text(a.title),
                    subtitle: Text(a.addressLine, maxLines: 1, overflow: TextOverflow.ellipsis),
                    trailing: current?.address?.id == a.id ? const Icon(Icons.check_circle_rounded, color: AfriCartColors.brand) : null,
                    onTap: () {
                      ref.read(shoppingLocationProvider.notifier).chooseAddress(a);
                      Navigator.pop(c);
                    },
                  ),
                ListTile(
                  leading: const Icon(Icons.my_location_rounded),
                  title: const Text('Use my current location'),
                  subtitle: const Text('For browsing; add an address to order'),
                  onTap: () async {
                    Navigator.pop(c);
                    await useCurrentLocation(context, ref);
                  },
                ),
                ListTile(
                  leading: const Icon(Icons.add_location_alt_outlined),
                  title: const Text('Add a delivery address'),
                  onTap: () {
                    Navigator.pop(c);
                    context.push('/addresses/new');
                  },
                ),
              ],
            ),
          ),
        );
      },
    ),
  );
}
