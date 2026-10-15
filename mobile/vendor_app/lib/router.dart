import 'dart:async';

import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'features/account/account_screen.dart';
import 'features/account/documents_screen.dart';
import 'features/account/shop_screen.dart';
import 'features/account/theme_screen.dart';
import 'features/auth/register_screen.dart';
import 'features/auth/welcome_screen.dart';
import 'features/home/dashboard_screen.dart';
import 'features/orders/order_screen.dart';
import 'features/orders/orders_screen.dart';
import 'features/products/product_form_screen.dart';
import 'features/products/product_options_screen.dart';
import 'features/account/promo_codes_screen.dart';
import 'features/products/products_screen.dart';
import 'features/shell.dart';
import 'features/account/branches_screen.dart';
import 'data/vendor.dart';

const _publicRoutes = {'/welcome', '/login', '/register', '/forgot-password'};

final routerProvider = Provider<GoRouter>((ref) {
  final refresh = ValueNotifier(0);
  ref.listen(authProvider, (_, _) => refresh.value++);

  final router = GoRouter(
    initialLocation: '/home',
    refreshListenable: refresh,
    redirect: (context, state) {
      final auth = ref.read(authProvider);
      final loc = state.matchedLocation;
      if (auth is AuthRestoring) return loc == '/splash' ? null : '/splash';
      if (auth is SignedOut) return _publicRoutes.contains(loc) ? null : '/welcome';
      if (_publicRoutes.contains(loc) || loc == '/splash') return '/home';
      return null;
    },
    routes: [
      GoRoute(path: '/splash', builder: (_, _) => const SplashScreen()),
      GoRoute(path: '/welcome', builder: (_, _) => const WelcomeScreen()),
      GoRoute(
        path: '/login',
        builder: (c, _) => LoginScreen(
          subtitle: 'Sign in to your AfriCart shop.',
          registerLabel: 'New seller? Register your shop',
          onForgotPassword: () => c.push('/forgot-password'),
          onRegister: () => c.pushReplacement('/register'),
        ),
      ),
      GoRoute(path: '/register', builder: (_, _) => const RegisterScreen()),
      GoRoute(
        path: '/forgot-password',
        builder: (c, _) => ForgotPasswordScreen(onDone: () => c.go('/login')),
      ),
      GoRoute(
        path: '/verify-email',
        builder: (c, _) => VerifyEmailScreen(
          why: 'Verify your email so AfriCart can reach you about your application and payouts.',
          onDone: () => c.go('/home'),
        ),
      ),
      StatefulShellRoute.indexedStack(
        builder: (_, _, shell) => VendorShell(shell: shell),
        branches: [
          StatefulShellBranch(
            routes: [GoRoute(path: '/home', builder: (_, _) => const DashboardScreen())],
          ),
          StatefulShellBranch(
            routes: [GoRoute(path: '/orders', builder: (_, _) => const OrdersScreen())],
          ),
          StatefulShellBranch(
            routes: [GoRoute(path: '/products', builder: (_, _) => const ProductsScreen())],
          ),
          StatefulShellBranch(
            routes: [GoRoute(path: '/earnings', builder: (_, _) => const EarningsScreen())],
          ),
          StatefulShellBranch(
            routes: [GoRoute(path: '/account', builder: (_, _) => const AccountScreen())],
          ),
        ],
      ),
      GoRoute(
        path: '/order/:id',
        builder: (_, s) => OrderScreen(orderVendorId: s.pathParameters['id']!),
      ),
      GoRoute(path: '/product/new', builder: (_, _) => const ProductFormScreen()),
      GoRoute(
        path: '/product/:id/options',
        builder: (_, s) => ProductOptionsScreen(productId: s.pathParameters['id']!),
      ),
      GoRoute(
        path: '/product/:id',
        builder: (_, s) => ProductFormScreen(productId: s.pathParameters['id']),
      ),
      GoRoute(path: '/shop', builder: (_, _) => const ShopScreen()),
      GoRoute(path: '/shop/theme', builder: (_, _) => const ThemeScreen()),
      GoRoute(
        path: '/reviews',
        builder: (_, _) => const ReviewsScreen(source: ReviewSource.vendor, emptyMessage: 'Customers can rate your shop after a delivery.'),
      ),
      GoRoute(path: '/documents', builder: (_, _) => const DocumentsScreen()),
      GoRoute(path: '/branches', builder: (_, _) => const BranchesScreen()),
      GoRoute(path: '/promo-codes', builder: (_, _) => const PromoCodesScreen()),
      GoRoute(
        path: '/notifications',
        builder: (_, _) => NotificationsScreen(
          iconFor: (t) => switch (t) {
            'NEW_ORDER' => Icons.receipt_long_rounded,
            'EARNINGS_CREDITED' || 'WITHDRAWAL_PAID' => Icons.payments_outlined,
            'RIDER_APPROACHING' || 'RIDER_ARRIVED' || 'RIDER_ASSIGNED' => Icons.two_wheeler_rounded,
            'NEW_RATING' => Icons.star_outline_rounded,
            'SUPPORT_REPLY' => Icons.support_agent_rounded,
            _ => Icons.notifications_none_rounded,
          },
          onOpen: (c, n) {
            final part = n.data['orderVendorId'];
            if (n.data['conversationId'] != null) {
              c.push('/support/${n.data['conversationId']}');
            } else if (part != null) {
              c.push('/order/$part');
            }
          },
        ),
      ),
      GoRoute(path: '/change-password', builder: (_, _) => const ChangePasswordScreen()),
      GoRoute(
        path: '/support',
        builder: (_, _) => SupportScreen(topics: supportTopics, openConversation: (c, id) => c.push('/support/$id')),
      ),
      GoRoute(
        path: '/support/:id',
        builder: (_, s) => SupportChatScreen(conversationId: s.pathParameters['id']!),
      ),
    ],
  );
  // A tapped phone notification: an order opens it; payouts open earnings.
  ref.read(pushProvider.notifier).onOpen = (m) async {
    final conversation = m.data['conversationId'];
    if (conversation != null) {
      ref.invalidate(supportConversationProvider(conversation)); // show the new reply even if it is already open
      router.go('/account');
      unawaited(router.push('/support/$conversation'));
      return;
    }
    final part = m.data['orderVendorId'];
    // An order or decision about another branch: switch to that branch first.
    final shop = m.data['shopId'];
    if (shop is String && shop.isNotEmpty) await ref.read(currentBranchProvider.notifier).select(shop);
    if (part != null) {
      router.go('/orders');
      unawaited(router.push('/order/$part'));
    } else {
      router.go(m.type.contains('EARNING') || m.type.contains('WITHDRAWAL') ? '/earnings' : '/home');
    }
  };
  ref.onDispose(() {
    router.dispose();
    refresh.dispose();
  });
  return router;
});

/// What people in this app usually write to support about.
const supportTopics = [
  SupportTopic('SHOP', 'My shop', Icons.storefront_outlined),
  SupportTopic('ORDER', 'An order', Icons.receipt_long_rounded),
  SupportTopic('PAYMENT', 'Payouts and fees', Icons.payments_outlined),
  SupportTopic('ACCOUNT', 'My account', Icons.person_outline_rounded),
  SupportTopic('OTHER', 'Something else', Icons.help_outline_rounded),
];
