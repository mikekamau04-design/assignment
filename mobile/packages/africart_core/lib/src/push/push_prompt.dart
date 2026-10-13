import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../theme/africart_theme.dart';
import 'push.dart';

/// Asks to turn on notifications, explaining why BEFORE the phone's own prompt.
/// Shows nothing once they are on, when this build has no push, or after "Not now".
class PushPrompt extends ConsumerStatefulWidget {
  const PushPrompt({super.key, required this.why});

  /// What this person would miss, e.g. "Delivery requests ring even when the app is closed."
  final String why;

  @override
  ConsumerState<PushPrompt> createState() => _PushPromptState();
}

class _PushPromptState extends ConsumerState<PushPrompt> {
  bool _later = false;
  bool _busy = false;

  @override
  Widget build(BuildContext context) {
    final status = ref.watch(pushProvider);
    if (_later || status == PushStatus.on || status == PushStatus.unavailable) return const SizedBox.shrink();
    final denied = status == PushStatus.denied;
    return Card(
      margin: const EdgeInsets.only(bottom: 12),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(denied ? Icons.notifications_off_outlined : Icons.notifications_active_outlined, color: AfriCartColors.brand),
            Gap.m,
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(denied ? 'Notifications are off' : 'Turn on notifications', style: const TextStyle(fontWeight: FontWeight.w700)),
                  const SizedBox(height: 4),
                  Text(denied ? '${widget.why} Allow notifications for AfriCart in your phone settings.' : widget.why),
                  Row(
                    children: [
                      if (!denied)
                        TextButton(
                          onPressed: _busy
                              ? null
                              : () async {
                                  setState(() => _busy = true);
                                  await ref.read(pushProvider.notifier).enable();
                                  if (mounted) setState(() => _busy = false);
                                },
                          child: const Text('Turn on'),
                        ),
                      TextButton(onPressed: () => setState(() => _later = true), child: Text(denied ? 'OK' : 'Not now')),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
