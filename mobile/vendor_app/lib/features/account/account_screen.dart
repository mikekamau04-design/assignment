import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/models.dart';
import '../../data/vendor.dart';

class AccountScreen extends ConsumerWidget {
  const AccountScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final user = ref.watch(currentUserProvider);
    final vendor = ref.watch(vendorProvider).value;
    final unread = ref.watch(unreadCountProvider);
    if (user == null) return const Scaffold(body: LoadingView());
    return Scaffold(
      appBar: AppBar(title: const Text('Account')),
      body: ListView(
        padding: const EdgeInsets.symmetric(vertical: 8),
        children: [
          ListTile(
            leading: NetImage(vendor?.logoUrl, width: 52, height: 52, icon: Icons.storefront_outlined),
            title: Text(vendor?.shopName ?? user.fullName, style: const TextStyle(fontWeight: FontWeight.w700)),
            subtitle: Text('${user.fullName}\n${user.email}'),
            isThreeLine: true,
          ),
          if (vendor != null)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  StatusChip(vendor.status, label: vendorStatusText[vendor.status]),
                  StatusChip(
                    user.emailVerified ? 'ACTIVE' : 'PENDING',
                    label: user.emailVerified ? 'Email verified' : 'Email not verified',
                  ),
                ],
              ),
            ),
          const Divider(height: 32),
          ListTile(
            leading: const Icon(Icons.local_offer_outlined),
            title: const Text('Promo codes'),
            subtitle: const Text('Discounts for your customers'),
            trailing: const Icon(Icons.chevron_right_rounded),
            onTap: () => context.push('/promo-codes'),
          ),
          if (!user.emailVerified)
            ListTile(
              leading: const Icon(Icons.mark_email_unread_outlined),
              title: const Text('Verify your email'),
              onTap: () => context.push('/verify-email'),
            ),
          _link(context, Icons.storefront_outlined, 'Shop profile', 'Photos, opening hours, location', '/shop'),
          _link(context, Icons.store_mall_directory_outlined, 'Branches', 'Your shops in other places', '/branches'),
          _link(context, Icons.star_outline_rounded, 'Ratings and reviews', null, '/reviews'),
          _link(context, Icons.description_outlined, 'Application and documents', null, '/documents'),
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
          ListTile(
            leading: const Icon(Icons.logout_rounded),
            title: const Text('Sign out'),
            onTap: () async {
              if (await confirm(
                context,
                title: 'Sign out?',
                message: 'New-order alerts stop on this phone until you sign in again.',
                confirmLabel: 'Sign out',
              )) {
                await ref.read(authProvider.notifier).signOut();
              }
            },
          ),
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
