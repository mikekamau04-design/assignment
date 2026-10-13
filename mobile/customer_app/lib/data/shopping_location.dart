import 'package:africart_core/africart_core.dart';

/// Where to search from: a saved delivery address (preferred), or the phone's
/// position for this session only. The exact position is sent to the API to find
/// shops within 50 km and is never shown to anyone else (spec Sections 7 and 32).
class ShoppingLocation {
  const ShoppingLocation.address(Address this.address) : point = null;
  const ShoppingLocation.gps(GeoPoint this.point) : address = null;

  final Address? address;
  final GeoPoint? point;

  Map<String, Object?> get query => address != null ? {'addressId': address!.id} : {'lat': point!.lat, 'lng': point!.lng};

  String get label => address?.title ?? 'Your current location';
}
