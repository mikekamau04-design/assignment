import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';

/// Order statuses in customer words (the API's codes stay internal).
const orderStatusText = {
  'PENDING_PAYMENT': 'Waiting for payment',
  'PAYMENT_CONFIRMED': 'Paid · waiting for the shops',
  'ORDER_CONFIRMED': 'Shops accepted your order',
  'VENDOR_PREPARING': 'Being prepared',
  'READY_FOR_PICKUP': 'Ready for the rider',
  'RIDER_ASSIGNED': 'Rider assigned',
  'RIDER_GOING_TO_VENDOR': 'Rider heading to the shops',
  'PICKING_UP': 'Rider collecting your items',
  'ALL_ITEMS_COLLECTED': 'Everything collected',
  'OUT_FOR_DELIVERY': 'On the way to you',
  'DELIVERED': 'Delivered',
  'CANCELLED': 'Cancelled',
  'FAILED': 'Delivery not completed',
  'REFUNDED': 'Refunded',
  'DISPUTED': 'Under review',
};

String orderStatusLabel(String s) => orderStatusText[s] ?? humanize(s);

const partStatusText = {
  'PENDING': 'Waiting for the shop',
  'ACCEPTED': 'Accepted',
  'PREPARING': 'Preparing',
  'READY_FOR_PICKUP': 'Ready',
  'PICKED_UP': 'Collected by the rider',
  'REJECTED': 'Declined (refunded)',
  'CANCELLED': 'Cancelled',
};

/// The six steps a customer cares about.
const _steps = ['Paid', 'Accepted', 'Preparing', 'Collecting', 'On its way', 'Delivered'];
const _stepOf = {
  'PENDING_PAYMENT': -1,
  'PAYMENT_CONFIRMED': 0,
  'ORDER_CONFIRMED': 1,
  'VENDOR_PREPARING': 2,
  'READY_FOR_PICKUP': 2,
  'RIDER_ASSIGNED': 3,
  'RIDER_GOING_TO_VENDOR': 3,
  'PICKING_UP': 3,
  'ALL_ITEMS_COLLECTED': 4,
  'OUT_FOR_DELIVERY': 4,
  'DELIVERED': 5,
};

class OrderProgress extends StatelessWidget {
  const OrderProgress({super.key, required this.status});
  final String status;

  @override
  Widget build(BuildContext context) {
    final at = _stepOf[status];
    if (at == null) return const SizedBox.shrink();
    final scheme = Theme.of(context).colorScheme;
    return Semantics(
      label: 'Progress: ${at < 0 ? 'not paid yet' : _steps[at]}',
      child: Row(
        children: [
          for (var i = 0; i < _steps.length; i++)
            Expanded(
              child: Column(
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Container(
                          height: 3,
                          color: i == 0 ? Colors.transparent : (i <= at ? scheme.primary : scheme.outlineVariant),
                        ),
                      ),
                      Icon(
                        i < at || at == _steps.length - 1
                            ? Icons.check_circle_rounded
                            : (i == at ? Icons.radio_button_checked_rounded : Icons.circle_outlined),
                        size: 20,
                        color: i <= at ? scheme.primary : scheme.outline,
                      ),
                      Expanded(
                        child: Container(
                          height: 3,
                          color: i == _steps.length - 1 ? Colors.transparent : (i < at ? scheme.primary : scheme.outlineVariant),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text(
                    _steps[i],
                    style: Theme.of(context).textTheme.labelSmall,
                    textAlign: TextAlign.center,
                    maxLines: 1,
                    softWrap: false,
                    overflow: TextOverflow.visible,
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}
