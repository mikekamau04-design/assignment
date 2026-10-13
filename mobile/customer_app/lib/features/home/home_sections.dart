import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/catalog.dart';
import '../../data/recent_searches.dart';
import '../catalog/product_grid.dart';

/// "Your recent searches": one tap searches again; each can be removed, or all cleared.
class RecentSearchChips extends ConsumerWidget {
  const RecentSearchChips({super.key, this.title = 'Your recent searches'});
  final String title;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final recent = ref.watch(recentSearchesProvider);
    if (recent.isEmpty) return const SizedBox.shrink();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 16, 4, 4),
          child: Row(
            children: [
              Expanded(
                child: Text(title, style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
              ),
              TextButton(onPressed: () => ref.read(recentSearchesProvider.notifier).clear(), child: const Text('Clear')),
            ],
          ),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (final q in recent)
                InputChip(
                  avatar: const Icon(Icons.history_rounded, size: 18),
                  label: Text(q),
                  onPressed: () => context.go('/search?q=${Uri.encodeQueryComponent(q)}'),
                  onDeleted: () => ref.read(recentSearchesProvider.notifier).remove(q),
                  deleteButtonTooltipMessage: 'Remove "$q"',
                ),
            ],
          ),
        ),
      ],
    );
  }
}

/// "Hot right now": the best sellers of the last 30 days near the delivery address.
class HotProducts extends ConsumerWidget {
  const HotProducts({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final hot = ref.watch(hotProductsProvider).value ?? const <Product>[];
    if (hot.isEmpty) return const SizedBox.shrink();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
          child: Row(
            children: [
              const Icon(Icons.local_fire_department_rounded, color: AfriCartColors.accent),
              const SizedBox(width: 6),
              Expanded(
                child: Text('Hot right now', style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
              ),
              Text('Most bought near you', style: Theme.of(context).textTheme.bodySmall),
            ],
          ),
        ),
        SizedBox(
          height: 284,
          child: ListView.separated(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
            scrollDirection: Axis.horizontal,
            itemCount: hot.length,
            separatorBuilder: (_, _) => const SizedBox(width: 12),
            itemBuilder: (_, i) {
              final p = hot[i];
              return SizedBox(
                width: 170,
                child: Stack(
                  children: [
                    ProductCard(product: p, onTap: () => context.push('/product/${p.id}'), onAdd: () => quickAdd(context, ref, p)),
                    Positioned(
                      left: 8,
                      top: 8,
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                        decoration: BoxDecoration(color: AfriCartColors.accent, borderRadius: BorderRadius.circular(12)),
                        child: Text(
                          '${p.soldLast30Days} sold',
                          style: const TextStyle(color: Colors.black, fontSize: 12, fontWeight: FontWeight.w700),
                        ),
                      ),
                    ),
                  ],
                ),
              );
            },
          ),
        ),
      ],
    );
  }
}
