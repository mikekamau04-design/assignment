import 'dart:async';

import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'features/account/account_screen.dart';
import 'features/account/documents_screen.dart';
import 'features/account/vehicle_screen.dart';
import 'features/auth/register_screen.dart';
import 'features/auth/welcome_screen.dart';
import 'features/delivery/delivery_screen.dart';
import 'features/history/history_screen.dart';
import 'features/home/dashboard_screen.dart';
import 'features/shell.dart';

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
          subtitle: 'Sign in to deliver with AfriCart.',
          registerLabel: 'New rider? Register',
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
          why: 'Verify your email so AfriCart can reach you about your verification and payouts.',
          onDone: () => c.go('/home'),
        ),
      ),
      StatefulShellRoute.indexedStack(
        builder: (_, _, shell) => RiderShell(shell: shell),
        branches: [
          StatefulShellBranch(
            routes: [GoRoute(path: '/home', builder: (_, _) => const DashboardScreen())],
          ),
          StatefulShellBranch(
            routes: [GoRoute(path: '/history', builder: (_, _) => const HistoryScreen())],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: '/earnings',
                builder: (_, _) => const EarningsScreen(emptyMessage: 'Earnings appear when you complete a delivery.'),
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [GoRoute(path: '/account', builder: (_, _) => const AccountScreen())],
          ),
        ],
      ),
      GoRoute(path: '/delivery', builder: (_, _) => const DeliveryScreen()),
      GoRoute(
        path: '/delivery/chat/:id',
        builder: (_, s) => DeliveryChatScreen(basePath: '/deliveries/${s.pathParameters['id']}', title: 'Chat with the customer'),
      ),
      GoRoute(path: '/vehicle', builder: (_, _) => const VehicleScreen()),
      GoRoute(path: '/documents', builder: (_, _) => const DocumentsScreen()),
      GoRoute(
        path: '/ratings',
        builder: (_, _) => const ReviewsScreen(source: ReviewSource.rider, emptyMessage: 'Customers can rate you after a delivery.'),
      ),
      GoRoute(
        path: '/notifications',
        builder: (_, _) => NotificationsScreen(
          iconFor: (t) => switch (t) {
            'DELIVERY_OFFER' => Icons.notifications_active_outlined,
            'DELIVERY_ASSIGNED' || 'DELIVERY_REASSIGNED' || 'PICKUP_REMINDER' => Icons.two_wheeler_rounded,
            'EARNINGS_CREDITED' || 'WITHDRAWAL_PAID' => Icons.payments_outlined,
            'NEW_RATING' => Icons.star_outline_rounded,
            'SUPPORT_REPLY' => Icons.support_agent_rounded,
            'DELIVERY_MESSAGE' => Icons.chat_bubble_outline_rounded,
            _ => Icons.notifications_none_rounded,
          },
          onOpen: (c, n) {
            if (n.data['conversationId'] != null) {
              c.push('/support/${n.data['conversationId']}');
            } else if (n.type == 'DELIVERY_MESSAGE' && n.data['deliveryId'] != null) {
              c.push('/delivery/chat/${n.data['deliveryId']}');
            } else if (n.type == 'DELIVERY_OFFER') {
              c.go('/home');
            } else if (n.data['deliveryId'] != null) {
              c.push('/delivery');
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
  // A tapped phone notification: a request opens the dashboard, anything about a delivery opens it.
  ref.read(pushProvider.notifier).onOpen = (m) {
    final conversation = m.data['conversationId'];
    if (conversation != null) {
      ref.invalidate(supportConversationProvider(conversation)); // show the new reply even if it is already open
      router.go('/account');
      unawaited(router.push('/support/$conversation'));
      return;
    }
    if (m.type == 'DELIVERY_MESSAGE' && m.data['deliveryId'] != null) {
      router.go('/home');
      unawaited(router.push('/delivery/chat/${m.data['deliveryId']}'));
    } else if (m.type == 'DELIVERY_OFFER') {
      router.go('/home');
    } else if (m.data['deliveryId'] != null) {
      router.go('/home');
      unawaited(router.push('/delivery'));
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
  SupportTopic('DELIVERY', 'A delivery', Icons.two_wheeler_rounded),
  SupportTopic('PAYMENT', 'Earnings and payouts', Icons.payments_outlined),
  SupportTopic('ACCOUNT', 'My account', Icons.person_outline_rounded),
  SupportTopic('OTHER', 'Something else', Icons.help_outline_rounded),
];
