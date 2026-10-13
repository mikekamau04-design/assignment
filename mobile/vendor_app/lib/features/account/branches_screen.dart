import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/vendor.dart';

/// "Branches": every shop of this account (e.g. Naivas Westlands, Naivas Nakuru).
/// One login and one wallet; each branch has its own products, orders and ratings.
class BranchesScreen extends ConsumerWidget {
  const BranchesScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final vendor = ref.watch(vendorProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Branches')),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const AddBranchScreen())),
        icon: const Icon(Icons.add_business_rounded),
        label: const Text('Add a branch'),
      ),
      body: AsyncView(
        value: vendor,
        onRetry: () => ref.invalidate(vendorProvider),
        data: (v) => ListView(
          padding: const EdgeInsets.only(bottom: 96),
          children: [
            const Padding(
              padding: EdgeInsets.fromLTRB(16, 16, 16, 8),
              child: Text(
                'Each branch has its own location, products, orders and ratings. Your account and wallet are shared. '
                'Choose the branch you are working on.',
              ),
            ),
            RadioGroup<String>(
              groupValue: v.shopId,
              onChanged: (id) async {
                await ref.read(currentBranchProvider.notifier).select(id);
                final name = v.branches.where((b) => b.id == id).firstOrNull?.name;
                if (context.mounted && name != null) showMessage(context, 'Now working on $name');
              },
              child: Column(
                children: [
                  for (final b in v.branches)
                    RadioListTile<String>(
                      value: b.id,
                      title: Text(b.name, style: const TextStyle(fontWeight: FontWeight.w600)),
                      subtitle: Text(
                        [
                          b.place,
                          switch (b.approvalStatus) {
                            'PENDING' => 'Waiting for AfriCart approval',
                            'REJECTED' => 'Not approved${b.approvalNote == null ? '' : ': ${b.approvalNote}'}',
                            _ => b.isOpen ? 'Open' : 'Closed',
                          },
                        ].where((x) => x.isNotEmpty).join(' · '),
                      ),
                      secondary: Icon(switch (b.approvalStatus) {
                        'PENDING' => Icons.hourglass_top_rounded,
                        'REJECTED' => Icons.block_rounded,
                        _ => Icons.storefront_rounded,
                      }),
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

/// Ask AfriCart for a new branch: its name, what it sells, and where it is.
class AddBranchScreen extends ConsumerStatefulWidget {
  const AddBranchScreen({super.key});

  @override
  ConsumerState<AddBranchScreen> createState() => _AddBranchScreenState();
}

class _AddBranchScreenState extends ConsumerState<AddBranchScreen> {
  final _form = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _address = TextEditingController();
  final _description = TextEditingController();
  int? _categoryId;
  GeoPoint? _point;
  IdName? _county;
  bool _locating = false;
  bool _busy = false;
  Object? _error;

  @override
  void dispose() {
    _name.dispose();
    _address.dispose();
    _description.dispose();
    super.dispose();
  }

  Future<void> _locate() async {
    final go = await explainLocation(
      context,
      title: 'Pin the branch location',
      message: 'Stand inside the new branch. Customers within 50 km of it will find it, and riders navigate there.',
    );
    if (!go) return;
    setState(() {
      _locating = true;
      _error = null;
    });
    try {
      await _usePoint(await currentPosition());
    } on LocationUnavailable catch (e) {
      setState(() => _error = ApiException(status: 0, errorCode: 'LOCATION', message: e.message));
    } catch (e) {
      setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _locating = false);
    }
  }

  /// Place the pin on an OpenStreetMap map instead of standing at the branch.
  Future<void> _pickOnMap() async {
    final p = await Navigator.of(context).push<GeoPoint>(
      MaterialPageRoute(
        builder: (_) => MapPickerScreen(initial: _point, title: 'Pin the branch', hint: 'Tap the map where the branch is.'),
      ),
    );
    if (p == null || !mounted) return;
    setState(() {
      _locating = true;
      _error = null;
    });
    try {
      await _usePoint(p);
    } catch (e) {
      setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _locating = false);
    }
  }

  /// Checks the point is in Kenya and finds its county.
  Future<void> _usePoint(GeoPoint p) async {
    final where = await resolvePoint(ref.read(apiClientProvider), p);
    if (!where.inServiceArea) {
      throw const ApiException(status: 422, errorCode: 'OUTSIDE_SERVICE_AREA', message: 'This location is outside Kenya.');
    }
    setState(() {
      _point = p;
      _county = where.county;
    });
  }

  Future<void> _submit() async {
    setState(() => _error = null);
    if (!_form.currentState!.validate()) return;
    if (_point == null) {
      setState(() => _error = const ApiException(status: 0, errorCode: 'LOCATION', message: 'Pin the branch location first.'));
      return;
    }
    setState(() => _busy = true);
    try {
      final b = await requestBranch(ref, {
        'name': _name.text.trim(),
        'categoryId': _categoryId,
        'lat': _point!.lat,
        'lng': _point!.lng,
        'addressText': _address.text.trim(),
        if (_description.text.trim().isNotEmpty) 'description': _description.text.trim(),
      });
      if (!mounted) return;
      showMessage(context, '${b.name} was sent to AfriCart for approval.');
      Navigator.of(context).pop();
    } catch (e) {
      setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final categories = ref.watch(categoriesProvider).value ?? const <Category>[];
    final fieldErrors = _error is ApiException ? (_error! as ApiException).fieldErrors : const <String, String>{};
    return Scaffold(
      appBar: AppBar(title: const Text('Add a branch')),
      body: Form(
        key: _form,
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            const Text(
              'A branch is another shop of yours in a different place, for example "Naivas Nakuru". '
              'AfriCart checks it before customers can see it.',
            ),
            Gap.m,
            TextFormField(
              controller: _name,
              maxLength: 80,
              textCapitalization: TextCapitalization.words,
              decoration: InputDecoration(labelText: 'Branch name', hintText: 'e.g. Naivas Nakuru', errorText: fieldErrors['name']),
              validator: (v) => (v ?? '').trim().length < 2 ? 'Give the branch a name' : null,
            ),
            DropdownButtonFormField<int>(
              initialValue: _categoryId,
              decoration: const InputDecoration(labelText: 'What it mainly sells'),
              items: [for (final c in categories) DropdownMenuItem(value: c.id, child: Text(c.name))],
              onChanged: (v) => setState(() => _categoryId = v),
              validator: (v) => v == null ? 'Choose a category' : null,
            ),
            Gap.m,
            TextFormField(
              controller: _address,
              maxLength: 200,
              decoration: InputDecoration(
                labelText: 'Where it is',
                hintText: 'Street, building, landmark',
                errorText: fieldErrors['addressText'],
              ),
              validator: (v) => (v ?? '').trim().length < 3 ? 'Describe where the branch is' : null,
            ),
            TextFormField(
              controller: _description,
              maxLength: 1000,
              maxLines: 3,
              minLines: 1,
              decoration: const InputDecoration(labelText: 'About this branch (optional)'),
            ),
            Card(
              child: ListTile(
                leading: Icon(_point == null ? Icons.my_location_rounded : Icons.check_circle_rounded),
                title: Text(_point == null ? 'Branch location' : 'Location pinned${_county == null ? '' : ' · ${_county!.name} County'}'),
                subtitle: Text(
                  _point == null ? 'Use your phone’s location while standing at the branch' : 'Tap to use your phone’s location instead',
                ),
                trailing: _locating
                    ? const SizedBox.square(dimension: 20, child: CircularProgressIndicator(strokeWidth: 2))
                    : const Icon(Icons.chevron_right_rounded),
                onTap: _locating ? null : _locate,
              ),
            ),
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(
                onPressed: _locating ? null : _pickOnMap,
                icon: const Icon(Icons.map_rounded),
                label: Text(_point == null ? 'Or choose it on the map' : 'Adjust on the map'),
              ),
            ),
            if (_point != null)
              SizedBox(
                height: 160,
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(12),
                  child: IgnorePointer(
                    child: OsmMap(
                      key: ValueKey(_point),
                      semanticLabel: 'Map of the branch pin',
                      zoom: 16,
                      pins: [MapPin(point: _point!, kind: PinKind.shop, label: 'The new branch')],
                    ),
                  ),
                ),
              ),
            if (_error != null) ...[Gap.m, Text(errorMessage(_error!), style: TextStyle(color: Theme.of(context).colorScheme.error))],
            Gap.m,
            FilledButton.icon(
              onPressed: _busy ? null : _submit,
              icon: _busy
                  ? const SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2))
                  : const Icon(Icons.send_rounded),
              label: const Text('Send for approval'),
            ),
          ],
        ),
      ),
    );
  }
}

/// The current branch in the app bar; tap to switch (only shown with more than one branch).
class BranchSwitcher extends ConsumerWidget {
  const BranchSwitcher({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final v = ref.watch(vendorProvider).value;
    if (v == null || v.branches.length < 2) return Text(v?.shopName ?? 'Your shop');
    return PopupMenuButton<String>(
      tooltip: 'Switch branch',
      onSelected: (id) => ref.read(currentBranchProvider.notifier).select(id),
      itemBuilder: (_) => [
        for (final b in v.branches)
          CheckedPopupMenuItem(
            value: b.id,
            checked: b.id == v.shopId,
            child: Text(b.approvalStatus == 'APPROVED' ? b.name : '${b.name} (${b.approvalStatus.toLowerCase()})'),
          ),
      ],
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Flexible(child: Text(v.shopName, overflow: TextOverflow.ellipsis)),
          const Icon(Icons.arrow_drop_down_rounded),
        ],
      ),
    );
  }
}
