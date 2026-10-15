import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/models.dart';
import '../../data/vendor.dart';

/// Add or edit a product. New products (and name or photo changes) are reviewed by
/// AfriCart before customers see them; price and stock changes apply at once.
class ProductFormScreen extends ConsumerWidget {
  const ProductFormScreen({super.key, this.productId});
  final String? productId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (productId == null) return const _ProductForm(product: null);
    final product = ref.watch(productProvider(productId!));
    return AsyncView(
      value: product,
      onRetry: () => ref.invalidate(productProvider(productId!)),
      loading: const Scaffold(body: LoadingView()),
      data: (p) => _ProductForm(key: ValueKey(p.id), product: p),
    );
  }
}

class _ProductForm extends ConsumerStatefulWidget {
  const _ProductForm({super.key, required this.product});
  final VendorProduct? product;

  @override
  ConsumerState<_ProductForm> createState() => _ProductFormState();
}

class _ProductFormState extends ConsumerState<_ProductForm> {
  final _form = GlobalKey<FormState>();
  late final _name = TextEditingController(text: widget.product?.name);
  late final _description = TextEditingController(text: widget.product?.description);
  late final _price = TextEditingController(text: widget.product == null ? '' : '${widget.product!.priceCents ~/ 100}');
  late final _stock = TextEditingController(text: widget.product == null ? '' : '${widget.product!.stockQuantity}');
  late final _sku = TextEditingController(text: widget.product?.sku);
  late final _lowAt = TextEditingController(text: '${widget.product?.lowStockThreshold ?? 5}');
  late int? _categoryId = widget.product?.category?.id;
  late int? _subcategoryId = widget.product?.subcategory?.id;
  bool _busy = false;
  bool _uploading = false;
  Object? _error;

  bool get _editing => widget.product != null;

  /// With sizes / weights / colours, price and stock are set per option instead.
  bool get _hasOptions => widget.product?.options.isNotEmpty ?? false;

  @override
  void dispose() {
    for (final c in [_name, _description, _price, _stock, _sku, _lowAt]) {
      c.dispose();
    }
    super.dispose();
  }

  Map<String, Object?> _body() => {
    'name': _name.text.trim(),
    'description': _description.text.trim().isEmpty ? null : _description.text.trim(),
    'categoryId': _categoryId,
    'subcategoryId': _subcategoryId,
    // Prices are whole shillings; the API stores cents (KES 45 = 4500).
    if (!_hasOptions) 'priceCents': int.parse(_price.text.trim()) * 100,
    if (!_hasOptions) 'stockQuantity': int.parse(_stock.text.trim()),
    'sku': _sku.text.trim().isEmpty ? null : _sku.text.trim(),
    'lowStockThreshold': int.tryParse(_lowAt.text.trim()) ?? 5,
  };

  Future<void> _save() async {
    if (!_form.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final repo = ref.read(productsRepositoryProvider);
      if (_editing) {
        final body = _body();
        if (body['description'] == null) body.remove('description');
        await repo.update(widget.product!.id, body);
        if (mounted) showMessage(context, 'Saved.');
      } else {
        final body = _body()..removeWhere((_, v) => v == null);
        final created = await repo.create(body);
        if (!mounted) return;
        showMessage(
          context,
          created.status == 'PENDING_APPROVAL'
              ? 'Product added. Add a photo; AfriCart reviews it before customers see it.'
              : 'Product added. Add a photo so customers can see it.',
        );
        context.pushReplacement('/product/${created.id}');
      }
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _addPhoto() async {
    final f = await pickPhoto(context);
    if (f == null) return;
    setState(() => _uploading = true);
    try {
      await ref.read(productsRepositoryProvider).addImages(widget.product!.id, [f]);
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _uploading = false);
    }
  }

  Future<void> _setVisible(bool visible) async {
    try {
      await ref.read(productsRepositoryProvider).update(widget.product!.id, {'status': visible ? 'ACTIVE' : 'INACTIVE'});
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  Future<void> _delete() async {
    if (!await confirm(
      context,
      title: 'Delete this product?',
      message: 'Customers will no longer see it. Past orders keep their record.',
      confirmLabel: 'Delete',
      destructive: true,
    )) {
      return;
    }
    try {
      await ref.read(productsRepositoryProvider).remove(widget.product!.id);
      if (mounted) context.pop();
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.product;
    final fe = fieldErrorsOf(_error);
    final categories = ref.watch(categoriesProvider).value ?? const <Category>[];
    final subs = categories.where((c) => c.id == _categoryId).firstOrNull?.subcategories ?? const <Subcategory>[];
    return Scaffold(
      appBar: AppBar(
        title: Text(_editing ? 'Edit product' : 'Add product'),
        actions: [if (_editing) IconButton(tooltip: 'Delete', icon: const Icon(Icons.delete_outline_rounded), onPressed: _delete)],
      ),
      body: Form(
        key: _form,
        child: FormPage(
          children: [
            if (p != null) ...[
              Row(children: [StatusChip(p.status, label: productStatusText[p.status])]),
              if (p.moderationReason != null)
                Padding(
                  padding: const EdgeInsets.only(top: 8),
                  child: FormErrorBanner(
                    ApiException(
                      status: 0,
                      errorCode: 'MODERATION',
                      message: 'AfriCart: ${p.moderationReason}. Fix it and save to send it for review again.',
                    ),
                  ),
                ),
              Gap.m,
              Text('Photos', style: Theme.of(context).textTheme.titleMedium),
              Gap.s,
              SizedBox(
                height: 96,
                child: ListView(
                  scrollDirection: Axis.horizontal,
                  children: [
                    for (final img in p.images)
                      Padding(
                        padding: const EdgeInsets.only(right: 8),
                        child: Stack(
                          children: [
                            NetImage(img.url, width: 96, height: 96),
                            Positioned(
                              right: 0,
                              top: 0,
                              child: IconButton.filledTonal(
                                tooltip: 'Remove photo',
                                visualDensity: VisualDensity.compact,
                                icon: const Icon(Icons.close_rounded, size: 18),
                                onPressed: () => ref.read(productsRepositoryProvider).removeImage(p.id, img.id).catchError((Object e) {
                                  if (context.mounted) showError(context, e);
                                }),
                              ),
                            ),
                          ],
                        ),
                      ),
                    SizedBox(
                      width: 96,
                      child: OutlinedButton(
                        style: OutlinedButton.styleFrom(minimumSize: const Size(96, 96), padding: EdgeInsets.zero),
                        onPressed: _uploading ? null : _addPhoto,
                        child: _uploading
                            ? const SizedBox(width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 2.5))
                            : const Column(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Icon(Icons.add_a_photo_outlined),
                                  Text('Add photo', style: TextStyle(fontSize: 12)),
                                ],
                              ),
                      ),
                    ),
                  ],
                ),
              ),
              if (p.status == 'ACTIVE' || p.status == 'INACTIVE')
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  value: p.status == 'ACTIVE',
                  onChanged: _setVisible,
                  title: const Text('Visible to customers'),
                  subtitle: const Text('Hide it for a while without deleting it.'),
                ),
              Gap.m,
            ],
            FormErrorBanner(_error),
            TextFormField(
              controller: _name,
              textCapitalization: TextCapitalization.sentences,
              decoration: InputDecoration(labelText: 'Product name', hintText: 'e.g. Tomatoes 1kg', errorText: fe['name']),
              validator: (v) => (v ?? '').trim().length < 2 ? 'Enter the product name' : null,
            ),
            Gap.m,
            TextFormField(
              controller: _description,
              maxLines: 3,
              decoration: InputDecoration(labelText: 'Description (optional)', errorText: fe['description']),
            ),
            Gap.m,
            DropdownButtonFormField<int>(
              initialValue: categories.any((c) => c.id == _categoryId) ? _categoryId : null,
              isExpanded: true,
              decoration: InputDecoration(labelText: 'Category', errorText: fe['categoryId']),
              items: [for (final c in categories) DropdownMenuItem(value: c.id, child: Text(c.name))],
              onChanged: (v) => setState(() {
                _categoryId = v;
                _subcategoryId = null;
              }),
              validator: (v) => v == null ? 'Choose a category' : null,
            ),
            Gap.m,
            DropdownButtonFormField<int>(
              key: ValueKey(_categoryId),
              initialValue: subs.any((s) => s.id == _subcategoryId) ? _subcategoryId : null,
              isExpanded: true,
              decoration: InputDecoration(labelText: 'Subcategory', errorText: fe['subcategoryId']),
              items: [for (final s in subs) DropdownMenuItem(value: s.id, child: Text(s.name))],
              onChanged: (v) => setState(() => _subcategoryId = v),
              validator: (v) => v == null ? 'Choose a subcategory' : null,
            ),
            Gap.m,
            if (_hasOptions)
              Card(
                child: ListTile(
                  leading: const Icon(Icons.tune_rounded),
                  title: Text('${p!.options.length} ${(p.optionName ?? 'option').toLowerCase()}s'),
                  subtitle: Text([for (final o in p.options) '${o.label}: ${formatKes(o.priceCents)}, ${o.available} left'].join('\n')),
                  isThreeLine: p.options.length > 1,
                  trailing: const Icon(Icons.chevron_right_rounded),
                  onTap: () => context.push('/product/${p.id}/options'),
                ),
              )
            else ...[
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(
                    child: TextFormField(
                      controller: _price,
                      keyboardType: TextInputType.number,
                      inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                      decoration: InputDecoration(labelText: 'Price', prefixText: 'KES ', errorText: fe['priceCents']),
                      validator: (v) {
                        final n = int.tryParse((v ?? '').trim());
                        if (n == null || n < 1) return 'At least KES 1';
                        if (n > 10000000) return 'At most KES 10,000,000';
                        return null;
                      },
                    ),
                  ),
                  Gap.m,
                  Expanded(
                    child: TextFormField(
                      controller: _stock,
                      keyboardType: TextInputType.number,
                      inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                      decoration: InputDecoration(labelText: 'In stock', errorText: fe['stockQuantity']),
                      validator: (v) => int.tryParse((v ?? '').trim()) == null ? 'How many do you have?' : null,
                    ),
                  ),
                ],
              ),
              const Padding(
                padding: EdgeInsets.only(top: 4),
                child: Text('Whole shillings only: M-Pesa does not move cents.', style: TextStyle(fontSize: 12)),
              ),
              if (_editing)
                Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton.icon(
                    onPressed: () => context.push('/product/${p!.id}/options'),
                    icon: const Icon(Icons.tune_rounded),
                    label: const Text('Sold in sizes, weights or colours? Add options'),
                  ),
                ),
            ],
            Gap.m,
            TextFormField(
              controller: _lowAt,
              keyboardType: TextInputType.number,
              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
              decoration: InputDecoration(
                labelText: 'Alert me when stock falls to',
                helperText: 'You get a notification. 0 = no alerts.',
                errorText: fe['lowStockThreshold'],
              ),
              validator: (v) => int.tryParse((v ?? '').trim()) == null ? 'Enter a number (0 for no alerts)' : null,
            ),
            Gap.m,
            TextFormField(
              controller: _sku,
              decoration: InputDecoration(labelText: 'Your code (SKU, optional)', errorText: fe['sku']),
              validator: (v) => (v ?? '').trim().isEmpty || RegExp(r'^[A-Za-z0-9._-]{1,64}$').hasMatch(v!.trim())
                  ? null
                  : 'Letters, numbers, . _ and - only',
            ),
            Gap.l,
            PrimaryButton(label: _editing ? 'Save changes' : 'Add product', busy: _busy, onPressed: _save),
          ],
        ),
      ),
    );
  }
}
