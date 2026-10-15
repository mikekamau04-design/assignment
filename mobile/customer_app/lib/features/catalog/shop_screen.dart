import '../home/home_screen.dart' show categoryIcons;
import '../cart/cart_fab.dart';

import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/catalog.dart';
import 'product_grid.dart';
import '../account/favourites_screen.dart';

const _days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/// The vendor page: the shop's own colours (checked for readability by the API),
/// its products, details and reviews.
class ShopScreen extends ConsumerStatefulWidget {
  const ShopScreen({super.key, required this.slug});
  final String slug;

  @override
  ConsumerState<ShopScreen> createState() => _ShopScreenState();
}

class _ShopScreenState extends ConsumerState<ShopScreen> {
  String? _q;
  int? _categoryId; // null = everything the shop sells

  @override
  Widget build(BuildContext context) {
    final shop = ref.watch(shopProvider(widget.slug));
    return Scaffold(
      floatingActionButton: const CartFab(),
      body: AsyncView(
        value: shop,
        onRetry: () => ref.invalidate(shopProvider(widget.slug)),
        data: (s) {
          // The shop's own colours (checked for readability by the API) on the whole page.
          final themed = shopThemeData(Theme.of(context), s.theme);
          final brand = themed.colorScheme.primary;
          final fg = bestTextOn(brand);
          return Theme(
            data: themed,
            // The page background in the shop's colour, too.
            child: Material(
              color: themed.scaffoldBackgroundColor,
              child: DefaultTabController(
                length: 3,
                child: NestedScrollView(
                  headerSliverBuilder: (context, _) => [
                    SliverAppBar(
                      pinned: true,
                      expandedHeight: 190,
                      backgroundColor: brand,
                      foregroundColor: fg,
                      title: Text(s.name, style: TextStyle(color: fg)),
                      actions: [FavouriteButton(shopId: s.id, color: fg)],
                      flexibleSpace: FlexibleSpaceBar(
                        background: Stack(
                          fit: StackFit.expand,
                          children: [
                            if (s.bannerUrl != null) NetImage(s.bannerUrl, radius: 0),
                            DecoratedBox(
                              decoration: BoxDecoration(
                                gradient: LinearGradient(
                                  begin: Alignment.topCenter,
                                  end: Alignment.bottomCenter,
                                  colors: [
                                    brand.withValues(alpha: s.bannerUrl == null ? 1 : .3),
                                    brand,
                                  ],
                                ),
                              ),
                            ),
                            Positioned(
                              left: 16,
                              right: 16,
                              bottom: 56,
                              child: Row(
                                children: [
                                  NetImage(s.logoUrl, width: 56, height: 56, icon: Icons.storefront_outlined),
                                  Gap.m,
                                  Expanded(
                                    child: DefaultTextStyle(
                                      style: TextStyle(color: fg),
                                      child: Column(
                                        crossAxisAlignment: CrossAxisAlignment.start,
                                        children: [
                                          if (s.category != null) Text(s.category!.name, maxLines: 1, overflow: TextOverflow.ellipsis),
                                          // One line that shortens with "…" rather than running off the
                                          // screen (narrow phones, large text settings).
                                          Text.rich(
                                            TextSpan(
                                              children: [
                                                WidgetSpan(
                                                  alignment: PlaceholderAlignment.middle,
                                                  child: Icon(Icons.star_rounded, size: 16, color: fg),
                                                ),
                                                TextSpan(
                                                  text: s.rating.count == 0
                                                      ? ' New shop'
                                                      : ' ${s.rating.average.toStringAsFixed(1)} (${s.rating.count})',
                                                ),
                                                if (s.distanceKm != null) TextSpan(text: '  ·  ${formatDistance(s.distanceKm!)}'),
                                              ],
                                            ),
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                          ),
                                        ],
                                      ),
                                    ),
                                  ),
                                  OpenBadge(s.openNow),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                      bottom: TabBar(
                        labelColor: fg,
                        unselectedLabelColor: fg.withValues(alpha: .7),
                        indicatorColor: fg,
                        tabs: const [
                          Tab(text: 'Products'),
                          Tab(text: 'About'),
                          Tab(text: 'Reviews'),
                        ],
                      ),
                    ),
                  ],
                  body: TabBarView(
                    children: [
                      Column(
                        children: [
                          if (s.acceptingOrders == false)
                            MaterialBanner(
                              content: const Text('This shop is not taking orders right now. You can still look around.'),
                              leading: const Icon(Icons.schedule_rounded),
                              actions: [const SizedBox.shrink()],
                            ),
                          Padding(
                            padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
                            child: TextField(
                              decoration: InputDecoration(
                                labelText: 'Search in ${s.name}',
                                floatingLabelBehavior: FloatingLabelBehavior.never,
                                prefixIcon: const Icon(Icons.search_rounded),
                                isDense: true,
                              ),
                              onSubmitted: (v) => setState(() => _q = v.trim().isEmpty ? null : v.trim()),
                            ),
                          ),
                          // Only the categories this shop actually sells (a supermarket has many).
                          if (s.categories.length > 1)
                            SizedBox(
                              height: 52,
                              child: ListView(
                                scrollDirection: Axis.horizontal,
                                padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
                                children: [
                                  ChoiceChip(
                                    label: const Text('All'),
                                    selected: _categoryId == null,
                                    onSelected: (_) => setState(() => _categoryId = null),
                                  ),
                                  for (final c in s.categories)
                                    Padding(
                                      padding: const EdgeInsets.only(left: 8),
                                      child: ChoiceChip(
                                        avatar: CategoryArt(slug: c.slug, size: 22, icon: categoryIcons[c.slug] ?? Icons.category_rounded),
                                        label: Text('${c.name} (${c.productCount})'),
                                        selected: _categoryId == c.id,
                                        onSelected: (_) => setState(() => _categoryId = c.id),
                                      ),
                                    ),
                                ],
                              ),
                            ),
                          Expanded(
                            child: _ShopProducts(slug: widget.slug, q: _q, categoryId: _categoryId),
                          ),
                        ],
                      ),
                      _About(shop: s),
                      _Reviews(slug: widget.slug),
                    ],
                  ),
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}

class _ShopProducts extends ConsumerWidget {
  const _ShopProducts({required this.slug, this.q, this.categoryId});
  final String slug;
  final String? q;
  final int? categoryId;

  @override
  Widget build(BuildContext context, WidgetRef ref) => AsyncView(
    value: ref.watch(shopProductsProvider((slug, q, categoryId))),
    onRetry: () => ref.invalidate(shopProductsProvider((slug, q, categoryId))),
    isEmpty: (l) => l.isEmpty,
    empty: const EmptyView(icon: Icons.inventory_2_outlined, title: 'No products to show'),
    data: (list) => ProductGrid(products: list, showShop: false),
  );
}

class _About extends StatelessWidget {
  const _About({required this.shop});
  final Shop shop;

  @override
  Widget build(BuildContext context) => ListView(
    padding: const EdgeInsets.all(16),
    children: [
      if (shop.description != null) ...[Text(shop.description!), Gap.m],
      if (shop.address != null)
        ListTile(
          contentPadding: EdgeInsets.zero,
          leading: const Icon(Icons.place_outlined),
          title: Text(shop.address!),
          subtitle: Text(shop.county?.name ?? ''),
        ),
      if (shop.hours.isNotEmpty) ...[
        const SectionHeader('Opening hours'),
        for (final h in shop.hours)
          KeyValueRow(
            _days[h.day % 7],
            h.isClosed ? 'Closed' : '${h.opensAt?.substring(0, 5) ?? ''} – ${h.closesAt?.substring(0, 5) ?? ''}',
          ),
      ],
    ],
  );
}

class _Reviews extends ConsumerWidget {
  const _Reviews({required this.slug});
  final String slug;

  @override
  Widget build(BuildContext context, WidgetRef ref) => AsyncView(
    value: ref.watch(shopReviewsProvider(slug)),
    onRetry: () => ref.invalidate(shopReviewsProvider(slug)),
    isEmpty: (p) => p.items.isEmpty,
    empty: const EmptyView(
      icon: Icons.reviews_outlined,
      title: 'No reviews yet',
      message: 'Reviews come from customers who received an order.',
    ),
    data: (page) => ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Row(
          children: [
            Text(
              page.summary.average.toStringAsFixed(1),
              style: Theme.of(context).textTheme.displaySmall?.copyWith(fontWeight: FontWeight.w700),
            ),
            Gap.m,
            Expanded(
              child: Column(
                children: [
                  for (var s = 5; s >= 1; s--)
                    Row(
                      children: [
                        SizedBox(width: 16, child: Text('$s')),
                        Expanded(
                          child: LinearProgressIndicator(
                            value: page.summary.count == 0 ? 0 : (page.distribution[s] ?? 0) / page.summary.count,
                            minHeight: 6,
                            borderRadius: BorderRadius.circular(3),
                          ),
                        ),
                      ],
                    ),
                ],
              ),
            ),
          ],
        ),
        Text('${page.summary.count} ratings'),
        const Divider(height: 32),
        for (final r in page.items)
          Padding(
            padding: const EdgeInsets.only(bottom: 16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    for (var i = 1; i <= 5; i++)
                      Icon(i <= r.stars ? Icons.star_rounded : Icons.star_outline_rounded, size: 16, color: AfriCartColors.accent),
                    Gap.s,
                    Text(r.reviewer ?? 'Customer', style: const TextStyle(fontWeight: FontWeight.w600)),
                    if (r.verifiedOrder) ...[
                      const SizedBox(width: 4),
                      const Icon(Icons.verified_rounded, size: 14, color: AfriCartColors.good),
                    ],
                    const Spacer(),
                    if (r.createdAt != null) Text(timeAgo(r.createdAt!), style: Theme.of(context).textTheme.bodySmall),
                  ],
                ),
                if (r.text != null) Padding(padding: const EdgeInsets.only(top: 4), child: Text(r.text!)),
              ],
            ),
          ),
      ],
    ),
  );
}
