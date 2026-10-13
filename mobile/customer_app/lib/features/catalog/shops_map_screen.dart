import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/addresses.dart';
import '../../data/catalog.dart';
import '../shell.dart';

/// Shops near the delivery location, on an OpenStreetMap map. Tap a shop to open it.
class ShopsMapScreen extends ConsumerWidget {
  const ShopsMapScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    const filter = (q: null, categoryId: null, openNow: false);
    final shops = ref.watch(nearbyShopsProvider(filter));
    final here = ref.watch(shoppingLocationProvider);
    final me = here?.address?.location ?? here?.point;
    return Scaffold(
      appBar: AppBar(title: const Text('Shops on the map')),
      body: AsyncView(
        value: shops,
        onRetry: () => ref.invalidate(nearbyShopsProvider(filter)),
        data: (list) => OsmMap(
          semanticLabel: 'Map of shops near you',
          zoom: 13,
          pins: [
            if (me != null) MapPin(point: me, kind: PinKind.me, label: here!.label),
            for (final s in list.where((s) => s.location != null))
              MapPin(
                point: s.location!,
                kind: PinKind.shop,
                label: '${s.name}${s.distanceKm == null ? '' : ' · ${formatDistance(s.distanceKm!)}'}',
                color: s.openNow ? null : Colors.grey,
                onTap: () => _showShop(context, s),
              ),
          ],
        ),
      ),
    );
  }

  void _showShop(BuildContext context, Shop s) {
    showModalBottomSheet<void>(
      context: context,
      builder: (sheet) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              ShopCard(
                shop: s,
                onTap: () {
                  Navigator.of(sheet).pop();
                  context.openShop(s.slug);
                },
              ),
              Gap.s,
              FilledButton(
                onPressed: () {
                  Navigator.of(sheet).pop();
                  context.openShop(s.slug);
                },
                child: const Text('Open the shop'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
