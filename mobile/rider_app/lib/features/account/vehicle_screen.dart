import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/models.dart';
import '../../data/rider.dart';

/// The vehicle. Make and colour help customers spot the rider and can be changed here;
/// the type, number plate and licence were verified by AfriCart, so changing them goes
/// through support.
class VehicleScreen extends ConsumerStatefulWidget {
  const VehicleScreen({super.key});

  @override
  ConsumerState<VehicleScreen> createState() => _VehicleScreenState();
}

class _VehicleScreenState extends ConsumerState<VehicleScreen> {
  final _make = TextEditingController();
  final _color = TextEditingController();
  bool _filled = false;
  bool _busy = false;
  Object? _error;

  @override
  void dispose() {
    _make.dispose();
    _color.dispose();
    super.dispose();
  }

  Future<void> _save(Vehicle v) async {
    final make = _make.text.trim();
    final color = _color.text.trim();
    if (make == (v.make ?? '') && color == (v.color ?? '')) return showMessage(context, 'Nothing has changed.');
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final msg = await ref
          .read(riderProvider.notifier)
          .updateVehicle(make: make.isEmpty || make == v.make ? null : make, color: color.isEmpty || color == v.color ? null : color);
      if (mounted) showMessage(context, msg ?? 'Saved.');
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final rider = ref.watch(riderProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Vehicle')),
      body: AsyncView(
        value: rider,
        onRetry: () => ref.invalidate(riderProvider),
        data: (r) {
          final v = r.vehicle;
          if (!_filled) {
            _make.text = v.make ?? '';
            _color.text = v.color ?? '';
            _filled = true;
          }
          final fe = fieldErrorsOf(_error);
          return FormPage(
            children: [
              KeyValueRow('Type', v.label),
              if (v.plateNumber != null) KeyValueRow('Number plate', v.plateNumber!),
              if (v.drivingLicenceNo != null) KeyValueRow('Driving licence', v.drivingLicenceNo!),
              Gap.s,
              Text(
                'These were verified by AfriCart. To change them, contact AfriCart support.',
                style: Theme.of(context).textTheme.bodySmall,
              ),
              const Divider(height: 32),
              FormErrorBanner(_error),
              TextField(
                controller: _make,
                maxLength: 40,
                textCapitalization: TextCapitalization.words,
                decoration: InputDecoration(labelText: 'Make', hintText: 'e.g. Boxer', errorText: fe['vehicleMake']),
              ),
              Gap.s,
              TextField(
                controller: _color,
                maxLength: 30,
                textCapitalization: TextCapitalization.words,
                decoration: InputDecoration(labelText: 'Colour', hintText: 'e.g. Blue', errorText: fe['vehicleColor']),
              ),
              Gap.m,
              PrimaryButton(label: 'Save', busy: _busy, onPressed: () => _save(v)),
            ],
          );
        },
      ),
    );
  }
}
