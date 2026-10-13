import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'package:africart_core/africart_core.dart';

import 'cart/cart_fab.dart';

/// Bottom navigation: Home, Categories, Search, Orders, Account. Each tab keeps its place.
/// The cart is the floating button on the browsing tabs (and on shop, product and
/// category pages), so it is always one tap away without taking a tab.
class AppShell extends ConsumerWidget {
  const AppShell({super.key, required this.shell});
  final StatefulNavigationShell shell;

  static const _browsingTabs = {0, 1, 2};

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final unread = ref.watch(unreadCountProvider);
    return Scaffold(
      body: shell,
      floatingActionButton: _browsingTabs.contains(shell.currentIndex) ? const CartFab() : null,
      bottomNavigationBar: NavigationBar(
        selectedIndex: shell.currentIndex,
        onDestinationSelected: (i) => shell.goBranch(i, initialLocation: i == shell.currentIndex),
        destinations: [
          const NavigationDestination(icon: Icon(Icons.home_outlined), selectedIcon: Icon(Icons.home_rounded), label: 'Home'),
          const NavigationDestination(
            icon: Icon(Icons.grid_view_outlined),
            selectedIcon: Icon(Icons.grid_view_rounded),
            label: 'Categories',
          ),
          const NavigationDestination(icon: Icon(Icons.search_rounded), label: 'Search'),
          const NavigationDestination(
            icon: Icon(Icons.receipt_long_outlined),
            selectedIcon: Icon(Icons.receipt_long_rounded),
            label: 'Orders',
          ),
          NavigationDestination(
            icon: Badge(isLabelVisible: unread > 0, smallSize: 8, child: const Icon(Icons.person_outline_rounded)),
            selectedIcon: const Icon(Icons.person_rounded),
            label: 'Account',
          ),
        ],
      ),
    );
  }
}

/// A small helper so every screen opens other screens the same way.
extension Nav on BuildContext {
  void openShop(String slug) => push('/shop/$slug');
  void openProduct(String id) => push('/product/$id');
  void openOrder(String id) => push('/order/$id');
}
