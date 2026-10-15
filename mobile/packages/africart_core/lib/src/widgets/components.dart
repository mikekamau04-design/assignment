import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';

import '../format.dart';
import '../models/catalog.dart';
import '../theme/africart_theme.dart';

enum Tone { good, warn, bad, neutral }

const _good = {
  'ACTIVE',
  'DELIVERED',
  'SUCCESSFUL',
  'PAID',
  'COMPLETED',
  'APPROVED',
  'ONLINE',
  'PICKED_UP',
  'READY_FOR_PICKUP', //
  'ACCEPTED', 'PAYMENT_CONFIRMED', 'OPEN',
};
const _warn = {
  'PENDING',
  'PENDING_PAYMENT',
  'PENDING_APPROVAL',
  'PENDING_VERIFICATION',
  'PENDING_ASSIGNMENT',
  'INITIATED', //
  'PROCESSING',
  'PREPARING',
  'RIDER_ASSIGNED',
  'ASSIGNED',
  'OUT_FOR_DELIVERY',
  'EN_ROUTE_TO_PICKUP',
  'PICKING_UP',
  'ALL_COLLECTED',
  'PARTIALLY_REFUNDED',
  'OFFERED',
  'REQUESTED',
  'ORDER_CONFIRMED',
  'VENDOR_PREPARING',
  'RIDER_GOING_TO_VENDOR',
  'ALL_ITEMS_COLLECTED',
  'DISPUTED',
  'EN_ROUTE',
  'ARRIVED',
};
const _bad = {'CANCELLED', 'FAILED', 'REJECTED', 'EXPIRED', 'SUSPENDED', 'REFUNDED', 'DECLINED', 'CLOSED'};

Tone toneOf(String status) => _good.contains(status)
    ? Tone.good
    : _bad.contains(status)
    ? Tone.bad
    : _warn.contains(status)
    ? Tone.warn
    : Tone.neutral;

/// Status pill: colour, icon AND words, never colour alone (accessibility).
class StatusChip extends StatelessWidget {
  const StatusChip(this.status, {super.key, this.label});
  final String status;
  final String? label;

  @override
  Widget build(BuildContext context) {
    final (fg, bg, icon) = switch (toneOf(status)) {
      Tone.good => (AfriCartColors.good, AfriCartColors.goodBg, Icons.check_circle_rounded),
      Tone.warn => (AfriCartColors.warn, AfriCartColors.warnBg, Icons.schedule_rounded),
      Tone.bad => (AfriCartColors.bad, AfriCartColors.badBg, Icons.cancel_rounded),
      Tone.neutral => (AfriCartColors.neutral, AfriCartColors.neutralBg, Icons.circle_outlined),
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
      decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(999)),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 14, color: fg),
          const SizedBox(width: 4),
          // Long labels (e.g. "Visa •••• 4242: Successful" in a narrow card) shrink instead of overflowing.
          Flexible(
            child: Text(
              label ?? humanize(status),
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: fg, fontWeight: FontWeight.w600, fontSize: 12),
            ),
          ),
        ],
      ),
    );
  }
}

/// A full-width button that shows progress and cannot be tapped twice.
class PrimaryButton extends StatelessWidget {
  const PrimaryButton({super.key, required this.label, required this.onPressed, this.busy = false, this.icon});
  final String label;
  final VoidCallback? onPressed;
  final bool busy;
  final IconData? icon;

  @override
  Widget build(BuildContext context) => FilledButton(
    onPressed: busy ? null : onPressed,
    child: busy
        ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.5))
        : Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (icon != null) ...[Icon(icon, size: 20), const SizedBox(width: 8)],
              Flexible(child: Text(label, overflow: TextOverflow.ellipsis)),
            ],
          ),
  );
}

/// A remote image with a calm placeholder, or an icon when there is no picture.
class NetImage extends StatelessWidget {
  const NetImage(
    this.url, {
    super.key,
    this.width,
    this.height,
    this.fit = BoxFit.cover,
    this.icon = Icons.image_outlined,
    this.radius = 10,
  });
  final String? url;
  final double? width;
  final double? height;
  final BoxFit fit;
  final IconData icon;
  final double radius;

  @override
  Widget build(BuildContext context) {
    final placeholder = Container(
      width: width,
      height: height,
      color: Theme.of(context).colorScheme.surfaceContainerHighest,
      alignment: Alignment.center,
      child: Icon(icon, color: Theme.of(context).colorScheme.outline),
    );
    return ClipRRect(
      borderRadius: BorderRadius.circular(radius),
      child: url == null
          ? placeholder
          : CachedNetworkImage(
              imageUrl: url!,
              width: width,
              height: height,
              fit: fit,
              placeholder: (_, _) => placeholder,
              errorWidget: (_, _, _) => placeholder,
            ),
    );
  }
}

class RatingBadge extends StatelessWidget {
  const RatingBadge(this.rating, {super.key});
  final RatingSummary rating;

  @override
  Widget build(BuildContext context) {
    final style = Theme.of(context).textTheme.bodySmall;
    if (rating.count == 0) return Text('New', style: style);
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        const Icon(Icons.star_rounded, size: 16, color: AfriCartColors.accent),
        const SizedBox(width: 2),
        Text('${rating.average.toStringAsFixed(1)} (${rating.count})', style: style),
      ],
    );
  }
}

/// Tap-to-choose stars (1-5) for ratings.
class StarPicker extends StatelessWidget {
  const StarPicker({super.key, required this.value, required this.onChanged, this.size = 36});
  final int value;
  final ValueChanged<int> onChanged;
  final double size;

  @override
  Widget build(BuildContext context) => Row(
    mainAxisSize: MainAxisSize.min,
    children: [
      for (var i = 1; i <= 5; i++)
        IconButton(
          tooltip: '$i star${i == 1 ? '' : 's'}',
          iconSize: size,
          onPressed: () => onChanged(i),
          icon: Icon(i <= value ? Icons.star_rounded : Icons.star_outline_rounded, color: AfriCartColors.accent),
        ),
    ],
  );
}

class QuantityStepper extends StatelessWidget {
  const QuantityStepper({super.key, required this.value, required this.onChanged, this.min = 1, this.max = 99});
  final int value;
  final int min;
  final int max;
  final ValueChanged<int>? onChanged;

  @override
  Widget build(BuildContext context) => Container(
    decoration: BoxDecoration(
      border: Border.all(color: Theme.of(context).colorScheme.outlineVariant),
      borderRadius: BorderRadius.circular(999),
    ),
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        IconButton(
          tooltip: 'Less',
          visualDensity: VisualDensity.compact,
          onPressed: onChanged == null || value <= min ? null : () => onChanged!(value - 1),
          icon: const Icon(Icons.remove),
        ),
        SizedBox(
          width: 28,
          child: Text(
            '$value',
            textAlign: TextAlign.center,
            style: const TextStyle(fontWeight: FontWeight.w600),
          ),
        ),
        IconButton(
          tooltip: 'More',
          visualDensity: VisualDensity.compact,
          onPressed: onChanged == null || value >= max ? null : () => onChanged!(value + 1),
          icon: const Icon(Icons.add),
        ),
      ],
    ),
  );
}

class SectionHeader extends StatelessWidget {
  const SectionHeader(this.title, {super.key, this.action, this.onAction});
  final String title;
  final String? action;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(16, 20, 8, 8),
    child: Row(
      children: [
        Expanded(
          child: Text(title, style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
        ),
        if (action != null) TextButton(onPressed: onAction, child: Text(action!)),
      ],
    ),
  );
}

/// "Open now" / "Closed" with an icon (never colour alone).
class OpenBadge extends StatelessWidget {
  const OpenBadge(this.open, {super.key});
  final bool open;

  @override
  Widget build(BuildContext context) => StatusChip(open ? 'OPEN' : 'CLOSED', label: open ? 'Open now' : 'Closed');
}

class ProductCard extends StatelessWidget {
  const ProductCard({super.key, required this.product, this.onTap, this.onAdd, this.showShop = true});
  final Product product;
  final VoidCallback? onTap;
  final VoidCallback? onAdd;
  final bool showShop;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            // The picture takes whatever height the card has left (cards sit in fixed-height grids and rows).
            Expanded(child: NetImage(product.imageUrl, radius: 0, icon: Icons.shopping_bag_outlined)),
            Padding(
              padding: const EdgeInsets.fromLTRB(10, 8, 6, 8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    product.name,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: t.bodyMedium?.copyWith(fontWeight: FontWeight.w600),
                  ),
                  if (showShop) Text(product.shop.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: t.bodySmall),
                  const SizedBox(height: 4),
                  Row(
                    children: [
                      Expanded(
                        child: Text(formatKes(product.priceCents), style: t.titleSmall?.copyWith(fontWeight: FontWeight.w700)),
                      ),
                      if (!product.inStock)
                        Text('Out of stock', style: t.bodySmall?.copyWith(color: AfriCartColors.bad))
                      else if (onAdd != null)
                        IconButton.filledTonal(
                          tooltip: 'Add to cart',
                          visualDensity: VisualDensity.compact,
                          onPressed: onAdd,
                          icon: const Icon(Icons.add_shopping_cart_rounded, size: 20),
                        ),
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

class ShopCard extends StatelessWidget {
  const ShopCard({super.key, required this.shop, this.onTap});
  final Shop shop;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Row(
            children: [
              NetImage(shop.logoUrl, width: 56, height: 56, icon: Icons.storefront_outlined),
              Gap.m,
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      shop.name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: t.titleSmall?.copyWith(fontWeight: FontWeight.w700),
                    ),
                    if (shop.category != null) Text(shop.category!.name, style: t.bodySmall),
                    const SizedBox(height: 4),
                    Wrap(
                      spacing: 10,
                      runSpacing: 4,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        RatingBadge(shop.rating),
                        if (shop.distanceKm != null) Text(formatDistance(shop.distanceKm!), style: t.bodySmall),
                        OpenBadge(shop.openNow),
                      ],
                    ),
                  ],
                ),
              ),
              const Icon(Icons.chevron_right_rounded),
            ],
          ),
        ),
      ),
    );
  }
}

/// A label and value on one line (order totals, details).
class KeyValueRow extends StatelessWidget {
  const KeyValueRow(this.label, this.value, {super.key, this.bold = false});
  final String label;
  final String value;
  final bool bold;

  @override
  Widget build(BuildContext context) {
    final style = bold ? Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700) : null;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        children: [
          Expanded(child: Text(label, style: style)),
          Text(value, style: style),
        ],
      ),
    );
  }
}
