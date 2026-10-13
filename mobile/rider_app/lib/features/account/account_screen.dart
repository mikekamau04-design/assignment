import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/models.dart';
import '../../data/rider.dart';

class AccountScreen extends ConsumerWidget {
  const AccountScreen({super.key});

  Future<void> _signOut(BuildContext context, WidgetRef ref) async {
    final rider = ref.read(riderProvider).value;
    if (rider != null && rider.onDelivery) {
      return showMessage(context, 'Finish your delivery before signing out.');
    }
    if (!await confirm(
      context,
      title: 'Sign out?',
      message: 'You will go offline and stop receiving delivery requests on this phone.',
      confirmLabel: 'Sign out',
    )) {
      return;
    }
    try {
      // Offline first: otherwise the API would keep offering this rider deliveries.
      if (rider != null && rider.isOnline) await ref.read(riderProvider.notifier).goOffline();
    } catch (_) {
      // Sign out anyway; the API marks silent riders as stale and stops offering them work.
    }
    await ref.read(authProvider.notifier).signOut();
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final user = ref.watch(currentUserProvider);
    final rider = ref.watch(riderProvider).value;
    final unread = ref.watch(unreadCountProvider);
    if (user == null) return const Scaffold(body: LoadingView());
    return Scaffold(
      appBar: AppBar(title: const Text('Account')),
      body: ListView(
        padding: const EdgeInsets.symmetric(vertical: 8),
        children: [
          ListTile(
            leading: NetImage(rider?.photoUrl, width: 56, height: 56, radius: 28, icon: Icons.person_outline_rounded),
            title: Text(user.fullName, style: const TextStyle(fontWeight: FontWeight.w700)),
            subtitle: Text(
              [user.email, if (rider != null) rider.vehicle.summary.isEmpty ? rider.vehicle.label : rider.vehicle.summary].join('\n'),
            ),
            isThreeLine: true,
          ),
          if (rider != null)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  StatusChip(rider.status, label: riderStatusText[rider.status]),
                  StatusChip(
                    user.emailVerified ? 'ACTIVE' : 'PENDING',
                    label: user.emailVerified ? 'Email verified' : 'Email not verified',
                  ),
                  if (rider.rating.count > 0) RatingBadge(rider.rating),
                ],
              ),
            ),
          const Divider(height: 32),
          if (!user.emailVerified)
            ListTile(
              leading: const Icon(Icons.mark_email_unread_outlined),
              title: const Text('Verify your email'),
              onTap: () => context.push('/verify-email'),
            ),
          _link(context, Icons.two_wheeler_outlined, 'Vehicle', rider?.vehicle.label, '/vehicle'),
          _link(context, Icons.star_outline_rounded, 'Ratings and reviews', null, '/ratings'),
          _link(context, Icons.description_outlined, 'Verification and documents', null, '/documents'),
          ListTile(
            leading: Badge(isLabelVisible: unread > 0, label: Text('$unread'), child: const Icon(Icons.notifications_none_rounded)),
            title: const Text('Notifications'),
            trailing: const Icon(Icons.chevron_right_rounded),
            onTap: () => context.push('/notifications'),
          ),
          ListTile(
            leading: Badge(
              isLabelVisible: ref.watch(supportUnreadProvider) > 0,
              label: Text('${ref.watch(supportUnreadProvider)}'),
              child: const Icon(Icons.support_agent_rounded),
            ),
            title: const Text('Help & support'),
            subtitle: const Text('Chat with the AfriCart team'),
            trailing: const Icon(Icons.chevron_right_rounded),
            onTap: () => context.push('/support'),
          ),
          _link(context, Icons.lock_outline_rounded, 'Change password', null, '/change-password'),
          const ThemeModeTile(),
          const Divider(height: 32),
          ListTile(leading: const Icon(Icons.logout_rounded), title: const Text('Sign out'), onTap: () => _signOut(context, ref)),
        ],
      ),
    );
  }

  Widget _link(BuildContext context, IconData icon, String title, String? subtitle, String to) => ListTile(
    leading: Icon(icon),
    title: Text(title),
    subtitle: subtitle == null ? null : Text(subtitle),
    trailing: const Icon(Icons.chevron_right_rounded),
    onTap: () => context.push(to),
  );
}
