import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../data/vendor.dart';

/// Bottom navigation: Dashboard, Orders (with the number of new orders), Products, Earnings, Account.
class VendorShell extends ConsumerWidget {
  const VendorShell({super.key, required this.shell});
  final StatefulNavigationShell shell;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final newOrders = ref.watch(vendorOrdersProvider('PENDING')).value?.length ?? 0;
    final unread = ref.watch(unreadCountProvider);
    return Scaffold(
      body: shell,
      bottomNavigationBar: NavigationBar(
        selectedIndex: shell.currentIndex,
        onDestinationSelected: (i) => shell.goBranch(i, initialLocation: i == shell.currentIndex),
        destinations: [
          const NavigationDestination(icon: Icon(Icons.storefront_outlined), selectedIcon: Icon(Icons.storefront_rounded), label: 'Shop'),
          NavigationDestination(
            icon: Badge(isLabelVisible: newOrders > 0, label: Text('$newOrders'), child: const Icon(Icons.receipt_long_outlined)),
            label: 'Orders',
          ),
          const NavigationDestination(
            icon: Icon(Icons.inventory_2_outlined),
            selectedIcon: Icon(Icons.inventory_2_rounded),
            label: 'Products',
          ),
          const NavigationDestination(icon: Icon(Icons.account_balance_wallet_outlined), label: 'Earnings'),
          NavigationDestination(
            icon: Badge(isLabelVisible: unread > 0, smallSize: 8, child: const Icon(Icons.person_outline_rounded)),
            label: 'Account',
          ),
        ],
      ),
    );
  }
}
