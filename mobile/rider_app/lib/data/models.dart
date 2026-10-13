import 'package:africart_core/africart_core.dart';

/// Rider account states (AfriCart decides; the rider can only see them).
/// A rejected application is INACTIVE with a reason; sending new documents puts it back in review.
const riderStatusText = {
  'PENDING_VERIFICATION': 'Being verified',
  'ACTIVE': 'Verified',
  'INACTIVE': 'Not active',
  'SUSPENDED': 'Suspended',
};

const vehicleTypes = {'MOTORBIKE': 'Motorbike (boda boda)', 'BICYCLE': 'Bicycle', 'TUK_TUK': 'Tuk-tuk', 'CAR': 'Car', 'VAN': 'Van'};

const documentText = {
  'NATIONAL_ID_FRONT': 'National ID (front)',
  'NATIONAL_ID_BACK': 'National ID (back)',
  'DRIVING_LICENCE': 'Driving licence',
  'VEHICLE_LOGBOOK': 'Vehicle logbook',
  'INSURANCE': 'Insurance',
  'PROFILE_PHOTO': 'Profile photo',
};

class RiderDocument {
  const RiderDocument({required this.id, required this.type, required this.reviewStatus, this.reviewNote});
  factory RiderDocument.fromJson(Json j) => RiderDocument(
    id: '${j['id']}',
    type: '${j['type']}',
    reviewStatus: '${j['reviewStatus']}',
    reviewNote: asStringOrNull(j['reviewNote']),
  );
  final String id;
  final String type;
  final String reviewStatus;
  final String? reviewNote;

  String get label => documentText[type] ?? humanize(type);
}

class Vehicle {
  const Vehicle({required this.type, this.plateNumber, this.make, this.color, this.drivingLicenceNo});
  factory Vehicle.fromJson(Object? json) {
    final j = asJson(json);
    return Vehicle(
      type: '${j['type'] ?? 'MOTORBIKE'}',
      plateNumber: asStringOrNull(j['plateNumber']),
      make: asStringOrNull(j['make']),
      color: asStringOrNull(j['color']),
      drivingLicenceNo: asStringOrNull(j['drivingLicenceNo']),
    );
  }
  final String type;
  final String? plateNumber;
  final String? make;
  final String? color;
  final String? drivingLicenceNo;

  String get label => vehicleTypes[type] ?? humanize(type);

  /// "Blue Boxer · KMXY 123Q"
  String get summary => [
    [color, make].whereType<String>().join(' '),
    ?plateNumber,
  ].where((s) => s.isNotEmpty).join(' · ');
}

class RiderProfile {
  const RiderProfile({
    required this.status,
    required this.availability,
    required this.vehicle,
    required this.rating,
    required this.documents,
    this.rejectionReason,
    this.photoUrl,
    this.county,
    this.reportEverySeconds,
  });
  factory RiderProfile.fromJson(Object? json) {
    final j = asJson(json);
    return RiderProfile(
      status: '${j['status']}',
      availability: '${j['availability'] ?? 'OFFLINE'}',
      rejectionReason: asStringOrNull(j['rejectionReason']),
      photoUrl: asStringOrNull(j['photoUrl']),
      vehicle: Vehicle.fromJson(j['vehicle']),
      county: IdName.fromJson(j['county']),
      rating: RatingSummary.fromJson(j['rating']),
      reportEverySeconds: asIntOrNull(asJson(j['locationSharing'])['reportEverySeconds']),
      documents: asJsonList(j['documents']).map(RiderDocument.fromJson).toList(),
    );
  }
  final String status;

  /// OFFLINE, ONLINE (waiting for requests) or ON_DELIVERY.
  final String availability;
  final String? rejectionReason;
  final String? photoUrl;
  final Vehicle vehicle;
  final IdName? county;
  final RatingSummary rating;

  /// How often the API wants a location point; null while offline (send nothing).
  final int? reportEverySeconds;
  final List<RiderDocument> documents;

  bool get verified => status == 'ACTIVE';
  bool get isOnline => availability != 'OFFLINE';
  bool get onDelivery => availability == 'ON_DELIVERY';
  bool get rejected => status == 'INACTIVE' && rejectionReason != null;
}

/// A delivery request waiting for this rider's answer. The customer's address is not part of it:
/// only the area, until everything is collected.
class DeliveryOffer {
  const DeliveryOffer({
    required this.offerId,
    required this.deliveryId,
    required this.orderNumber,
    required this.expiresAt,
    required this.pickups,
    required this.dropoffArea,
    required this.routeKm,
    required this.earningCents,
    this.distanceToFirstPickupKm,
  });
  factory DeliveryOffer.fromJson(Json j) => DeliveryOffer(
    offerId: '${j['offerId']}',
    deliveryId: '${j['deliveryId']}',
    orderNumber: '${j['orderNumber']}',
    expiresAt: asDate(j['expiresAt']) ?? DateTime.now(),
    pickups: asStringList(j['pickups']),
    dropoffArea: '${j['dropoffArea'] ?? ''}',
    routeKm: asDoubleOrNull(j['routeKm']) ?? 0,
    distanceToFirstPickupKm: asDoubleOrNull(j['distanceToFirstPickupKm']),
    earningCents: asInt(j['earningCents']),
  );
  final String offerId;
  final String deliveryId;
  final String orderNumber;
  final DateTime expiresAt;
  final List<String> pickups;
  final String dropoffArea;
  final double routeKm;
  final double? distanceToFirstPickupKm;
  final int earningCents;
}

class StopItem {
  const StopItem(this.name, this.quantity);
  factory StopItem.fromJson(Json j) => StopItem('${j['name']}', asInt(j['quantity'], 1));
  final String name;
  final int quantity;
}

/// One stop of a delivery: a shop to collect from (PICKUP) or the customer (DROPOFF).
class RouteStop {
  const RouteStop({
    required this.stopId,
    required this.sequence,
    required this.type,
    required this.status,
    this.shopName,
    this.shopAddress,
    this.shopPhone,
    this.shopReady = false,
    this.items = const [],
    this.location,
    this.area,
    this.customerName,
    this.customerPhone,
    this.address,
    this.instructions,
  });
  factory RouteStop.fromJson(Json j) {
    final shop = asJson(j['shop']);
    final customer = asJson(j['customer']);
    final loc = j['location'] == null ? null : asJson(j['location']);
    return RouteStop(
      stopId: '${j['stopId']}',
      sequence: asInt(j['sequence']),
      type: '${j['type']}',
      status: '${j['status']}',
      shopName: asStringOrNull(shop['name']),
      shopAddress: asStringOrNull(shop['address']),
      shopPhone: asStringOrNull(shop['phone']),
      shopReady: j['shopReady'] == true,
      items: asJsonList(j['items']).map(StopItem.fromJson).toList(),
      location: loc == null || loc['lat'] == null ? null : GeoPoint(asDoubleOrNull(loc['lat'])!, asDoubleOrNull(loc['lng'])!),
      area: asStringOrNull(j['area']),
      customerName: asStringOrNull(customer['firstName']),
      customerPhone: asStringOrNull(customer['phone']),
      address: asStringOrNull(j['address']),
      instructions: asStringOrNull(j['instructions']),
    );
  }
  final String stopId;
  final int sequence;

  /// PICKUP or DROPOFF.
  final String type;

  /// PENDING, ARRIVED or COMPLETED.
  final String status;
  final String? shopName;
  final String? shopAddress;
  final String? shopPhone;

  /// The shop has marked its part ready for pickup.
  final bool shopReady;
  final List<StopItem> items;

  /// For the customer: only once everything is collected (null before).
  final GeoPoint? location;
  final String? area;
  final String? customerName;
  final String? customerPhone;
  final String? address;
  final String? instructions;

  bool get isPickup => type == 'PICKUP';
  bool get done => status == 'COMPLETED';
  bool get arrived => status == 'ARRIVED';
}

/// The rider's current delivery. Status: ASSIGNED, EN_ROUTE_TO_PICKUP, PICKING_UP,
/// ALL_COLLECTED, OUT_FOR_DELIVERY (then DELIVERED or FAILED).
class Delivery {
  const Delivery({
    required this.deliveryId,
    this.orderId,
    required this.orderNumber,
    required this.status,
    required this.routeKm,
    required this.earningCents,
    required this.stops,
  });
  factory Delivery.fromJson(Json j) => Delivery(
    deliveryId: '${j['deliveryId']}',
    orderId: asStringOrNull(j['orderId']),
    orderNumber: '${j['orderNumber']}',
    status: '${j['status']}',
    routeKm: asDoubleOrNull(j['routeKm']) ?? 0,
    earningCents: asInt(j['earningCents']),
    stops: asJsonList(j['stops']).map(RouteStop.fromJson).toList()..sort((a, b) => a.sequence.compareTo(b.sequence)),
  );
  final String deliveryId;

  /// To follow the order's live updates (a shop marking its part ready).
  final String? orderId;
  final String orderNumber;
  final String status;
  final double routeKm;
  final int earningCents;
  final List<RouteStop> stops;

  /// At a shop whose order is not ready yet: nothing to do but wait for it.
  bool get waitingForShop => pickups.any((s) => s.arrived && !s.shopReady);

  List<RouteStop> get pickups => stops.where((s) => s.isPickup).toList();
  RouteStop? get dropoff => stops.where((s) => !s.isPickup).firstOrNull;

  /// The next shop to visit, or null once everything is collected.
  RouteStop? get nextPickup => pickups.where((s) => !s.done).firstOrNull;

  bool get allCollected => nextPickup == null;
  bool get outForDelivery => status == 'OUT_FOR_DELIVERY';

  /// A rider may hand the delivery back only before arriving at the first shop (API rule).
  bool get canHandBack => status == 'ASSIGNED' || status == 'EN_ROUTE_TO_PICKUP';
}

const deliveryStatusText = {
  'ASSIGNED': 'Accepted',
  'EN_ROUTE_TO_PICKUP': 'Going to the shop',
  'PICKING_UP': 'Collecting',
  'ALL_COLLECTED': 'Everything collected',
  'OUT_FOR_DELIVERY': 'On the way to the customer',
  'DELIVERED': 'Delivered',
  'FAILED': 'Not delivered',
  'CANCELLED': 'Cancelled',
};

class PastDelivery {
  const PastDelivery({
    required this.deliveryId,
    required this.orderNumber,
    required this.status,
    required this.routeKm,
    required this.earningCents,
    this.deliveredAt,
  });
  factory PastDelivery.fromJson(Json j) => PastDelivery(
    deliveryId: '${j['deliveryId']}',
    orderNumber: '${j['orderNumber']}',
    status: '${j['status']}',
    deliveredAt: asDate(j['deliveredAt']),
    routeKm: asDoubleOrNull(j['routeKm']) ?? 0,
    earningCents: asInt(j['earningCents']),
  );
  final String deliveryId;
  final String orderNumber;
  final String status;
  final DateTime? deliveredAt;
  final double routeKm;
  final int earningCents;
}
