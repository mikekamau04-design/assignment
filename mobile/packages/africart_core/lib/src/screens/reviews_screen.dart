import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../africart_core.dart';

/// Whose ratings: a shop's (vendor app) or a rider's (rider app).
enum ReviewSource {
  vendor('/vendors/me', '/vendors/me/reviews'),
  rider('/riders/me', '/riders/me/ratings');

  const ReviewSource(this.base, this.list);
  final String base;
  final String list;
}

/// A rating received from a customer, with its optional written review.
class ReceivedReview {
  const ReceivedReview({
    required this.reviewId,
    required this.stars,
    required this.reviewStatus,
    required this.createdAt,
    this.text,
    this.reviewer,
    this.orderNumber,
    this.productName,
  });
  factory ReceivedReview.fromJson(Json j) => ReceivedReview(
    reviewId: asStringOrNull(j['reviewId']),
    stars: asInt(j['stars']),
    text: asStringOrNull(j['review']),
    reviewStatus: '${j['reviewStatus'] ?? 'VISIBLE'}',
    reviewer: asStringOrNull(j['reviewer']),
    orderNumber: asStringOrNull(j['orderNumber']),
    createdAt: asDate(j['createdAt']) ?? DateTime.now(),
    productName: asStringOrNull(asJson(j['product'])['name']),
  );
  final String? reviewId;
  final int stars;
  final String? text;
  final String reviewStatus;
  final String? reviewer;
  final String? orderNumber;
  final DateTime createdAt;

  /// Set when the review is about one of the shop's products, not the shop itself.
  final String? productName;
}

final receivedReviewsProvider = FutureProvider.autoDispose.family<({RatingSummary summary, List<ReceivedReview> items}), ReviewSource>((
  ref,
  source,
) async {
  final j = (await ref.watch(apiClientProvider).get(source.list, query: {'limit': 50})).json;
  return (summary: RatingSummary.fromJson(j['summary']), items: asJsonList(j['items']).map(ReceivedReview.fromJson).toList());
});

/// Ratings are permanent. A vendor or rider can report a review that breaks the rules
/// (abuse, personal details); moderators decide, and the stars always count.
class ReviewsScreen extends ConsumerWidget {
  const ReviewsScreen({super.key, required this.source, required this.emptyMessage});

  /// Where this account's ratings are: [ReviewSource.vendor] or [ReviewSource.rider].
  final ReviewSource source;
  final String emptyMessage;

  @override
  Widget build(BuildContext context, WidgetRef ref) => Scaffold(
    appBar: AppBar(title: const Text('Ratings and reviews')),
    body: AsyncView(
      value: ref.watch(receivedReviewsProvider(source)),
      onRetry: () => ref.invalidate(receivedReviewsProvider(source)),
      isEmpty: (r) => r.items.isEmpty,
      empty: EmptyView(icon: Icons.star_outline_rounded, title: 'No ratings yet', message: emptyMessage),
      data: (r) => ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Row(
            children: [
              Text(
                r.summary.average.toStringAsFixed(1),
                style: Theme.of(context).textTheme.displaySmall?.copyWith(fontWeight: FontWeight.w800),
              ),
              Gap.m,
              Text('${r.summary.count} ratings'),
            ],
          ),
          const Divider(height: 32),
          for (final rev in r.items) _ReviewTile(review: rev, source: source),
        ],
      ),
    ),
  );
}

class _ReviewTile extends ConsumerWidget {
  const _ReviewTile({required this.review, required this.source});
  final ReceivedReview review;
  final ReviewSource source;

  Future<void> _report(BuildContext context, WidgetRef ref) async {
    final reason = await showDialog<String>(
      context: context,
      builder: (c) {
        final text = TextEditingController();
        return AlertDialog(
          title: const Text('Report this review?'),
          content: TextField(
            controller: text,
            maxLength: 500,
            decoration: const InputDecoration(labelText: 'What is wrong with it?'),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(c), child: const Text('Cancel')),
            FilledButton(
              style: FilledButton.styleFrom(minimumSize: const Size(0, 44)),
              onPressed: () => Navigator.pop(c, text.text.trim()),
              child: const Text('Report'),
            ),
          ],
        );
      },
    );
    if (reason == null || reason.length < 5) {
      if (reason != null && context.mounted) showMessage(context, 'Give a reason of at least 5 characters.');
      return;
    }
    try {
      final msg = (await ref.read(apiClientProvider).post('${source.base}/reviews/${review.reviewId}/flag', {'reason': reason})).message;
      ref.invalidate(receivedReviewsProvider(source));
      if (context.mounted) showMessage(context, msg ?? 'Reported. A moderator will look at it.');
    } catch (e) {
      if (context.mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) => Padding(
    padding: const EdgeInsets.only(bottom: 16),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            for (var i = 1; i <= 5; i++)
              Icon(i <= review.stars ? Icons.star_rounded : Icons.star_outline_rounded, size: 16, color: AfriCartColors.accent),
            Gap.s,
            Text(review.reviewer ?? 'Customer', style: const TextStyle(fontWeight: FontWeight.w600)),
            const Spacer(),
            Text(timeAgo(review.createdAt), style: Theme.of(context).textTheme.bodySmall),
          ],
        ),
        if (review.productName != null)
          Padding(
            padding: const EdgeInsets.only(top: 2),
            child: Text('About ${review.productName}', style: Theme.of(context).textTheme.labelMedium),
          ),
        if (review.text != null) Padding(padding: const EdgeInsets.only(top: 4), child: Text(review.text!)),
        Row(
          children: [
            if (review.orderNumber != null) Text(review.orderNumber!, style: Theme.of(context).textTheme.bodySmall),
            const Spacer(),
            if (review.reviewStatus != 'VISIBLE') StatusChip(review.reviewStatus),
            if (review.reviewId != null && review.reviewStatus == 'VISIBLE')
              TextButton.icon(
                onPressed: () => _report(context, ref),
                icon: const Icon(Icons.flag_outlined, size: 18),
                label: const Text('Report'),
              ),
          ],
        ),
      ],
    ),
  );
}
