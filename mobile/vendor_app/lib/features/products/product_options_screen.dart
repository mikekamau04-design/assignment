import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/models.dart';
import '../../data/vendor.dart';

/// Sizes, weights or colours of one product, each with its own price and stock.
/// The whole list is saved at once; an empty list turns options off again.
class ProductOptionsScreen extends ConsumerWidget {
  const ProductOptionsScreen({super.key, required this.productId});
  final String productId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final product = ref.watch(productProvider(productId));
    return AsyncView(
      value: product,
      onRetry: () => ref.invalidate(productProvider(productId)),
      loading: const Scaffold(body: LoadingView()),
      data: (p) => _OptionsForm(key: ValueKey(p.id), product: p),
    );
  }
}

class _Row {
  _Row({this.id, String label = '', String price = '', String stock = ''})
    : label = TextEditingController(text: label),
      price = TextEditingController(text: price),
      stock = TextEditingController(text: stock);
  final String? id;
  final TextEditingController label;
  final TextEditingController price;
  final TextEditingController stock;
  void dispose() {
    label.dispose();
    price.dispose();
    stock.dispose();
  }
}

class _OptionsForm extends ConsumerStatefulWidget {
  const _OptionsForm({super.key, required this.product});
  final VendorProduct product;

  @override
  ConsumerState<_OptionsForm> createState() => _OptionsFormState();
}

class _OptionsFormState extends ConsumerState<_OptionsForm> {
  final _form = GlobalKey<FormState>();
  late final _name = TextEditingController(text: widget.product.optionName ?? 'Size');
  late final List<_Row> _rows = widget.product.options.isEmpty
      ? [_Row(price: '${widget.product.priceCents ~/ 100}', stock: '${widget.product.stockQuantity}'), _Row()]
      : [
          for (final o in widget.product.options)
            _Row(id: o.id, label: o.label, price: '${o.priceCents ~/ 100}', stock: '${o.stockQuantity}'),
        ];
  bool _busy = false;
  Object? _error;

  @override
  void dispose() {
    _name.dispose();
    for (final r in _rows) {
      r.dispose();
    }
    super.dispose();
  }

  Future<void> _save({bool turnOff = false}) async {
    if (!turnOff && !_form.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final p = widget.product;
      await ref.read(productsRepositoryProvider).setOptions(p.id, {
        'optionName': turnOff ? null : _name.text.trim(),
        'options': turnOff
            ? <Object>[]
            : [
                for (final r in _rows)
                  {
                    'id': ?r.id,
                    'label': r.label.text.trim(),
                    // Whole shillings; the API stores cents (KES 45 = 4500).
                    'priceCents': int.parse(r.price.text.trim()) * 100,
                    'stockQuantity': int.parse(r.stock.text.trim()),
                  },
              ],
        // Turning options off: the product keeps the first option's price and the total stock.
        if (turnOff) 'priceCents': (p.options.isEmpty ? p.priceCents : p.options.first.priceCents),
        if (turnOff) 'stockQuantity': p.options.fold<int>(0, (n, o) => n + o.stockQuantity),
      });
      if (!mounted) return;
      showMessage(context, turnOff ? 'Options removed.' : 'Options saved.');
      Navigator.of(context).pop();
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final hasOptions = widget.product.options.isNotEmpty;
    return Scaffold(
      appBar: AppBar(title: const Text('Sizes, weights or colours')),
      body: Form(
        key: _form,
        child: FormPage(
          children: [
            Text(
              'Customers choose one before adding ${widget.product.name} to the cart. Each has its own price and stock.',
              style: Theme.of(context).textTheme.bodyMedium,
            ),
            Gap.m,
            FormErrorBanner(_error),
            TextFormField(
              controller: _name,
              decoration: const InputDecoration(labelText: 'What are they?', hintText: 'Size, Weight, Colour…'),
              validator: (v) => (v ?? '').trim().isEmpty ? 'For example "Size"' : null,
            ),
            Gap.m,
            for (final (i, r) in _rows.indexed) ...[
              Card(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 8, 4, 12),
                  child: Column(
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: TextFormField(
                              controller: r.label,
                              decoration: InputDecoration(labelText: 'Option ${i + 1}', hintText: 'e.g. 1 kg, Medium, Red'),
                              validator: (v) {
                                final t = (v ?? '').trim().toLowerCase();
                                if (t.isEmpty) return 'Name it';
                                if (_rows.where((x) => x.label.text.trim().toLowerCase() == t).length > 1) return 'Already used';
                                return null;
                              },
                            ),
                          ),
                          IconButton(
                            tooltip: 'Remove option ${i + 1}',
                            icon: const Icon(Icons.delete_outline_rounded),
                            onPressed: _rows.length <= 2 ? null : () => setState(() => _rows.removeAt(i).dispose()),
                          ),
                        ],
                      ),
                      Gap.s,
                      Row(
                        children: [
                          Expanded(
                            child: TextFormField(
                              controller: r.price,
                              keyboardType: TextInputType.number,
                              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                              decoration: const InputDecoration(labelText: 'Price', prefixText: 'KES '),
                              validator: (v) => (int.tryParse((v ?? '').trim()) ?? 0) < 1 ? 'At least KES 1' : null,
                            ),
                          ),
                          Gap.m,
                          Expanded(
                            child: TextFormField(
                              controller: r.stock,
                              keyboardType: TextInputType.number,
                              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                              decoration: const InputDecoration(labelText: 'In stock'),
                              validator: (v) => int.tryParse((v ?? '').trim()) == null ? 'How many?' : null,
                            ),
                          ),
                          const SizedBox(width: 44),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
              Gap.s,
            ],
            OutlinedButton.icon(
              onPressed: _rows.length >= 50 ? null : () => setState(() => _rows.add(_Row())),
              icon: const Icon(Icons.add_rounded),
              label: const Text('Add another'),
            ),
            Gap.l,
            PrimaryButton(label: 'Save options', busy: _busy, onPressed: _save),
            if (hasOptions) ...[
              Gap.s,
              TextButton(
                onPressed: _busy ? null : () => _save(turnOff: true),
                child: const Text('Remove all options (one price and stock again)'),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
