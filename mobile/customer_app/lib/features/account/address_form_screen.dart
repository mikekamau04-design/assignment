import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/addresses.dart';
import '../home/location_sheet.dart';

/// A new delivery address: the pin comes from the phone's location (taken while
/// standing at the address), the words help the rider find the door.
class AddressFormScreen extends ConsumerStatefulWidget {
  const AddressFormScreen({super.key, this.returnTo});
  final String? returnTo;

  @override
  ConsumerState<AddressFormScreen> createState() => _AddressFormScreenState();
}

class _AddressFormScreenState extends ConsumerState<AddressFormScreen> {
  final _form = GlobalKey<FormState>();
  final _line = TextEditingController();
  final _landmark = TextEditingController();
  final _instructions = TextEditingController();
  String _label = 'Home';
  bool _makeDefault = true;
  GeoPoint? _point;
  IdName? _county;
  bool _locating = false;
  bool _busy = false;
  Object? _error;

  @override
  void dispose() {
    for (final c in [_line, _landmark, _instructions]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _locate() async {
    if (!await explainShoppingLocation(context)) return;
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

  /// Place the pin on the map instead (e.g. when not standing at the address).
  Future<void> _pickOnMap() async {
    final p = await Navigator.of(context).push<GeoPoint>(
      MaterialPageRoute(
        builder: (_) =>
            MapPickerScreen(initial: _point, title: 'Pin the address', hint: 'Tap the map at the address (zoom in to find the building).'),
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
      throw const ApiException(
        status: 422,
        errorCode: 'OUTSIDE_SERVICE_AREA',
        message: 'AfriCart only delivers in Kenya. This location is outside our service area.',
      );
    }
    setState(() {
      _point = p;
      _county = where.county;
    });
  }

  Future<void> _save() async {
    if (_point == null) {
      return setState(
        () => _error = const ApiException(
          status: 422,
          errorCode: 'LOCATION',
          message: 'Add the location pin first (use your location at the address).',
        ),
      );
    }
    if (!_form.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final saved = await ref
          .read(addressesProvider.notifier)
          .add(
            point: _point!,
            addressLine: _line.text,
            label: _label,
            landmark: _landmark.text,
            deliveryInstructions: _instructions.text,
            isDefault: _makeDefault,
          );
      ref.read(shoppingLocationProvider.notifier).chooseAddress(saved);
      if (!mounted) return;
      // Let go of the keyboard before leaving, so no field of a closed screen keeps focus.
      FocusManager.instance.primaryFocus?.unfocus();
      showMessage(context, 'Address saved.');
      if (widget.returnTo != null) {
        context.pushReplacement(widget.returnTo!);
      } else {
        context.pop();
      }
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final fieldErrors = fieldErrorsOf(_error);
    return Scaffold(
      appBar: AppBar(title: const Text('New delivery address')),
      body: Form(
        key: _form,
        child: FormPage(
          children: [
            FormErrorBanner(_error),
            Card(
              child: ListTile(
                leading: Icon(
                  _point == null ? Icons.location_searching_rounded : Icons.location_on_rounded,
                  color: _point == null ? null : AfriCartColors.good,
                ),
                title: Text(_point == null ? 'Location pin' : 'Pin set${_county == null ? '' : ' · ${_county!.name} County'}'),
                subtitle: Text(
                  _point == null
                      ? 'Use your location while you are at this address, or choose it on the map.'
                      : 'The rider navigates here. Only riders delivering your orders see it.',
                ),
                trailing: _locating
                    ? const SizedBox(width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 2.5))
                    : TextButton(onPressed: _locate, child: Text(_point == null ? 'Use my location' : 'Update')),
              ),
            ),
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(
                onPressed: _locating ? null : _pickOnMap,
                icon: const Icon(Icons.map_rounded),
                label: Text(_point == null ? 'Choose on the map' : 'Adjust on the map'),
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
                      semanticLabel: 'Map of the address pin',
                      zoom: 16,
                      pins: [MapPin(point: _point!, kind: PinKind.dropoff, label: 'This address')],
                    ),
                  ),
                ),
              ),
            Gap.m,
            SegmentedButton<String>(
              segments: const [
                ButtonSegment(value: 'Home', label: Text('Home'), icon: Icon(Icons.home_outlined)),
                ButtonSegment(value: 'Work', label: Text('Work'), icon: Icon(Icons.work_outline_rounded)),
                ButtonSegment(value: 'Other', label: Text('Other'), icon: Icon(Icons.place_outlined)),
              ],
              selected: {_label},
              onSelectionChanged: (s) => setState(() => _label = s.first),
            ),
            Gap.m,
            TextFormField(
              controller: _line,
              decoration: InputDecoration(
                labelText: 'Address',
                hintText: 'e.g. Kenyatta Avenue, ICEA Building, 4th floor',
                errorText: fieldErrors['addressLine'],
              ),
              validator: (v) => (v ?? '').trim().length < 5 ? 'Describe the address (building, street, estate)' : null,
            ),
            Gap.m,
            TextFormField(
              controller: _landmark,
              decoration: InputDecoration(
                labelText: 'Landmark (optional)',
                hintText: 'e.g. Opposite the GPO',
                errorText: fieldErrors['landmark'],
              ),
            ),
            Gap.m,
            TextFormField(
              controller: _instructions,
              maxLines: 2,
              decoration: InputDecoration(
                labelText: 'Instructions for the rider (optional)',
                errorText: fieldErrors['deliveryInstructions'],
              ),
            ),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              value: _makeDefault,
              onChanged: (v) => setState(() => _makeDefault = v),
              title: const Text('Use as my default address'),
            ),
            Gap.m,
            PrimaryButton(label: 'Save address', busy: _busy, onPressed: _save),
          ],
        ),
      ),
    );
  }
}
