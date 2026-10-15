import 'package:africart_core/africart_core.dart' as core;
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

/// The shared inbox, with customer icons; an order notification opens the order.
class CustomerNotificationsScreen extends StatelessWidget {
  const CustomerNotificationsScreen({super.key});

  static IconData _icon(String type) => switch (type) {
    'PAYMENT_RECEIVED' || 'REFUND_SENT' || 'REFUND_ISSUED' => Icons.payments_outlined,
    'RIDER_ASSIGNED' || 'RIDER_NEARBY' || 'RIDER_ARRIVED' || 'OUT_FOR_DELIVERY' => Icons.two_wheeler_rounded,
    'ORDER_DELIVERED' => Icons.check_circle_outline_rounded,
    'SUPPORT_REPLY' => Icons.support_agent_rounded,
    'DELIVERY_MESSAGE' => Icons.chat_bubble_outline_rounded,
    _ => Icons.notifications_none_rounded,
  };

  @override
  Widget build(BuildContext context) => core.NotificationsScreen(
    iconFor: _icon,
    onOpen: (context, n) {
      final conversation = n.data['conversationId'];
      if (conversation != null) {
        context.push('/support/$conversation');
      } else if (n.orderId != null) {
        context.push(n.type == 'DELIVERY_MESSAGE' ? '/order/${n.orderId}/chat' : '/order/${n.orderId}');
      }
    },
  );
}
