import 'dart:async';

import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'features/account/account_screen.dart';
import 'features/account/address_form_screen.dart';
import 'features/account/addresses_screen.dart';
import 'features/account/edit_profile_screen.dart';
import 'features/account/notifications_screen.dart';
import 'features/auth/register_screen.dart';
import 'features/auth/welcome_screen.dart';
import 'data/google_sign_in.dart';
import 'features/account/add_phone_screen.dart';
import 'features/cart/cart_screen.dart';
import 'features/catalog/shops_map_screen.dart';
import 'features/catalog/categories_screen.dart';
import 'features/catalog/category_screen.dart';
import 'features/catalog/product_screen.dart';
import 'features/catalog/search_screen.dart';
import 'features/catalog/shop_screen.dart';
import 'features/checkout/checkout_screen.dart';
import 'features/checkout/payment_screen.dart';
import 'features/home/home_screen.dart';
import 'features/orders/order_screen.dart';
import 'features/orders/orders_screen.dart';
import 'features/orders/rate_order_screen.dart';
import 'features/orders/track_screen.dart';
import 'features/shell.dart';
import 'features/account/favourites_screen.dart';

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
          alternative: const GoogleSignInButton(),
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
        builder: (c, s) => VerifyEmailScreen(onDone: () => c.go(s.uri.queryParameters['next'] ?? '/home')),
      ),
      StatefulShellRoute.indexedStack(
        builder: (_, _, shell) => AppShell(shell: shell),
        branches: [
          StatefulShellBranch(
            routes: [GoRoute(path: '/home', builder: (_, _) => const HomeScreen())],
          ),
          StatefulShellBranch(
            routes: [GoRoute(path: '/categories', builder: (_, _) => const CategoriesScreen())],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: '/search',
                builder: (_, s) => SearchScreen(initialQuery: s.uri.queryParameters['q']),
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [GoRoute(path: '/orders', builder: (_, _) => const OrdersScreen())],
          ),
          StatefulShellBranch(
            routes: [GoRoute(path: '/account', builder: (_, _) => const AccountScreen())],
          ),
        ],
      ),
      GoRoute(
        path: '/category/:id',
        builder: (_, s) => CategoryScreen(categoryId: int.parse(s.pathParameters['id']!)),
      ),
      GoRoute(
        path: '/shop/:slug',
        builder: (_, s) => ShopScreen(slug: s.pathParameters['slug']!),
      ),
      GoRoute(
        path: '/product/:id',
        builder: (_, s) => ProductScreen(productId: s.pathParameters['id']!),
      ),
      // The cart opens from the floating cart button on every browsing screen.
      GoRoute(path: '/cart', builder: (_, _) => const CartScreen()),
      GoRoute(path: '/shops-map', builder: (_, _) => const ShopsMapScreen()),
      GoRoute(
        path: '/add-phone',
        builder: (_, s) => AddPhoneScreen(next: s.uri.queryParameters['next']),
      ),
      GoRoute(path: '/checkout', builder: (_, _) => const CheckoutScreen()),
      GoRoute(
        path: '/pay/:orderId',
        builder: (_, s) => PaymentScreen(orderId: s.pathParameters['orderId']!),
      ),
      GoRoute(
        path: '/order/:id',
        builder: (_, s) => OrderScreen(orderId: s.pathParameters['id']!),
      ),
      GoRoute(
        path: '/order/:id/track',
        builder: (_, s) => TrackScreen(orderId: s.pathParameters['id']!),
      ),
      GoRoute(
        path: '/order/:id/chat',
        builder: (_, s) => DeliveryChatScreen(basePath: '/orders/${s.pathParameters['id']}'),
      ),
      GoRoute(
        path: '/order/:id/rate',
        builder: (_, s) => RateOrderScreen(orderId: s.pathParameters['id']!),
      ),
      GoRoute(path: '/addresses', builder: (_, _) => const AddressesScreen()),
      GoRoute(path: '/favourites', builder: (_, _) => const FavouritesScreen()),
      GoRoute(
        path: '/addresses/new',
        builder: (_, s) => AddressFormScreen(returnTo: s.uri.queryParameters['returnTo']),
      ),
      GoRoute(path: '/notifications', builder: (_, _) => const CustomerNotificationsScreen()),
      GoRoute(path: '/profile', builder: (_, _) => const EditProfileScreen()),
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
  // A tapped phone notification about an order opens that order.
  ref.read(pushProvider.notifier).onOpen = (m) {
    final conversation = m.data['conversationId'];
    if (conversation != null) {
      ref.invalidate(supportConversationProvider(conversation)); // show the new reply even if it is already open
      router.go('/account');
      unawaited(router.push('/support/$conversation'));
      return;
    }
    final order = m.data['orderId'];
    router.go('/home');
    if (order != null) unawaited(router.push(m.type == 'DELIVERY_MESSAGE' ? '/order/$order/chat' : '/order/$order'));
  };
  ref.onDispose(() {
    router.dispose();
    refresh.dispose();
  });
  return router;
});

/// What people in this app usually write to support about.
const supportTopics = [
  SupportTopic('ORDER', 'An order', Icons.receipt_long_rounded),
  SupportTopic('DELIVERY', 'Delivery', Icons.two_wheeler_rounded),
  SupportTopic('PAYMENT', 'Payment or refund', Icons.payments_outlined),
  SupportTopic('ACCOUNT', 'My account', Icons.person_outline_rounded),
  SupportTopic('OTHER', 'Something else', Icons.help_outline_rounded),
];
