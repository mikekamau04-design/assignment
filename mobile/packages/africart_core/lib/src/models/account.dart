import 'json.dart';
import 'catalog.dart';

class AppUser {
  const AppUser({
    required this.id,
    required this.fullName,
    required this.email,
    required this.phone,
    required this.emailVerified,
    required this.phoneVerified,
    required this.roles,
    this.status = 'ACTIVE',
    this.county,
  });
  factory AppUser.fromJson(Object? json) {
    final j = asJson(json);
    return AppUser(
      id: '${j['id']}',
      fullName: '${j['fullName'] ?? ''}',
      email: '${j['email'] ?? ''}',
      phone: '${j['phone'] ?? ''}',
      emailVerified: asBool(j['emailVerified']),
      phoneVerified: asBool(j['phoneVerified']),
      status: '${j['status'] ?? 'ACTIVE'}',
      roles: asStringList(j['roles']),
      county: IdName.fromJson(j['county']),
    );
  }
  final String id;
  final String fullName;
  final String email;
  final String phone;
  final bool emailVerified;
  final bool phoneVerified;
  final String status;
  final List<String> roles;
  final IdName? county;

  String get firstName => fullName.trim().split(RegExp(r'\s+')).first;
}

class TokenPair {
  const TokenPair({required this.accessToken, required this.refreshToken});
  factory TokenPair.fromJson(Object? json) {
    final j = asJson(json);
    return TokenPair(accessToken: '${j['accessToken']}', refreshToken: '${j['refreshToken']}');
  }
  final String accessToken;
  final String refreshToken;
}

class County {
  const County({required this.id, required this.name});
  factory County.fromJson(Json j) => County(id: asInt(j['id']), name: '${j['name']}');
  final int id;
  final String name;
}

class GeoPoint {
  const GeoPoint(this.lat, this.lng);
  static GeoPoint? fromJson(Object? json) {
    final j = asJson(json);
    final lat = asDoubleOrNull(j['lat']);
    final lng = asDoubleOrNull(j['lng']);
    return lat == null || lng == null ? null : GeoPoint(lat, lng);
  }

  final double lat;
  final double lng;
}

class Address {
  const Address({
    required this.id,
    required this.addressLine,
    required this.location,
    this.label,
    this.county,
    this.subCounty,
    this.landmark,
    this.deliveryInstructions,
    this.isDefault = false,
  });
  factory Address.fromJson(Json j) => Address(
    id: '${j['id']}',
    label: asStringOrNull(j['label']),
    location: GeoPoint.fromJson(j['location']) ?? const GeoPoint(0, 0),
    county: IdName.fromJson(j['county']),
    subCounty: IdName.fromJson(j['subCounty']),
    addressLine: '${j['addressLine'] ?? ''}',
    landmark: asStringOrNull(j['landmark']),
    deliveryInstructions: asStringOrNull(j['deliveryInstructions']),
    isDefault: asBool(j['isDefault']),
  );
  final String id;
  final String? label;
  final GeoPoint location;
  final IdName? county;
  final IdName? subCounty;
  final String addressLine;
  final String? landmark;
  final String? deliveryInstructions;
  final bool isDefault;

  String get title => (label == null || label!.isEmpty) ? addressLine : label!;
}

class AppNotification {
  const AppNotification({
    required this.id,
    required this.type,
    required this.title,
    required this.body,
    required this.createdAt,
    this.data = const {},
    this.readAt,
  });
  factory AppNotification.fromJson(Json j) => AppNotification(
    id: '${j['id']}',
    type: '${j['type']}',
    title: '${j['title']}',
    body: '${j['body']}',
    data: asJson(j['data']),
    readAt: asDate(j['readAt']),
    createdAt: asDate(j['createdAt']) ?? DateTime.now(),
  );
  final String id;
  final String type;
  final String title;
  final String body;
  final Json data;
  final DateTime? readAt;
  final DateTime createdAt;

  bool get isRead => readAt != null;
  String? get orderId => asStringOrNull(data['orderId']);
}

class Inbox {
  const Inbox({required this.items, required this.unread});
  factory Inbox.fromJson(Object? json) {
    final j = asJson(json);
    return Inbox(items: asJsonList(j['items']).map(AppNotification.fromJson).toList(), unread: asInt(j['unread']));
  }
  final List<AppNotification> items;
  final int unread;
}
