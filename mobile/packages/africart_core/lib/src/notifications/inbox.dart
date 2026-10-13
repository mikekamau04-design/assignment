import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../auth/auth_controller.dart';
import '../format.dart';
import '../models/account.dart';
import '../realtime/live_client.dart';
import '../widgets/states.dart';

/// This app's notification inbox, refreshed when a live notification arrives.
final inboxProvider = AsyncNotifierProvider<InboxController, Inbox>(InboxController.new);

class InboxController extends AsyncNotifier<Inbox> {
  @override
  Future<Inbox> build() async {
    if (ref.watch(currentUserProvider) == null) return const Inbox(items: [], unread: 0);
    final sub = ref.watch(liveClientProvider).notifications.listen((_) => ref.invalidateSelf());
    ref.onDispose(sub.cancel);
    final res = await ref.watch(apiClientProvider).get('/notifications', query: {'limit': 50});
    return Inbox.fromJson(res.data);
  }

  Future<void> markRead(String id) async {
    await ref.read(apiClientProvider).post('/notifications/read', {
      'ids': [id],
    });
    ref.invalidateSelf();
  }

  Future<void> markAllRead() async {
    await ref.read(apiClientProvider).post('/notifications/read-all');
    ref.invalidateSelf();
  }
}

final unreadCountProvider = Provider<int>((ref) => ref.watch(inboxProvider).value?.unread ?? 0);

/// The inbox screen, the same in every app. [onOpen] decides where a notification leads.
class NotificationsScreen extends ConsumerWidget {
  const NotificationsScreen({super.key, required this.onOpen, this.iconFor});
  final void Function(BuildContext context, AppNotification n) onOpen;
  final IconData Function(String type)? iconFor;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final inbox = ref.watch(inboxProvider);
    return Scaffold(
      appBar: AppBar(
        title: const Text('Notifications'),
        actions: [
          if ((inbox.value?.unread ?? 0) > 0)
            TextButton(onPressed: () => ref.read(inboxProvider.notifier).markAllRead(), child: const Text('Mark all read')),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () async => ref.invalidate(inboxProvider),
        child: AsyncView(
          value: inbox,
          onRetry: () => ref.invalidate(inboxProvider),
          isEmpty: (i) => i.items.isEmpty,
          empty: const EmptyView(icon: Icons.notifications_none_rounded, title: 'No notifications', message: 'Updates will appear here.'),
          data: (i) => ListView.separated(
            itemCount: i.items.length,
            separatorBuilder: (_, _) => const Divider(height: 1),
            itemBuilder: (_, k) {
              final n = i.items[k];
              return ListTile(
                tileColor: n.isRead ? null : Theme.of(context).colorScheme.primaryContainer.withValues(alpha: .35),
                leading: Icon(iconFor?.call(n.type) ?? Icons.notifications_none_rounded),
                title: Text(n.title, style: TextStyle(fontWeight: n.isRead ? FontWeight.normal : FontWeight.w700)),
                subtitle: Text(n.body),
                trailing: Text(timeAgo(n.createdAt), style: Theme.of(context).textTheme.bodySmall),
                onTap: () {
                  if (!n.isRead) ref.read(inboxProvider.notifier).markRead(n.id);
                  onOpen(context, n);
                },
              );
            },
          ),
        ),
      ),
    );
  }
}
