import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../auth/auth_controller.dart';
import '../format.dart';
import '../models/json.dart';
import '../realtime/live_client.dart';
import '../widgets/states.dart';

/// Rider <-> customer chat during a delivery (UPDATE-11). Neither sees the other's phone
/// number: messages stay in the apps, and calls go through AfriCart's virtual number.
///
/// [basePath] is `/orders/<orderId>` in the customer app and `/deliveries/<deliveryId>`
/// in the rider app; the server works out who is on the other side.

class DeliveryMessage {
  const DeliveryMessage({required this.id, required this.mine, required this.body, required this.createdAt, this.read = false});
  factory DeliveryMessage.fromJson(Json j) => DeliveryMessage(
    id: '${j['id']}',
    mine: j['from'] == 'ME',
    body: '${j['body']}',
    createdAt: asDate(j['createdAt']) ?? DateTime.now(),
    read: j['readAt'] != null,
  );
  final String id;
  final bool mine;
  final String body;
  final DateTime createdAt;
  final bool read;
}

class DeliveryChat {
  const DeliveryChat({required this.open, required this.canCall, required this.messages, this.withName, this.withRole});
  factory DeliveryChat.fromJson(Object? json) {
    final j = asJson(json);
    final w = asJson(j['with']);
    return DeliveryChat(
      open: asBool(j['open']),
      canCall: asBool(j['canCall']),
      withName: asStringOrNull(w['name']),
      withRole: asStringOrNull(w['role']),
      messages: asJsonList(j['messages']).map(DeliveryMessage.fromJson).toList(),
    );
  }
  final bool open;
  final bool canCall;
  final String? withName;

  /// RIDER or CUSTOMER: who the other person is.
  final String? withRole;
  final List<DeliveryMessage> messages;
}

final deliveryChatProvider = FutureProvider.autoDispose.family<DeliveryChat, String>((ref, basePath) async {
  // A new message from the other side refreshes the conversation.
  final sub = ref.watch(liveClientProvider).deliveryMessages.listen((_) => ref.invalidateSelf());
  ref.onDispose(sub.cancel);
  return DeliveryChat.fromJson((await ref.watch(apiClientProvider).get('$basePath/messages')).data);
});

/// Asks AfriCart to connect a masked call: the user's own phone rings first.
Future<void> startMaskedCall(BuildContext context, WidgetRef ref, String basePath) async {
  try {
    final res = await ref.read(apiClientProvider).post('$basePath/call', null);
    if (context.mounted) {
      await showDialog<void>(
        context: context,
        builder: (d) => AlertDialog(
          icon: const Icon(Icons.phone_in_talk_rounded),
          title: const Text('Calling you now'),
          content: Text(res.message ?? 'Answer your phone, and we will connect the call. Your numbers stay private.'),
          actions: [TextButton(onPressed: () => Navigator.pop(d), child: const Text('OK'))],
        ),
      );
    }
  } catch (e) {
    if (context.mounted) showError(context, e);
  }
}

/// "Call" (masked) and "Message" buttons for the other side of a delivery.
class ContactButtons extends ConsumerWidget {
  const ContactButtons({super.key, required this.basePath, required this.onMessage, this.callLabel = 'Call'});
  final String basePath;

  /// Opens [DeliveryChatScreen] for this delivery (each app has its own route).
  final VoidCallback onMessage;
  final String callLabel;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final chat = ref.watch(deliveryChatProvider(basePath)).value;
    final unread = chat?.messages.where((m) => !m.mine && !m.read).length ?? 0;
    return Wrap(
      spacing: 8,
      runSpacing: 8,
      children: [
        if (chat?.canCall ?? true)
          OutlinedButton.icon(
            onPressed: () => startMaskedCall(context, ref, basePath),
            icon: const Icon(Icons.call_rounded),
            label: Text(callLabel),
          ),
        OutlinedButton.icon(
          onPressed: onMessage,
          icon: Badge(isLabelVisible: unread > 0, label: Text('$unread'), child: const Icon(Icons.chat_bubble_outline_rounded)),
          label: const Text('Message'),
        ),
      ],
    );
  }
}

class DeliveryChatScreen extends ConsumerStatefulWidget {
  const DeliveryChatScreen({super.key, required this.basePath, this.title});
  final String basePath;
  final String? title;

  @override
  ConsumerState<DeliveryChatScreen> createState() => _DeliveryChatScreenState();
}

class _DeliveryChatScreenState extends ConsumerState<DeliveryChatScreen> {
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
      await ref.read(apiClientProvider).post('${widget.basePath}/messages', {'body': body});
      _text.clear();
      ref.invalidate(deliveryChatProvider(widget.basePath));
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final chat = ref.watch(deliveryChatProvider(widget.basePath));
    final c = chat.value;
    final scheme = Theme.of(context).colorScheme;
    final who = c?.withName ?? (c?.withRole == 'RIDER' ? 'your rider' : 'the customer');
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.title ?? 'Chat with $who'),
        actions: [
          if (c != null && c.canCall)
            IconButton(
              tooltip: 'Call (your number stays private)',
              icon: const Icon(Icons.call_rounded),
              onPressed: () => startMaskedCall(context, ref, widget.basePath),
            ),
        ],
      ),
      body: Column(
        children: [
          const MaterialBanner(
            content: Text('Phone numbers stay private: messages and calls go through AfriCart.'),
            leading: Icon(Icons.lock_outline_rounded),
            actions: [SizedBox.shrink()],
          ),
          Expanded(
            child: AsyncView(
              value: chat,
              onRetry: () => ref.invalidate(deliveryChatProvider(widget.basePath)),
              data: (c) => c.messages.isEmpty
                  ? Center(child: Text('No messages yet. Say hello to $who.'))
                  : ListView.builder(
                      reverse: true, // newest at the bottom, next to the message box
                      padding: const EdgeInsets.all(12),
                      itemCount: c.messages.length,
                      itemBuilder: (_, i) {
                        final m = c.messages[c.messages.length - 1 - i];
                        return Align(
                          alignment: m.mine ? Alignment.centerRight : Alignment.centerLeft,
                          child: Container(
                            margin: const EdgeInsets.symmetric(vertical: 4),
                            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                            constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * .78),
                            decoration: BoxDecoration(
                              color: m.mine ? scheme.primary : scheme.surfaceContainerHighest,
                              borderRadius: BorderRadius.only(
                                topLeft: const Radius.circular(18),
                                topRight: const Radius.circular(18),
                                bottomLeft: Radius.circular(m.mine ? 18 : 4),
                                bottomRight: Radius.circular(m.mine ? 4 : 18),
                              ),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(m.body, style: TextStyle(color: m.mine ? scheme.onPrimary : scheme.onSurface)),
                                const SizedBox(height: 2),
                                Text(
                                  '${formatTime(m.createdAt)}${m.mine && m.read ? ' · Read' : ''}',
                                  style: Theme.of(context).textTheme.labelSmall
                                      ?.copyWith(color: (m.mine ? scheme.onPrimary : scheme.onSurface).withValues(alpha: .7)),
                                ),
                              ],
                            ),
                          ),
                        );
                      },
                    ),
            ),
          ),
          if (c != null && !c.open)
            const Padding(
              padding: EdgeInsets.all(12),
              child: Text('This chat has closed: it is open during the delivery and for an hour after.', textAlign: TextAlign.center),
            )
          else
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
                        maxLines: 4,
                        maxLength: 1000,
                        textCapitalization: TextCapitalization.sentences,
                        decoration: const InputDecoration(hintText: 'Write a message', counterText: ''),
                        onSubmitted: (_) => _send(),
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
