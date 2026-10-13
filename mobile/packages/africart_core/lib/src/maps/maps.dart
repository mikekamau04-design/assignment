import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart' hide Path;

import '../location/location.dart';
import '../models/account.dart';

/// Maps with OpenStreetMap tiles (free, no API key), shared by the three apps.
/// The OpenStreetMap credit stays visible, as their tile usage policy requires.

enum PinKind { shop, rider, pickup, dropoff, me }

class MapPin {
  const MapPin({required this.point, required this.kind, required this.label, this.badge, this.color, this.onTap});
  final GeoPoint point;
  final PinKind kind;

  /// Read by screen readers and shown under a tapped pin.
  final String label;

  /// Short text in the pin instead of its icon (e.g. a stop number).
  final String? badge;
  final Color? color;
  final VoidCallback? onTap;
}

const _icons = {
  PinKind.shop: Icons.storefront_rounded,
  PinKind.rider: Icons.two_wheeler_rounded,
  PinKind.pickup: Icons.inventory_2_rounded,
  PinKind.dropoff: Icons.home_rounded,
  PinKind.me: Icons.person_pin_circle_rounded,
};
const _colors = {
  PinKind.shop: Color(0xFF0F7B5F),
  PinKind.rider: Color(0xFF1F7A8C),
  PinKind.pickup: Color(0xFFD98E04),
  PinKind.dropoff: Color(0xFFC4553A),
  PinKind.me: Color(0xFF6A1B9A),
};

LatLng _ll(GeoPoint p) => LatLng(p.lat, p.lng);

/// Kenya-wide fallback view (Nairobi) when there is nothing to show yet.
const nairobi = GeoPoint(-1.2864, 36.8219);

/// Whether map tiles are downloaded. Widget tests turn this off (no network there).
bool osmTilesEnabled = true;

/// Where map tiles come from. OpenStreetMap's own servers are fine for development and
/// light use; a busy release sets a tile provider here (--dart-define=MAP_TILE_URL=...).
const mapTileUrl = String.fromEnvironment('MAP_TILE_URL', defaultValue: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png');

/// A map with pins (and an optional route), framed to show every pin.
class OsmMap extends StatelessWidget {
  const OsmMap({super.key, required this.pins, this.path = const [], this.onTap, this.zoom = 15, this.semanticLabel = 'Map'});
  final List<MapPin> pins;

  /// A dashed route through these points, in order.
  final List<GeoPoint> path;

  /// Called with the tapped place (for choosing a location).
  final void Function(GeoPoint point)? onTap;
  final double zoom;
  final String semanticLabel;

  @override
  Widget build(BuildContext context) {
    final points = pins.map((p) => _ll(p.point)).toList();
    final options = MapOptions(
      initialCenter: points.isEmpty ? _ll(nairobi) : points.first,
      initialZoom: points.isEmpty ? 11 : zoom,
      initialCameraFit: points.length > 1
          ? CameraFit.coordinates(coordinates: points, padding: const EdgeInsets.all(56), maxZoom: 16)
          : null,
      interactionOptions: const InteractionOptions(flags: InteractiveFlag.all & ~InteractiveFlag.rotate),
      onTap: onTap == null ? null : (_, ll) => onTap!(GeoPoint(ll.latitude, ll.longitude)),
    );
    return Semantics(
      label: semanticLabel,
      child: FlutterMap(
        options: options,
        children: [
          if (osmTilesEnabled) TileLayer(urlTemplate: mapTileUrl, userAgentPackageName: 'africart.app'),
          if (path.length > 1)
            PolylineLayer(
              polylines: [
                Polyline(
                  points: path.map(_ll).toList(),
                  color: const Color(0xFF0F7B5F),
                  strokeWidth: 4,
                  pattern: StrokePattern.dashed(segments: const [10, 8]),
                ),
              ],
            ),
          MarkerLayer(
            markers: [
              for (final p in pins)
                Marker(
                  point: _ll(p.point),
                  width: 44,
                  height: 52,
                  alignment: Alignment.topCenter,
                  child: _Pin(pin: p),
                ),
            ],
          ),
          const _Credit(),
        ],
      ),
    );
  }
}

/// "© OpenStreetMap contributors", as the map data licence requires; shrinks on small maps.
class _Credit extends StatelessWidget {
  const _Credit();

  @override
  Widget build(BuildContext context) => Align(
    alignment: Alignment.bottomRight,
    child: Container(
      margin: const EdgeInsets.all(4),
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(color: Colors.white.withValues(alpha: 0.85), borderRadius: BorderRadius.circular(4)),
      child: const Text(
        '© OpenStreetMap contributors',
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(fontSize: 10, color: Colors.black87),
      ),
    ),
  );
}

class _Pin extends StatelessWidget {
  const _Pin({required this.pin});
  final MapPin pin;

  @override
  Widget build(BuildContext context) {
    final color = pin.color ?? _colors[pin.kind]!;
    return Semantics(
      button: pin.onTap != null,
      label: pin.label,
      child: Tooltip(
        message: pin.label,
        child: GestureDetector(
          onTap: pin.onTap,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 38,
                height: 38,
                decoration: BoxDecoration(
                  color: color,
                  shape: BoxShape.circle,
                  border: Border.all(color: Colors.white, width: 2),
                  boxShadow: const [BoxShadow(color: Colors.black38, blurRadius: 6, offset: Offset(0, 2))],
                ),
                alignment: Alignment.center,
                child: pin.badge != null
                    ? Text(
                        pin.badge!,
                        style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800),
                      )
                    : Icon(_icons[pin.kind], color: Colors.white, size: 20),
              ),
              CustomPaint(size: const Size(12, 8), painter: _PointPainter(color)),
            ],
          ),
        ),
      ),
    );
  }
}

/// The point under a pin, at the exact location.
class _PointPainter extends CustomPainter {
  const _PointPainter(this.color);
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final path = Path()
      ..moveTo(0, 0)
      ..lineTo(size.width, 0)
      ..lineTo(size.width / 2, size.height)
      ..close();
    canvas.drawPath(path, Paint()..color = color);
  }

  @override
  bool shouldRepaint(_PointPainter old) => old.color != color;
}

/// Choose a place on the map: tap where it is, or use the phone's location.
/// Returns the chosen point (or null when cancelled).
class MapPickerScreen extends StatefulWidget {
  const MapPickerScreen({super.key, this.initial, this.title = 'Choose the location', this.hint = 'Tap the map where it is.'});
  final GeoPoint? initial;
  final String title;
  final String hint;

  @override
  State<MapPickerScreen> createState() => _MapPickerScreenState();
}

class _MapPickerScreenState extends State<MapPickerScreen> {
  late GeoPoint? _point = widget.initial;
  int _version = 0; // rebuilds the map to centre on a new point
  bool _locating = false;
  String? _error;

  Future<void> _useMyLocation() async {
    final go = await explainLocation(
      context,
      title: 'Use your location?',
      message: 'Your phone’s location is used once to place the pin. You can move it after.',
    );
    if (!go) return;
    setState(() {
      _locating = true;
      _error = null;
    });
    try {
      final p = await currentPosition();
      setState(() {
        _point = p;
        _version++;
      });
    } on LocationUnavailable catch (e) {
      setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _locating = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(widget.title)),
      body: Stack(
        children: [
          Positioned.fill(
            child: OsmMap(
              key: ValueKey(_version),
              semanticLabel: 'Map to choose the location',
              zoom: _point == null ? 12 : 16,
              pins: [if (_point != null) MapPin(point: _point!, kind: PinKind.shop, label: 'Chosen location')],
              onTap: (p) => setState(() => _point = p),
            ),
          ),
          Positioned(
            left: 12,
            right: 12,
            top: 12,
            child: Card(
              child: Padding(
                padding: const EdgeInsets.all(12),
                child: Text(_error ?? (_point == null ? widget.hint : 'Pin placed. Tap again to move it.')),
              ),
            ),
          ),
        ],
      ),
      bottomNavigationBar: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Row(
            children: [
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: _locating ? null : _useMyLocation,
                  icon: _locating
                      ? const SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2))
                      : const Icon(Icons.my_location_rounded),
                  label: const Text('My location'),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: FilledButton(
                  onPressed: _point == null ? null : () => Navigator.of(context).pop(_point),
                  child: const Text('Use this place'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
