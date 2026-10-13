import 'dart:async';

import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/catalog.dart';
import '../../data/recent_searches.dart';
import '../home/home_screen.dart' show categoryIcons;
import '../home/home_sections.dart';
import '../shell.dart';
import 'product_grid.dart';

const sortOptions = {
  'relevance': 'Best match',
  'popular': 'Most bought',
  'distance': 'Nearest',
  'price_asc': 'Price: low to high',
  'price_desc': 'Price: high to low',
  'newest': 'Newest',
};

/// Search products and shops near the delivery address. With an empty box it
/// shows every category (spec Section 39: Categories, Search).
class SearchScreen extends ConsumerStatefulWidget {
  const SearchScreen({super.key, this.initialQuery});
  final String? initialQuery;

  @override
  ConsumerState<SearchScreen> createState() => _SearchScreenState();
}

class _SearchScreenState extends ConsumerState<SearchScreen> {
  late final _text = TextEditingController(text: widget.initialQuery);
  late String _query = widget.initialQuery ?? '';
  String _sort = 'relevance';
  Timer? _debounce;

  @override
  void dispose() {
    _debounce?.cancel();
    _remember?.cancel();
    _text.dispose();
    super.dispose();
  }

  Timer? _remember;

  void _onChanged(String v) {
    _debounce?.cancel();
    _remember?.cancel();
    _debounce = Timer(const Duration(milliseconds: 400), () {
      final q = v.trim();
      if (q.length >= 2 || q.isEmpty) setState(() => _query = q);
    });
    // A search the person stayed on for 2 seconds is worth remembering (not every keystroke).
    _remember = Timer(const Duration(seconds: 2), () => ref.read(recentSearchesProvider.notifier).add(v));
  }

  void _submit(String v) {
    _remember?.cancel();
    setState(() => _query = v.trim());
    ref.read(recentSearchesProvider.notifier).add(v);
  }

  @override
  Widget build(BuildContext context) {
    return DefaultTabController(
      length: 2,
      child: Scaffold(
        appBar: AppBar(
          title: TextField(
            controller: _text,
            autofocus: widget.initialQuery == null,
            textInputAction: TextInputAction.search,
            onChanged: _onChanged,
            onSubmitted: _submit,
            decoration: InputDecoration(
              labelText: 'Search products and shops',
              floatingLabelBehavior: FloatingLabelBehavior.never,
              prefixIcon: const Icon(Icons.search_rounded),
              suffixIcon: _query.isEmpty
                  ? null
                  : IconButton(
                      tooltip: 'Clear',
                      icon: const Icon(Icons.close_rounded),
                      onPressed: () {
                        _text.clear();
                        setState(() => _query = '');
                      },
                    ),
              isDense: true,
            ),
          ),
          bottom: _query.isEmpty
              ? null
              : const TabBar(
                  tabs: [
                    Tab(text: 'Products'),
                    Tab(text: 'Shops'),
                  ],
                ),
        ),
        body: _query.isEmpty
            ? const AllCategories(header: RecentSearchChips(title: 'Recent searches'))
            : TabBarView(
                children: [
                  Column(
                    children: [
                      Padding(
                        padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                        child: Row(
                          children: [
                            const Text('Sort'),
                            Gap.s,
                            DropdownButton<String>(
                              value: _sort,
                              underline: const SizedBox.shrink(),
                              items: [for (final e in sortOptions.entries) DropdownMenuItem(value: e.key, child: Text(e.value))],
                              onChanged: (v) => setState(() => _sort = v ?? 'relevance'),
                            ),
                          ],
                        ),
                      ),
                      Expanded(
                        child: _ProductResults(
                          query: ProductQuery(q: _query, sort: _sort),
                        ),
                      ),
                    ],
                  ),
                  _ShopResults(query: _query),
                ],
              ),
      ),
    );
  }
}

class _ProductResults extends ConsumerWidget {
  const _ProductResults({required this.query});
  final ProductQuery query;

  @override
  Widget build(BuildContext context, WidgetRef ref) => AsyncView(
    value: ref.watch(productSearchProvider(query)),
    onRetry: () => ref.invalidate(productSearchProvider(query)),
    isEmpty: (l) => l.isEmpty,
    empty: EmptyView(
      icon: Icons.search_off_rounded,
      art: 'search',
      title: 'Nothing found for “${query.q ?? ''}”',
      message: 'Only shops within 50 km of your delivery address are searched. Try another word.',
    ),
    data: (list) => ProductGrid(products: list),
  );
}

class _ShopResults extends ConsumerWidget {
  const _ShopResults({required this.query});
  final String query;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final filter = (q: query, categoryId: null, openNow: false);
    return AsyncView(
      value: ref.watch(nearbyShopsProvider(filter)),
      onRetry: () => ref.invalidate(nearbyShopsProvider(filter)),
      isEmpty: (l) => l.isEmpty,
      empty: const EmptyView(icon: Icons.storefront_outlined, art: 'shops', title: 'No shops found nearby'),
      data: (list) => ListView.separated(
        padding: const EdgeInsets.all(16),
        itemCount: list.length,
        separatorBuilder: (_, _) => const SizedBox(height: 10),
        itemBuilder: (_, i) => ShopCard(shop: list[i], onTap: () => context.openShop(list[i].slug)),
      ),
    );
  }
}

/// Every category with its subcategories (the Categories tab, and Search with an empty box).
class AllCategories extends ConsumerWidget {
  const AllCategories({super.key, this.header});

  /// Shown above the list (Search shows recent searches there).
  final Widget? header;

  @override
  Widget build(BuildContext context, WidgetRef ref) => AsyncView(
    value: ref.watch(categoriesProvider),
    onRetry: () => ref.invalidate(categoriesProvider),
    data: (cats) => ListView(
      padding: const EdgeInsets.only(bottom: 96),
      children: [
        ?header,
        const SectionHeader('Browse categories'),
        for (final c in cats)
          ListTile(
            leading: CategoryArt(slug: c.slug, size: 44, icon: categoryIcons[c.slug] ?? Icons.category_rounded),
            title: Text(c.name),
            subtitle: c.subcategories.isEmpty
                ? null
                : Text(c.subcategories.take(3).map((s) => s.name).join(' · '), maxLines: 1, overflow: TextOverflow.ellipsis),
            trailing: const Icon(Icons.chevron_right_rounded),
            onTap: () => context.push('/category/${c.id}'),
          ),
      ],
    ),
  );
}
