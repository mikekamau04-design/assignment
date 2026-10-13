import 'home_sections.dart';

import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/addresses.dart';
import '../../data/catalog.dart';
import '../shell.dart';
import 'ad_banner.dart';
import 'location_sheet.dart';

class HomeScreen extends ConsumerWidget {
  const HomeScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final user = ref.watch(currentUserProvider);
    final where = ref.watch(shoppingLocationProvider);
    final addressesLoading = ref.watch(addressesProvider).isLoading;
    final unread = ref.watch(unreadCountProvider);

    Future<void> refresh() async {
      ref.invalidate(addressesProvider);
      ref.invalidate(categoriesProvider);
      ref.invalidate(nearbyShopsProvider);
      ref.invalidate(adsProvider);
    }

    return Scaffold(
      appBar: AppBar(
        titleSpacing: 16,
        title: InkWell(
          borderRadius: BorderRadius.circular(8),
          onTap: () => showLocationSheet(context, ref),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 6),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('Deliver to', style: Theme.of(context).textTheme.labelSmall),
                Row(
                  children: [
                    Flexible(
                      child: Text(
                        where?.label ?? (addressesLoading ? 'Loading…' : 'Choose a location'),
                        overflow: TextOverflow.ellipsis,
                        style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
                      ),
                    ),
                    const Icon(Icons.keyboard_arrow_down_rounded),
                  ],
                ),
              ],
            ),
          ),
        ),
        actions: [
          IconButton(
            tooltip: 'Shops on the map',
            onPressed: () => context.push('/shops-map'),
            icon: const Icon(Icons.map_outlined),
          ),
          IconButton(
            tooltip: 'Notifications',
            onPressed: () => context.push('/notifications'),
            icon: Badge(isLabelVisible: unread > 0, label: Text('$unread'), child: const Icon(Icons.notifications_none_rounded)),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: refresh,
        child: CustomScrollView(
          slivers: [
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const PushPrompt(why: 'Know when your order is confirmed, collected and arriving, even with the app closed.'),
                    if (user != null)
                      Text(
                        'Habari, ${user.firstName}!',
                        style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700),
                      ),
                    Gap.s,
                    // Looks like a search box; opens the Search tab.
                    Semantics(
                      button: true,
                      label: 'Search products and shops',
                      excludeSemantics: true,
                      // Not a real text field: it never takes keyboard focus, it only opens Search.
                      child: InkWell(
                        borderRadius: BorderRadius.circular(12),
                        onTap: () => context.go('/search'),
                        child: Container(
                          height: 52,
                          padding: const EdgeInsets.symmetric(horizontal: 12),
                          decoration: BoxDecoration(
                            color: Theme.of(context).colorScheme.surface,
                            border: Border.all(color: Theme.of(context).colorScheme.outline),
                            borderRadius: BorderRadius.circular(12),
                          ),
                          child: Row(
                            children: [
                              const Icon(Icons.search_rounded),
                              Gap.m,
                              Expanded(
                                child: Text(
                                  'Search products and shops',
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
            if (where == null && !addressesLoading)
              SliverToBoxAdapter(child: _WhereCard(onUseLocation: () => useCurrentLocation(context, ref)))
            else ...[
              if (user != null && user.phone.isEmpty) const SliverToBoxAdapter(child: _AddPhoneCard()),
              const SliverToBoxAdapter(child: AdBanner(slot: 'HOME')),
              const SliverToBoxAdapter(child: RecentSearchChips()),
              const SliverToBoxAdapter(child: HotProducts()),
              const SliverToBoxAdapter(child: _CategoryStrip()),
              SliverToBoxAdapter(
                child: SectionHeader('Shops near you', action: 'Map', onAction: () => context.push('/shops-map')),
              ),
              const _NearbyShops(),
            ],
            const SliverToBoxAdapter(child: SizedBox(height: 24)),
          ],
        ),
      ),
    );
  }
}

/// Accounts created with Google have no phone yet; it is needed before the first order.
class _AddPhoneCard extends StatelessWidget {
  const _AddPhoneCard();

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
    child: Card(
      color: AfriCartColors.warnBg,
      child: ListTile(
        leading: const Icon(Icons.phone_iphone_rounded, color: AfriCartColors.warn),
        title: const Text('Add your phone number'),
        subtitle: const Text('Needed before your first order: the rider calls it, and you pay with M-Pesa from it.'),
        trailing: TextButton(onPressed: () => context.push('/add-phone'), child: const Text('Add')),
      ),
    ),
  );
}

class _WhereCard extends StatelessWidget {
  const _WhereCard({required this.onUseLocation});
  final VoidCallback onUseLocation;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.all(16),
    child: Card(
      child: Padding(
        padding: const EdgeInsets.all(20),
        child: Column(
          children: [
            const Icon(Icons.storefront_rounded, size: 48, color: AfriCartColors.brand),
            Gap.m,
            Text('Where should we deliver?', style: Theme.of(context).textTheme.titleMedium),
            Gap.s,
            const Text('We show shops within 50 km of your delivery address.', textAlign: TextAlign.center),
            Gap.m,
            FilledButton.icon(
              onPressed: () => context.push('/addresses/new'),
              icon: const Icon(Icons.add_location_alt_outlined),
              label: const Text('Add a delivery address'),
            ),
            Gap.s,
            OutlinedButton.icon(
              onPressed: onUseLocation,
              icon: const Icon(Icons.my_location_rounded),
              label: const Text('Use my location'),
            ),
          ],
        ),
      ),
    ),
  );
}

/// An icon for each category (Home strip, Categories tab).
const categoryIcons = {
  'food': Icons.lunch_dining_rounded,
  'groceries': Icons.local_grocery_store_rounded,
  'restaurants': Icons.restaurant_rounded,
  'hotels': Icons.hotel_rounded,
  'electronics': Icons.devices_other_rounded,
  'fashion': Icons.checkroom_rounded,
  'beauty-cosmetics': Icons.spa_rounded,
  'pharmacy': Icons.medication_rounded,
  'hardware': Icons.handyman_rounded,
  'furniture': Icons.chair_rounded,
  'household': Icons.cleaning_services_rounded,
  'general-stores': Icons.store_mall_directory_rounded,
  'automotive': Icons.directions_car_rounded,
};

class _CategoryStrip extends ConsumerWidget {
  const _CategoryStrip();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final categories = ref.watch(categoriesProvider).value ?? const <Category>[];
    if (categories.isEmpty) return const SizedBox(height: 8);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SectionHeader('Categories'),
        SizedBox(
          height: 96,
          child: ListView.separated(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            scrollDirection: Axis.horizontal,
            itemCount: categories.length,
            separatorBuilder: (_, _) => const SizedBox(width: 12),
            itemBuilder: (_, i) {
              final c = categories[i];
              return InkWell(
                borderRadius: BorderRadius.circular(12),
                onTap: () => context.push('/category/${c.id}'),
                child: SizedBox(
                  width: 76,
                  child: Column(
                    children: [
                      CategoryArt(slug: c.slug, size: 56, icon: categoryIcons[c.slug] ?? Icons.category_rounded),
                      const SizedBox(height: 6),
                      Text(
                        c.name,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        textAlign: TextAlign.center,
                        style: Theme.of(context).textTheme.labelSmall,
                      ),
                    ],
                  ),
                ),
              );
            },
          ),
        ),
      ],
    );
  }
}

class _NearbyShops extends ConsumerWidget {
  const _NearbyShops();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    const filter = (q: null, categoryId: null, openNow: false);
    final shops = ref.watch(nearbyShopsProvider(filter));
    return SliverToBoxAdapter(
      child: AsyncView(
        value: shops,
        onRetry: () => ref.invalidate(nearbyShopsProvider(filter)),
        isEmpty: (list) => list.isEmpty,
        empty: const EmptyView(
          icon: Icons.storefront_outlined,
          art: 'shops',
          title: 'No shops within 50 km yet',
          message: 'AfriCart is growing. Try another delivery address.',
        ),
        data: (list) => Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: Column(
            children: [
              for (final s in list)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: ShopCard(shop: s, onTap: () => context.openShop(s.slug)),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
