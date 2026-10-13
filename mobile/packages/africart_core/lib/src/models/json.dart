/// Small helpers for reading the API's JSON safely. The API is the source of
/// truth; a missing optional field becomes null instead of crashing the app.
library;

typedef Json = Map<String, dynamic>;

Json asJson(Object? v) => v is Map ? v.cast<String, dynamic>() : <String, dynamic>{};

List<Json> asJsonList(Object? v) => v is List ? v.whereType<Map>().map((e) => e.cast<String, dynamic>()).toList() : const [];

List<String> asStringList(Object? v) => v is List ? v.map((e) => '$e').toList() : const [];

int asInt(Object? v, [int fallback = 0]) => v is num ? v.toInt() : int.tryParse('$v') ?? fallback;

int? asIntOrNull(Object? v) => v == null ? null : (v is num ? v.toInt() : int.tryParse('$v'));

double? asDoubleOrNull(Object? v) => v == null ? null : (v is num ? v.toDouble() : double.tryParse('$v'));

bool asBool(Object? v, [bool fallback = false]) => v is bool ? v : fallback;

String? asStringOrNull(Object? v) => v == null ? null : '$v';

DateTime? asDate(Object? v) => v == null ? null : DateTime.tryParse('$v');
