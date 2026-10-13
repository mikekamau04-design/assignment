import '../cart/cart_fab.dart';

import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/catalog.dart';
import 'product_grid.dart';
import 'search_screen.dart';

/// One category's products near the delivery address, with subcategory filters.
class CategoryScreen extends ConsumerStatefulWidget {
  const CategoryScreen({super.key, required this.categoryId});
  final int categoryId;

  @override
  ConsumerState<CategoryScreen> createState() => _CategoryScreenState();
}

class _CategoryScreenState extends ConsumerState<CategoryScreen> {
  int? _sub;
  String _sort = 'relevance';

  @override
  Widget build(BuildContext context) {
    final category = ref.watch(categoriesProvider).value?.where((c) => c.id == widget.categoryId).firstOrNull;
    final query = ProductQuery(categoryId: widget.categoryId, subcategoryId: _sub, sort: _sort);
    return Scaffold(
      floatingActionButton: const CartFab(),
      appBar: AppBar(
        title: Text(category?.name ?? 'Category'),
        actions: [
          PopupMenuButton<String>(
            tooltip: 'Sort',
            icon: const Icon(Icons.sort_rounded),
            initialValue: _sort,
            onSelected: (v) => setState(() => _sort = v),
            itemBuilder: (_) => [for (final e in sortOptions.entries) PopupMenuItem(value: e.key, child: Text(e.value))],
          ),
        ],
      ),
      body: Column(
        children: [
          if (category != null && category.subcategories.isNotEmpty)
            SizedBox(
              height: 56,
              child: ListView(
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                children: [
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 4),
                    child: ChoiceChip(label: const Text('All'), selected: _sub == null, onSelected: (_) => setState(() => _sub = null)),
                  ),
                  for (final s in category.subcategories)
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 4),
                      child: ChoiceChip(label: Text(s.name), selected: _sub == s.id, onSelected: (_) => setState(() => _sub = s.id)),
                    ),
                ],
              ),
            ),
          Expanded(
            child: AsyncView(
              value: ref.watch(productSearchProvider(query)),
              onRetry: () => ref.invalidate(productSearchProvider(query)),
              isEmpty: (l) => l.isEmpty,
              empty: const EmptyView(
                icon: Icons.inventory_2_outlined,
                title: 'Nothing here near you yet',
                message: 'Shops within 50 km have no products in this category right now.',
              ),
              data: (list) => ProductGrid(products: list),
            ),
          ),
        ],
      ),
    );
  }
}
