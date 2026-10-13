import 'package:africart_core/africart_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'shopping_location.dart';

final addressesProvider = AsyncNotifierProvider<AddressesController, List<Address>>(AddressesController.new);

class AddressesController extends AsyncNotifier<List<Address>> {
  ApiClient get _api => ref.read(apiClientProvider);

  @override
  Future<List<Address>> build() async {
    if (ref.watch(currentUserProvider) == null) return const [];
    final res = await ref.watch(apiClientProvider).get('/customers/me/addresses');
    return res.list.map(Address.fromJson).toList();
  }

  Future<Address> add({
    required GeoPoint point,
    required String addressLine,
    String? label,
    String? landmark,
    String? deliveryInstructions,
    bool isDefault = false,
  }) async {
    final res = await _api.post('/customers/me/addresses', {
      'lat': point.lat,
      'lng': point.lng,
      'addressLine': addressLine.trim(),
      if (label != null && label.trim().isNotEmpty) 'label': label.trim(),
      if (landmark != null && landmark.trim().isNotEmpty) 'landmark': landmark.trim(),
      if (deliveryInstructions != null && deliveryInstructions.trim().isNotEmpty) 'deliveryInstructions': deliveryInstructions.trim(),
      if (isDefault) 'isDefault': true,
    });
    ref.invalidateSelf();
    return Address.fromJson(res.json);
  }

  Future<void> edit(String id, Map<String, Object?> changes) async {
    await _api.patch('/customers/me/addresses/$id', changes);
    ref.invalidateSelf();
  }

  Future<void> remove(String id) async {
    await _api.delete('/customers/me/addresses/$id');
    ref.invalidateSelf();
  }
}

/// The address the customer is shopping for. Defaults to their default address;
/// falls back to the phone's position when they chose "use my location".
final shoppingLocationProvider = NotifierProvider<ShoppingLocationController, ShoppingLocation?>(ShoppingLocationController.new);

class ShoppingLocationController extends Notifier<ShoppingLocation?> {
  String? _chosenAddressId;
  GeoPoint? _gps;

  @override
  ShoppingLocation? build() {
    final addresses = ref.watch(addressesProvider).value ?? const <Address>[];
    if (_gps != null && _chosenAddressId == null) return ShoppingLocation.gps(_gps!);
    if (addresses.isEmpty) return _gps == null ? null : ShoppingLocation.gps(_gps!);
    final chosen = addresses.where((a) => a.id == _chosenAddressId).firstOrNull;
    return ShoppingLocation.address(chosen ?? addresses.firstWhere((a) => a.isDefault, orElse: () => addresses.first));
  }

  void chooseAddress(Address a) {
    _chosenAddressId = a.id;
    _gps = null;
    state = ShoppingLocation.address(a);
  }

  void useGps(GeoPoint p) {
    _gps = p;
    _chosenAddressId = null;
    state = ShoppingLocation.gps(p);
  }
}
