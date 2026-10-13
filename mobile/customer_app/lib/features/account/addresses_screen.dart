import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/addresses.dart';

class AddressesScreen extends ConsumerWidget {
  const AddressesScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    Future<void> act(Future<void> Function() f) async {
      try {
        await f();
      } catch (e) {
        if (context.mounted) showError(context, e);
      }
    }

    return Scaffold(
      appBar: AppBar(title: const Text('Delivery addresses')),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () => context.push('/addresses/new'),
        icon: const Icon(Icons.add_location_alt_outlined),
        label: const Text('Add address'),
      ),
      body: AsyncView(
        value: ref.watch(addressesProvider),
        onRetry: () => ref.invalidate(addressesProvider),
        isEmpty: (l) => l.isEmpty,
        empty: const EmptyView(
          icon: Icons.place_outlined,
          art: 'addresses',
          title: 'No addresses yet',
          message: 'Add where you want your orders delivered.',
        ),
        data: (list) => ListView(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 96),
          children: [
            for (final a in list)
              Card(
                margin: const EdgeInsets.only(bottom: 10),
                child: ListTile(
                  leading: Icon(a.isDefault ? Icons.home_rounded : Icons.place_outlined),
                  title: Row(
                    children: [
                      Flexible(child: Text(a.title, overflow: TextOverflow.ellipsis)),
                      if (a.isDefault) ...[Gap.s, const StatusChip('ACTIVE', label: 'Default')],
                    ],
                  ),
                  subtitle: Text([a.addressLine, if (a.landmark != null) a.landmark!, if (a.county != null) a.county!.name].join(' · ')),
                  trailing: PopupMenuButton<String>(
                    tooltip: 'Options',
                    onSelected: (v) async {
                      if (v == 'default') await act(() => ref.read(addressesProvider.notifier).edit(a.id, {'isDefault': true}));
                      if (v == 'delete' &&
                          context.mounted &&
                          await confirm(
                            context,
                            title: 'Delete this address?',
                            message: a.addressLine,
                            confirmLabel: 'Delete',
                            destructive: true,
                          )) {
                        await act(() => ref.read(addressesProvider.notifier).remove(a.id));
                      }
                    },
                    itemBuilder: (_) => [
                      if (!a.isDefault) const PopupMenuItem(value: 'default', child: Text('Make default')),
                      const PopupMenuItem(value: 'delete', child: Text('Delete')),
                    ],
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
