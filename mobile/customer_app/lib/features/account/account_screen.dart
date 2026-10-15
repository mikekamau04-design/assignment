import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

class AccountScreen extends ConsumerWidget {
  const AccountScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final user = ref.watch(currentUserProvider);
    final unread = ref.watch(unreadCountProvider);
    if (user == null) return const Scaffold(body: LoadingView());
    return Scaffold(
      appBar: AppBar(title: const Text('Account')),
      body: ListView(
        padding: const EdgeInsets.symmetric(vertical: 8),
        children: [
          ListTile(
            leading: CircleAvatar(radius: 26, child: Text(user.firstName.isEmpty ? '?' : user.firstName[0].toUpperCase())),
            title: Text(user.fullName, style: const TextStyle(fontWeight: FontWeight.w700)),
            subtitle: Text('${user.email}\n${user.phone}'),
            isThreeLine: true,
          ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Wrap(
              spacing: 8,
              children: [
                StatusChip(user.emailVerified ? 'ACTIVE' : 'PENDING', label: user.emailVerified ? 'Email verified' : 'Email not verified'),
                StatusChip(user.phoneVerified ? 'ACTIVE' : 'PENDING', label: user.phoneVerified ? 'Phone verified' : 'Phone not verified'),
              ],
            ),
          ),
          const Divider(height: 32),
          if (!user.emailVerified)
            ListTile(
              leading: const Icon(Icons.mark_email_unread_outlined),
              title: const Text('Verify your email'),
              subtitle: const Text('Needed to place orders'),
              onTap: () => context.push('/verify-email?next=/account'),
            ),
          ListTile(
            leading: const Icon(Icons.favorite_border_rounded),
            title: const Text('Favourites'),
            subtitle: const Text('Saved products and shops'),
            trailing: const Icon(Icons.chevron_right_rounded),
            onTap: () => context.push('/favourites'),
          ),
          ListTile(
            leading: const Icon(Icons.place_outlined),
            title: const Text('Delivery addresses'),
            trailing: const Icon(Icons.chevron_right_rounded),
            onTap: () => context.push('/addresses'),
          ),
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
          ListTile(
            leading: const Icon(Icons.person_outline_rounded),
            title: const Text('Edit profile'),
            trailing: const Icon(Icons.chevron_right_rounded),
            onTap: () => context.push('/profile'),
          ),
          ListTile(
            leading: const Icon(Icons.lock_outline_rounded),
            title: const Text('Change password'),
            trailing: const Icon(Icons.chevron_right_rounded),
            onTap: () => context.push('/change-password'),
          ),
          const ThemeModeTile(),
          const Divider(height: 32),
          ListTile(
            leading: const Icon(Icons.logout_rounded),
            title: const Text('Sign out'),
            onTap: () async {
              if (await confirm(context, title: 'Sign out?', message: 'You can sign in again any time.', confirmLabel: 'Sign out')) {
                await ref.read(authProvider.notifier).signOut();
              }
            },
          ),
          ListTile(
            leading: const Icon(Icons.delete_forever_outlined, color: AfriCartColors.bad),
            title: const Text('Delete my account', style: TextStyle(color: AfriCartColors.bad)),
            onTap: () => showDialog<void>(context: context, builder: (_) => const _DeleteAccountDialog()),
          ),
        ],
      ),
    );
  }
}

/// Kenya Data Protection Act: the right to erasure. Needs the password and typing DELETE.
class _DeleteAccountDialog extends ConsumerStatefulWidget {
  const _DeleteAccountDialog();
  @override
  ConsumerState<_DeleteAccountDialog> createState() => _DeleteAccountDialogState();
}

class _DeleteAccountDialogState extends ConsumerState<_DeleteAccountDialog> {
  final _password = TextEditingController();
  final _confirmText = TextEditingController();
  bool _busy = false;
  Object? _error;

  @override
  void dispose() {
    _password.dispose();
    _confirmText.dispose();
    super.dispose();
  }

  Future<void> _delete() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(accountRepositoryProvider).deleteAccount(_password.text);
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Delete your account?'),
    content: SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text(
            'Your personal details are removed for good. Records of past orders and payments are kept without your name, as the law requires.',
          ),
          Gap.m,
          FormErrorBanner(_error),
          PasswordField(controller: _password, label: 'Your password'),
          Gap.m,
          TextField(
            controller: _confirmText,
            onChanged: (_) => setState(() {}),
            decoration: const InputDecoration(labelText: 'Type DELETE to confirm'),
          ),
        ],
      ),
    ),
    actions: [
      TextButton(onPressed: () => Navigator.pop(context), child: const Text('Keep my account')),
      FilledButton(
        style: FilledButton.styleFrom(backgroundColor: AfriCartColors.bad, minimumSize: const Size(0, 44)),
        onPressed: _busy || _confirmText.text.trim() != 'DELETE' || _password.text.isEmpty ? null : _delete,
        child: Text(_busy ? 'Deleting…' : 'Delete account'),
      ),
    ],
  );
}
