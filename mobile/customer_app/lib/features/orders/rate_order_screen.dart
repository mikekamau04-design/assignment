import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/orders.dart';

final _ratingFormProvider = FutureProvider.autoDispose.family<RatingForm, String>(
  (ref, id) => ref.watch(ordersRepositoryProvider).ratingForm(id),
);

/// Rate each shop and the rider after delivery (spec Section 20). Ratings are
/// permanent; the window is a setting (30 days).
class RateOrderScreen extends ConsumerStatefulWidget {
  const RateOrderScreen({super.key, required this.orderId});
  final String orderId;

  @override
  ConsumerState<RateOrderScreen> createState() => _RateOrderScreenState();
}

class _RateOrderScreenState extends ConsumerState<RateOrderScreen> {
  final Map<String, int> _stars = {};
  final Map<String, TextEditingController> _reviews = {};
  final Map<String, int> _productStars = {};
  final Map<String, TextEditingController> _productReviews = {};
  int _riderStars = 0;
  final _riderReview = TextEditingController();
  bool _busy = false;
  Object? _error;

  @override
  void dispose() {
    for (final c in [..._reviews.values, ..._productReviews.values]) {
      c.dispose();
    }
    _riderReview.dispose();
    super.dispose();
  }

  TextEditingController _reviewFor(String shopId) => _reviews.putIfAbsent(shopId, TextEditingController.new);
  TextEditingController _productReviewFor(String id) => _productReviews.putIfAbsent(id, TextEditingController.new);

  Future<void> _submit(RatingForm form) async {
    final shops = {
      for (final s in form.shops)
        if (s.givenStars == null && (_stars[s.shopId] ?? 0) > 0) s.shopId: (_stars[s.shopId]!, _reviewFor(s.shopId).text),
    };
    final rider = form.riderName != null && form.riderGivenStars == null && _riderStars > 0 ? (_riderStars, _riderReview.text) : null;
    final products = {
      for (final p in form.products)
        if (p.givenStars == null && (_productStars[p.productId] ?? 0) > 0)
          p.productId: (_productStars[p.productId]!, _productReviewFor(p.productId).text),
    };
    if (shops.isEmpty && rider == null && products.isEmpty) {
      return setState(
        () => _error = const ApiException(
          status: 422,
          errorCode: 'EMPTY',
          message: 'Choose stars for at least one shop, product or the rider.',
        ),
      );
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final msg = await ref.read(ordersRepositoryProvider).rate(widget.orderId, shops: shops, products: products, rider: rider);
      if (!mounted) return;
      showMessage(context, msg ?? 'Thank you for your rating!');
      ref.invalidate(_ratingFormProvider(widget.orderId));
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final form = ref.watch(_ratingFormProvider(widget.orderId));
    return Scaffold(
      appBar: AppBar(title: const Text('Rate your order')),
      body: AsyncView(
        value: form,
        onRetry: () => ref.invalidate(_ratingFormProvider(widget.orderId)),
        data: (f) => FormPage(
          children: [
            if (!f.canRate)
              EmptyView(
                icon: Icons.star_rounded,
                title: f.shops.any((s) => s.givenStars != null) ? 'Thank you for rating!' : 'Rating is not open',
                message: f.canRateUntil == null
                    ? 'You can rate once the order is delivered.'
                    : 'Ratings could be given until ${formatDate(f.canRateUntil!)}.',
              )
            else ...[
              Text('How was order ${f.orderNumber}?', style: Theme.of(context).textTheme.titleLarge),
              if (f.canRateUntil != null) Text('You can rate until ${formatDate(f.canRateUntil!)}. Ratings cannot be changed later.'),
              Gap.m,
              FormErrorBanner(_error),
              for (final s in f.shops)
                Card(
                  margin: const EdgeInsets.only(bottom: 12),
                  child: Padding(
                    padding: const EdgeInsets.all(12),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            NetImage(s.logoUrl, width: 36, height: 36, icon: Icons.storefront_outlined),
                            Gap.s,
                            Expanded(
                              child: Text(s.name, style: const TextStyle(fontWeight: FontWeight.w700)),
                            ),
                          ],
                        ),
                        if (s.givenStars != null)
                          Padding(padding: const EdgeInsets.only(top: 8), child: Text('You gave ${s.givenStars} stars.'))
                        else ...[
                          StarPicker(value: _stars[s.shopId] ?? 0, onChanged: (v) => setState(() => _stars[s.shopId] = v)),
                          TextField(
                            controller: _reviewFor(s.shopId),
                            maxLength: 1000,
                            maxLines: 2,
                            decoration: const InputDecoration(labelText: 'Review (optional)'),
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
              if (f.products.isNotEmpty) ...[
                const SectionHeader('The products'),
                for (final p in f.products)
                  Card(
                    margin: const EdgeInsets.only(bottom: 12),
                    child: Padding(
                      padding: const EdgeInsets.all(12),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              NetImage(p.imageUrl, width: 36, height: 36, icon: Icons.shopping_bag_outlined),
                              Gap.s,
                              Expanded(
                                child: Text(p.name, style: const TextStyle(fontWeight: FontWeight.w700)),
                              ),
                            ],
                          ),
                          if (p.givenStars != null)
                            Padding(padding: const EdgeInsets.only(top: 8), child: Text('You gave ${p.givenStars} stars.'))
                          else ...[
                            StarPicker(
                              value: _productStars[p.productId] ?? 0,
                              onChanged: (v) => setState(() => _productStars[p.productId] = v),
                            ),
                            TextField(
                              controller: _productReviewFor(p.productId),
                              maxLength: 1000,
                              maxLines: 2,
                              decoration: const InputDecoration(labelText: 'What did you think of it? (optional)'),
                            ),
                          ],
                        ],
                      ),
                    ),
                  ),
              ],
              if (f.riderName != null)
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(12),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('Rider: ${f.riderName}', style: const TextStyle(fontWeight: FontWeight.w700)),
                        if (f.riderGivenStars != null)
                          Text('You gave ${f.riderGivenStars} stars.')
                        else ...[
                          StarPicker(value: _riderStars, onChanged: (v) => setState(() => _riderStars = v)),
                          TextField(
                            controller: _riderReview,
                            maxLength: 1000,
                            maxLines: 2,
                            decoration: const InputDecoration(labelText: 'Review (optional)'),
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
              Gap.l,
              PrimaryButton(label: 'Send rating', busy: _busy, onPressed: () => _submit(f)),
            ],
          ],
        ),
      ),
    );
  }
}
