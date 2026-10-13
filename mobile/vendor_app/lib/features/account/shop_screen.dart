import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/models.dart';
import '../../data/vendor.dart';

const _days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/// Shop profile (spec Section 39): details, logo and banner, opening hours (Nairobi time),
/// and the location. After approval the location is locked; moving needs AfriCart's approval.
class ShopScreen extends ConsumerWidget {
  const ShopScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final vendor = ref.watch(vendorProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Shop profile')),
      body: AsyncView(
        value: vendor,
        onRetry: () => ref.invalidate(vendorProvider),
        data: (v) => ListView(
          padding: const EdgeInsets.all(16),
          children: [
            _Images(vendor: v),
            Card(
              child: ListTile(
                leading: const Icon(Icons.palette_outlined),
                title: const Text('Shop colours'),
                subtitle: const Text('Choose how your shop page looks to customers'),
                trailing: const Icon(Icons.chevron_right_rounded),
                onTap: () => context.push('/shop/theme'),
              ),
            ),
            const SectionHeader('Details'),
            _Details(key: ValueKey('${v.description}${v.phone}'), vendor: v),
            const SectionHeader('Opening hours'),
            _HoursEditor(key: ValueKey(v.hours.map((h) => h.toJson()).join()), hours: v.hours),
            const SectionHeader('Location'),
            _Location(vendor: v),
          ],
        ),
      ),
    );
  }
}

class _Images extends ConsumerStatefulWidget {
  const _Images({required this.vendor});
  final VendorProfile vendor;
  @override
  ConsumerState<_Images> createState() => _ImagesState();
}

class _ImagesState extends ConsumerState<_Images> {
  String? _busy;

  Future<void> _change(String kind) async {
    final f = await pickPhoto(context);
    if (f == null) return;
    setState(() => _busy = kind);
    try {
      await ref.read(vendorProvider.notifier).uploadImage(kind, f);
      if (mounted) showMessage(context, kind == 'logo' ? 'Logo updated.' : 'Banner updated.');
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  @override
  Widget build(BuildContext context) => Column(
    children: [
      Stack(
        clipBehavior: Clip.none,
        children: [
          AspectRatio(aspectRatio: 3, child: NetImage(widget.vendor.bannerUrl, icon: Icons.panorama_outlined)),
          Positioned(
            right: 8,
            top: 8,
            child: FilledButton.tonalIcon(
              style: FilledButton.styleFrom(minimumSize: const Size(0, 36)),
              onPressed: _busy == null ? () => _change('banner') : null,
              icon: const Icon(Icons.photo_camera_outlined, size: 18),
              label: Text(_busy == 'banner' ? 'Uploading…' : 'Banner'),
            ),
          ),
        ],
      ),
      Gap.s,
      Row(
        children: [
          NetImage(widget.vendor.logoUrl, width: 64, height: 64, icon: Icons.storefront_outlined),
          Gap.m,
          Expanded(child: Text(widget.vendor.shopName, style: Theme.of(context).textTheme.titleMedium)),
          OutlinedButton(
            style: OutlinedButton.styleFrom(minimumSize: const Size(0, 40)),
            onPressed: _busy == null ? () => _change('logo') : null,
            child: Text(_busy == 'logo' ? 'Uploading…' : 'Change logo'),
          ),
        ],
      ),
    ],
  );
}

class _Details extends ConsumerStatefulWidget {
  const _Details({super.key, required this.vendor});
  final VendorProfile vendor;
  @override
  ConsumerState<_Details> createState() => _DetailsState();
}

class _DetailsState extends ConsumerState<_Details> {
  final _form = GlobalKey<FormState>();
  late final _description = TextEditingController(text: widget.vendor.description);
  late final _phone = TextEditingController(text: widget.vendor.phone?.replaceFirst('+254', '0'));
  bool _busy = false;
  Object? _error;

  @override
  void dispose() {
    _description.dispose();
    _phone.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (!_form.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(vendorProvider.notifier).updateShop({
        'description': _description.text.trim().isEmpty ? null : _description.text.trim(),
        if (_phone.text.trim().isNotEmpty) 'phone': _phone.text.trim(),
      });
      if (mounted) showMessage(context, 'Shop details saved.');
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final fe = fieldErrorsOf(_error);
    return Form(
      key: _form,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          FormErrorBanner(_error),
          TextFormField(
            controller: _description,
            maxLines: 3,
            maxLength: 1000,
            decoration: InputDecoration(labelText: 'Description', errorText: fe['description']),
          ),
          TextFormField(
            controller: _phone,
            keyboardType: TextInputType.phone,
            decoration: InputDecoration(labelText: 'Shop phone (for riders)', errorText: fe['phone']),
            validator: (v) => (v ?? '').trim().isEmpty ? null : Validators.kenyanPhone(v),
          ),
          Gap.m,
          PrimaryButton(label: 'Save details', busy: _busy, onPressed: _save),
        ],
      ),
    );
  }
}

class _HoursEditor extends ConsumerStatefulWidget {
  const _HoursEditor({super.key, required this.hours});
  final List<HoursEntry> hours;
  @override
  ConsumerState<_HoursEditor> createState() => _HoursEditorState();
}

class _HoursEditorState extends ConsumerState<_HoursEditor> {
  late List<HoursEntry> _hours = [
    for (var d = 0; d < 7; d++)
      widget.hours.where((h) => h.dayOfWeek == d).firstOrNull ?? HoursEntry(dayOfWeek: d, opens: '08:00', closes: '18:00', closed: d == 0),
  ];
  bool _busy = false;

  Future<String?> _pick(String current) async {
    final parts = current.split(':');
    final t = await showTimePicker(
      context: context,
      initialTime: TimeOfDay(hour: int.parse(parts[0]), minute: int.parse(parts[1])),
      builder: (c, child) => MediaQuery(data: MediaQuery.of(c).copyWith(alwaysUse24HourFormat: true), child: child!),
    );
    return t == null ? null : '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
  }

  Future<void> _save() async {
    setState(() => _busy = true);
    try {
      await ref.read(vendorProvider.notifier).setHours(_hours);
      if (mounted) showMessage(context, 'Opening hours saved.');
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Card(
    child: Padding(
      padding: const EdgeInsets.all(8),
      child: Column(
        children: [
          if (widget.hours.isEmpty)
            const ListTile(
              leading: Icon(Icons.info_outline_rounded),
              title: Text('No opening hours saved yet'),
              subtitle: Text(
                'Your shop takes orders whenever the open switch is on. Save these suggested hours to open and close automatically.',
              ),
            ),
          for (var d = 1; d <= 7; d++) _row(d % 7), // Monday first; Sunday last
          const Padding(
            padding: EdgeInsets.all(8),
            child: Text('Nairobi time. Hours past midnight are fine (e.g. 18:00 – 02:00).', style: TextStyle(fontSize: 12)),
          ),
          PrimaryButton(label: 'Save opening hours', busy: _busy, onPressed: _save),
        ],
      ),
    ),
  );

  Widget _row(int day) {
    final h = _hours[day];
    void set(HoursEntry next) => setState(() => _hours = [..._hours]..[day] = next);
    return Row(
      children: [
        SizedBox(width: 92, child: Text(_days[day])),
        Switch(
          value: !h.closed,
          onChanged: (open) => set(h.copyWith(closed: !open)),
        ),
        if (h.closed)
          const Expanded(child: Text('Closed'))
        else ...[
          TextButton(
            onPressed: () async {
              final t = await _pick(h.opens);
              if (t != null) set(h.copyWith(opens: t));
            },
            child: Text(h.opens),
          ),
          const Text('–'),
          TextButton(
            onPressed: () async {
              final t = await _pick(h.closes);
              if (t != null) set(h.copyWith(closes: t));
            },
            child: Text(h.closes),
          ),
        ],
      ],
    );
  }
}

class _Location extends ConsumerWidget {
  const _Location({required this.vendor});
  final VendorProfile vendor;

  @override
  Widget build(BuildContext context, WidgetRef ref) => Card(
    child: Column(
      children: [
        ListTile(
          leading: const Icon(Icons.place_outlined),
          title: Text(vendor.address ?? 'Location'),
          subtitle: Text(
            [if (vendor.county != null) '${vendor.county!.name} County', if (vendor.locationLocked) 'Locked after approval'].join(' · '),
          ),
        ),
        if (vendor.location != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
            child: SizedBox(
              height: 180,
              child: ClipRRect(
                borderRadius: BorderRadius.circular(12),
                child: OsmMap(
                  semanticLabel: 'Map of your shop',
                  zoom: 16,
                  pins: [MapPin(point: vendor.location!, kind: PinKind.shop, label: vendor.shopName)],
                ),
              ),
            ),
          ),
        if (vendor.pendingLocationChange)
          const ListTile(leading: Icon(Icons.hourglass_top_rounded), title: Text('Your move request is waiting for AfriCart’s decision.'))
        else
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
            child: OutlinedButton.icon(
              onPressed: () => showDialog<void>(
                context: context,
                builder: (_) => _MoveDialog(locked: vendor.locationLocked),
              ),
              icon: const Icon(Icons.edit_location_alt_outlined),
              label: Text(vendor.locationLocked ? 'Request a move' : 'Update location'),
            ),
          ),
      ],
    ),
  );
}

class _MoveDialog extends ConsumerStatefulWidget {
  const _MoveDialog({required this.locked});
  final bool locked;
  @override
  ConsumerState<_MoveDialog> createState() => _MoveDialogState();
}

class _MoveDialogState extends ConsumerState<_MoveDialog> {
  final _address = TextEditingController();
  final _reason = TextEditingController();
  GeoPoint? _point;
  bool _busy = false;
  Object? _error;

  @override
  void dispose() {
    _address.dispose();
    _reason.dispose();
    super.dispose();
  }

  Future<void> _locate() async {
    if (!await explainLocation(
      context,
      title: 'Pin the new location',
      message: 'Stand inside the shop at its new place. Riders navigate to this point.',
    )) {
      return;
    }
    try {
      final p = await currentPosition();
      setState(() => _point = p);
    } on LocationUnavailable catch (e) {
      setState(() => _error = ApiException(status: 0, errorCode: 'LOCATION', message: e.message));
    }
  }

  Future<void> _pickOnMap() async {
    final p = await Navigator.of(context).push<GeoPoint>(
      MaterialPageRoute(
        builder: (_) => MapPickerScreen(initial: _point, title: 'Pin the new location', hint: 'Tap the map where the shop is now.'),
      ),
    );
    if (p != null && mounted) setState(() => _point = p);
  }

  Future<void> _send() async {
    if (_point == null || _address.text.trim().length < 3 || (widget.locked && _reason.text.trim().length < 5)) {
      return setState(
        () => _error = const ApiException(
          status: 422,
          errorCode: 'FORM',
          message: 'Pin the location, describe the address, and give a reason (5+ characters).',
        ),
      );
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final notifier = ref.read(vendorProvider.notifier);
      if (widget.locked) {
        final msg = await notifier.requestMove(point: _point!, addressText: _address.text, reason: _reason.text);
        if (mounted) showMessage(context, msg ?? 'Move requested. AfriCart will review it.');
      } else {
        await notifier.updateShop({'lat': _point!.lat, 'lng': _point!.lng, 'addressText': _address.text.trim()});
        if (mounted) showMessage(context, 'Location updated.');
      }
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: Text(widget.locked ? 'Request a move' : 'Update location'),
    content: SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (widget.locked) const Text('Your shop is approved, so AfriCart checks a move before customers see it.'),
          Gap.m,
          FormErrorBanner(_error),
          OutlinedButton.icon(
            onPressed: _locate,
            icon: Icon(_point == null ? Icons.my_location_rounded : Icons.check_circle_rounded),
            label: Text(_point == null ? 'Use my location' : 'Location pinned'),
          ),
          TextButton.icon(onPressed: _pickOnMap, icon: const Icon(Icons.map_rounded), label: const Text('Choose on the map')),
          Gap.m,
          TextField(
            controller: _address,
            decoration: const InputDecoration(labelText: 'New address', hintText: 'Street, building, landmark'),
          ),
          if (widget.locked) ...[
            Gap.m,
            TextField(
              controller: _reason,
              maxLength: 500,
              decoration: const InputDecoration(labelText: 'Why are you moving?'),
            ),
          ],
        ],
      ),
    ),
    actions: [
      TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
      FilledButton(
        style: FilledButton.styleFrom(minimumSize: const Size(0, 44)),
        onPressed: _busy ? null : _send,
        child: Text(widget.locked ? 'Send request' : 'Save'),
      ),
    ],
  );
}
