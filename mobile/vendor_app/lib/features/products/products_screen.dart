import 'dart:async';

import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/models.dart';
import '../../data/vendor.dart';

class ProductsScreen extends ConsumerStatefulWidget {
  const ProductsScreen({super.key});

  @override
  ConsumerState<ProductsScreen> createState() => _ProductsScreenState();
}

class _ProductsScreenState extends ConsumerState<ProductsScreen> {
  String? _status;
  String? _q;
  bool _lowStock = false;
  Timer? _debounce;

  @override
  void dispose() {
    _debounce?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final filter = (status: _status, q: _q, lowStock: _lowStock);
    return Scaffold(
      appBar: AppBar(title: const Text('Products')),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () => context.push('/product/new'),
        icon: const Icon(Icons.add_rounded),
        label: const Text('Add product'),
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
            child: TextField(
              decoration: const InputDecoration(
                labelText: 'Search your products',
                floatingLabelBehavior: FloatingLabelBehavior.never,
                prefixIcon: Icon(Icons.search_rounded),
                isDense: true,
              ),
              onChanged: (v) {
                _debounce?.cancel();
                _debounce = Timer(const Duration(milliseconds: 400), () => setState(() => _q = v.trim().isEmpty ? null : v.trim()));
              },
            ),
          ),
          SizedBox(
            height: 52,
            child: ListView(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              children: [
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 4),
                  child: FilterChip(
                    avatar: const Icon(Icons.trending_down_rounded, size: 18),
                    label: const Text('Running low'),
                    selected: _lowStock,
                    onSelected: (v) => setState(() => _lowStock = v),
                  ),
                ),
                for (final (label, status) in [('All', null), ...productStatusText.entries.map((e) => (e.value, e.key))])
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 4),
                    child: ChoiceChip(label: Text(label), selected: _status == status, onSelected: (_) => setState(() => _status = status)),
                  ),
              ],
            ),
          ),
          Expanded(
            child: RefreshIndicator(
              onRefresh: () async => ref.invalidate(productsProvider(filter)),
              child: AsyncView(
                value: ref.watch(productsProvider(filter)),
                onRetry: () => ref.invalidate(productsProvider(filter)),
                isEmpty: (l) => l.isEmpty,
                empty: EmptyView(
                  icon: Icons.inventory_2_outlined,
                  art: 'shops',
                  title: _lowStock
                      ? 'Nothing is running low'
                      : _status == null && _q == null
                      ? 'No products yet'
                      : 'Nothing matches',
                  message: _lowStock
                      ? 'You get a notification when a product falls to its alert level.'
                      : _status == null && _q == null
                      ? 'Add what you sell, with a clear photo and price.'
                      : null,
                ),
                data: (list) => ListView.separated(
                  padding: const EdgeInsets.fromLTRB(16, 0, 16, 96),
                  itemCount: list.length,
                  separatorBuilder: (_, _) => const SizedBox(height: 8),
                  itemBuilder: (_, i) => _ProductTile(product: list[i]),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _ProductTile extends StatelessWidget {
  const _ProductTile({required this.product});
  final VendorProduct product;

  @override
  Widget build(BuildContext context) {
    final p = product;
    final available = p.stockQuantity - p.reservedQuantity;
    return Card(
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: () => context.push('/product/${p.id}'),
        child: Padding(
          padding: const EdgeInsets.all(10),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              NetImage(p.imageUrl, width: 64, height: 64, icon: Icons.shopping_bag_outlined),
              Gap.m,
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      p.name,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(fontWeight: FontWeight.w600),
                    ),
                    Text(
                      '${p.options.isEmpty ? '' : 'From '}${formatKes(p.priceCents)} · $available in stock'
                      '${p.options.isEmpty ? '' : ' across ${p.options.length} ${(p.optionName ?? 'option').toLowerCase()}s'}'
                      '${p.reservedQuantity > 0 ? ' (${p.reservedQuantity} in unpaid orders)' : ''}',
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                    const SizedBox(height: 6),
                    Wrap(
                      spacing: 6,
                      runSpacing: 4,
                      children: [
                        StatusChip(p.status, label: productStatusText[p.status]),
                        if (p.lowStock && p.status != 'OUT_OF_STOCK') const StatusChip('PENDING', label: 'Running low'),
                      ],
                    ),
                    if (p.moderationReason != null)
                      Padding(
                        padding: const EdgeInsets.only(top: 4),
                        child: Text('AfriCart: ${p.moderationReason}', style: const TextStyle(color: AfriCartColors.bad, fontSize: 12)),
                      ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
