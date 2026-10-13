import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/api_exception.dart';
import '../auth/auth_controller.dart';
import '../format.dart';
import '../models/json.dart';
import '../realtime/live_client.dart';
import '../widgets/states.dart';

/// Support chat with AfriCart: the same screens in the customer, seller and rider
/// apps. Each app only sees its own conversations (the server keeps them apart).

class SupportMessage {
  const SupportMessage({required this.id, required this.fromSupport, required this.body, required this.createdAt, this.agentName});
  factory SupportMessage.fromJson(Json j) => SupportMessage(
    id: '${j['id']}',
    fromSupport: j['from'] == 'SUPPORT',
    agentName: asStringOrNull(j['agentName']),
    body: '${j['body']}',
    createdAt: asDate(j['createdAt']) ?? DateTime.now(),
  );
  final String id;
  final bool fromSupport;
  final String? agentName;
  final String body;
  final DateTime createdAt;
}

class SupportConversation {
  const SupportConversation({
    required this.id,
    required this.topic,
    required this.subject,
    required this.isOpen,
    required this.lastMessageAt,
    this.lastMessage,
    this.lastFromSupport = false,
    this.unread = 0,
    this.messages = const [],
  });
  factory SupportConversation.fromJson(Json j) {
    final last = j['lastMessage'] == null ? null : asJson(j['lastMessage']);
    return SupportConversation(
      id: '${j['id']}',
      topic: '${j['topic']}',
      subject: '${j['subject']}',
      isOpen: j['status'] == 'OPEN',
      lastMessage: last == null ? null : '${last['body']}',
      lastFromSupport: last?['from'] == 'SUPPORT',
      lastMessageAt: asDate(j['lastMessageAt']) ?? DateTime.now(),
      unread: asInt(j['unread']),
      messages: asJsonList(j['messages']).map(SupportMessage.fromJson).toList(),
    );
  }
  final String id;
  final String topic;
  final String subject;
  final bool isOpen;
  final String? lastMessage;
  final bool lastFromSupport;
  final DateTime lastMessageAt;
  final int unread;
  final List<SupportMessage> messages;
}

/// A topic the person can pick when writing (labels suit each app).
class SupportTopic {
  const SupportTopic(this.code, this.label, this.icon);
  final String code; // ORDER | PAYMENT | DELIVERY | ACCOUNT | SHOP | OTHER
  final String label;
  final IconData icon;
}

/// My conversations in this app; refreshed by live support events.
final supportConversationsProvider = FutureProvider.autoDispose<List<SupportConversation>>((ref) async {
  final sub = ref.watch(liveClientProvider).support.listen((_) => ref.invalidateSelf());
  ref.onDispose(sub.cancel);
  final res = await ref.watch(apiClientProvider).get('/support/conversations');
  return res.list.map(SupportConversation.fromJson).toList();
});

/// Support replies waiting to be read (for a badge on the Help entry).
final supportUnreadProvider = Provider.autoDispose<int>(
  (ref) => (ref.watch(supportConversationsProvider).value ?? const []).fold(0, (n, c) => n + c.unread),
);

/// One conversation with its messages. Opening it marks support's replies read.
final supportConversationProvider = FutureProvider.autoDispose.family<SupportConversation, String>((ref, id) async {
  final sub = ref.watch(liveClientProvider).support.where((e) => e.conversationId == id).listen((_) => ref.invalidateSelf());
  ref.onDispose(sub.cancel);
  final res = await ref.watch(apiClientProvider).get('/support/conversations/$id');
  return SupportConversation.fromJson(res.json);
});

/// "Help & support": my conversations, newest first, and a button to write.
class SupportScreen extends ConsumerWidget {
  const SupportScreen({super.key, required this.topics, this.intro, this.openConversation = openSupportConversation});
  final List<SupportTopic> topics;
  final String? intro;

  /// How a conversation opens; apps with a router pass their own (e.g. push '/support/{id}')
  /// so a tapped notification can find and replace it.
  final void Function(BuildContext context, String id) openConversation;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final list = ref.watch(supportConversationsProvider);
    Future<void> write() async {
      final id = await Navigator.of(context).push<String>(MaterialPageRoute(builder: (_) => NewSupportScreen(topics: topics)));
      if (id != null && context.mounted) {
        ref.invalidate(supportConversationsProvider);
        openConversation(context, id);
      }
    }

    return Scaffold(
      appBar: AppBar(title: const Text('Help & support')),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: write,
        icon: const Icon(Icons.edit_rounded),
        label: const Text('New message'),
      ),
      body: RefreshIndicator(
        onRefresh: () async => ref.invalidate(supportConversationsProvider),
        child: AsyncView(
          value: list,
          onRetry: () => ref.invalidate(supportConversationsProvider),
          isEmpty: (l) => l.isEmpty,
          empty: EmptyView(
            icon: Icons.support_agent_rounded,
            art: 'support',
            title: 'How can we help?',
            message: intro ?? 'Write to the AfriCart team. We usually answer within a few hours, and you will get a notification.',
            action: FilledButton.icon(onPressed: write, icon: const Icon(Icons.edit_rounded), label: const Text('Write to support')),
          ),
          data: (l) => ListView.separated(
            padding: const EdgeInsets.only(bottom: 96),
            itemCount: l.length,
            separatorBuilder: (_, _) => const Divider(height: 1),
            itemBuilder: (_, i) {
              final c = l[i];
              final topic = topics.where((t) => t.code == c.topic).firstOrNull;
              final scheme = Theme.of(context).colorScheme;
              return ListTile(
                leading: CircleAvatar(
                  backgroundColor: c.isOpen ? scheme.primaryContainer : scheme.surfaceContainerHighest,
                  child: Icon(
                    topic?.icon ?? Icons.chat_bubble_outline_rounded,
                    color: c.isOpen ? scheme.onPrimaryContainer : scheme.outline,
                  ),
                ),
                title: Text(c.subject, style: TextStyle(fontWeight: c.unread > 0 ? FontWeight.w700 : FontWeight.w500)),
                subtitle: Text(
                  '${c.lastFromSupport ? 'AfriCart: ' : 'You: '}${c.lastMessage ?? ''}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
                trailing: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  crossAxisAlignment: CrossAxisAlignment.end,
                  children: [
                    Text(timeAgo(c.lastMessageAt), style: Theme.of(context).textTheme.bodySmall),
                    const SizedBox(height: 4),
                    if (c.unread > 0)
                      Badge(label: Text('${c.unread}'))
                    else if (!c.isOpen)
                      Text('Resolved', style: Theme.of(context).textTheme.labelSmall?.copyWith(color: scheme.outline)),
                  ],
                ),
                onTap: () => openConversation(context, c.id),
              );
            },
          ),
        ),
      ),
    );
  }
}

/// Start a conversation: what it is about, a short title and the message.
class NewSupportScreen extends ConsumerStatefulWidget {
  const NewSupportScreen({super.key, required this.topics});
  final List<SupportTopic> topics;

  @override
  ConsumerState<NewSupportScreen> createState() => _NewSupportScreenState();
}

class _NewSupportScreenState extends ConsumerState<NewSupportScreen> {
  final _form = GlobalKey<FormState>();
  final _subject = TextEditingController();
  final _message = TextEditingController();
  late String _topic = widget.topics.first.code;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _subject.dispose();
    _message.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    if (!_form.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final res = await ref.read(apiClientProvider).post('/support/conversations', {
        'topic': _topic,
        'subject': _subject.text.trim(),
        'message': _message.text.trim(),
      });
      if (mounted) Navigator.of(context).pop('${res.json['id']}');
    } on ApiException catch (e) {
      setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Write to support')),
      body: Form(
        key: _form,
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Text('What is it about?', style: Theme.of(context).textTheme.titleSmall),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final t in widget.topics)
                  ChoiceChip(
                    avatar: Icon(t.icon, size: 18),
                    label: Text(t.label),
                    selected: _topic == t.code,
                    onSelected: (_) => setState(() => _topic = t.code),
                  ),
              ],
            ),
            const SizedBox(height: 16),
            TextFormField(
              controller: _subject,
              maxLength: 120,
              textCapitalization: TextCapitalization.sentences,
              decoration: const InputDecoration(labelText: 'Title', hintText: 'e.g. Order AFC-1042 is missing an item'),
              validator: (v) => (v ?? '').trim().length < 3 ? 'Give it a short title' : null,
            ),
            const SizedBox(height: 8),
            TextFormField(
              controller: _message,
              minLines: 4,
              maxLines: 8,
              maxLength: 2000,
              textCapitalization: TextCapitalization.sentences,
              decoration: const InputDecoration(labelText: 'Message', alignLabelWithHint: true),
              validator: (v) => (v ?? '').trim().isEmpty ? 'Write a message' : null,
            ),
            Text(
              'Never share your password or M-Pesa PIN. AfriCart staff will never ask for them.',
              style: Theme.of(context).textTheme.bodySmall,
            ),
            if (_error != null) ...[
              const SizedBox(height: 12),
              Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
            ],
            const SizedBox(height: 16),
            FilledButton.icon(
              onPressed: _busy ? null : _send,
              icon: _busy
                  ? const SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2))
                  : const Icon(Icons.send_rounded),
              label: const Text('Send'),
            ),
          ],
        ),
      ),
    );
  }
}

/// The conversation: bubbles (mine on the right) and a message box.
class SupportChatScreen extends ConsumerStatefulWidget {
  const SupportChatScreen({super.key, required this.conversationId});
  final String conversationId;

  @override
  ConsumerState<SupportChatScreen> createState() => _SupportChatScreenState();
}

class _SupportChatScreenState extends ConsumerState<SupportChatScreen> {
  final _text = TextEditingController();
  bool _busy = false;

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final body = _text.text.trim();
    if (body.isEmpty) return;
    setState(() => _busy = true);
    try {
      await ref.read(apiClientProvider).post('/support/conversations/${widget.conversationId}/messages', {'body': body});
      _text.clear();
      ref.invalidate(supportConversationProvider(widget.conversationId));
      ref.invalidate(supportConversationsProvider);
    } on ApiException catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.message)));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final conv = ref.watch(supportConversationProvider(widget.conversationId));
    final scheme = Theme.of(context).colorScheme;
    return Scaffold(
      appBar: AppBar(title: Text(conv.value?.subject ?? 'Support')),
      body: Column(
        children: [
          if (conv.value != null && !conv.value!.isOpen)
            MaterialBanner(
              content: const Text('This conversation was marked resolved. Write again if you still need help.'),
              leading: const Icon(Icons.check_circle_outline_rounded),
              actions: const [SizedBox.shrink()],
            ),
          Expanded(
            child: AsyncView(
              value: conv,
              onRetry: () => ref.invalidate(supportConversationProvider(widget.conversationId)),
              data: (c) => ListView.builder(
                reverse: true, // newest at the bottom, next to the message box
                padding: const EdgeInsets.all(12),
                itemCount: c.messages.length,
                itemBuilder: (_, i) {
                  final m = c.messages[c.messages.length - 1 - i];
                  final mine = !m.fromSupport;
                  return Align(
                    alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
                    child: Container(
                      margin: const EdgeInsets.symmetric(vertical: 4),
                      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                      constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * .78),
                      decoration: BoxDecoration(
                        color: mine ? scheme.primary : scheme.surfaceContainerHighest,
                        borderRadius: BorderRadius.only(
                          topLeft: const Radius.circular(18),
                          topRight: const Radius.circular(18),
                          bottomLeft: Radius.circular(mine ? 18 : 4),
                          bottomRight: Radius.circular(mine ? 4 : 18),
                        ),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          if (!mine)
                            Text(
                              '${m.agentName ?? 'AfriCart'} · AfriCart support',
                              style: Theme.of(context).textTheme.labelSmall?.copyWith(color: scheme.primary, fontWeight: FontWeight.w700),
                            ),
                          Text(m.body, style: TextStyle(color: mine ? scheme.onPrimary : scheme.onSurface)),
                          const SizedBox(height: 2),
                          Text(
                            formatTime(m.createdAt),
                            style: Theme.of(context).textTheme.labelSmall
                                ?.copyWith(color: (mine ? scheme.onPrimary : scheme.onSurface).withValues(alpha: .7)),
                          ),
                        ],
                      ),
                    ),
                  );
                },
              ),
            ),
          ),
          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(12, 4, 8, 8),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Expanded(
                    child: TextField(
                      controller: _text,
                      minLines: 1,
                      maxLines: 5,
                      maxLength: 2000,
                      textCapitalization: TextCapitalization.sentences,
                      decoration: const InputDecoration(hintText: 'Write a message', counterText: ''),
                    ),
                  ),
                  const SizedBox(width: 4),
                  IconButton.filled(tooltip: 'Send', onPressed: _busy ? null : _send, icon: const Icon(Icons.send_rounded)),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// Opens a conversation (e.g. from a "support replied" notification).
void openSupportConversation(BuildContext context, String id) =>
    unawaited(Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => SupportChatScreen(conversationId: id))));
