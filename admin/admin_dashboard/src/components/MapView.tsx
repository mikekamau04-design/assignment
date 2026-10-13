import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef } from 'react';

/**
 * A map with pins, drawn with OpenStreetMap tiles (free, no API key). The
 * OpenStreetMap credit stays visible, as their tile usage policy requires.
 * Pins are plain CSS markers (no image files), coloured by kind and state.
 */

export type PinKind = 'shop' | 'rider' | 'pickup' | 'dropoff';
export type PinTone = 'good' | 'warn' | 'bad' | 'neutral';

export interface MapPin {
  id: string;
  lat: number;
  lng: number;
  kind: PinKind;
  tone?: PinTone;
  /** Shown on hover and in the popup. */
  title: string;
  /** Extra popup line (plain text). */
  detail?: string;
  /** Short text inside the pin (e.g. a stop number). */
  badge?: string;
  onClick?: () => void;
}

const ICON: Record<PinKind, string> = { shop: '🏪', rider: '🛵', pickup: '📦', dropoff: '🏠' };
const NAIROBI: L.LatLngTuple = [-1.2864, 36.8219];

function pinIcon(p: MapPin) {
  const inner = p.badge ?? ICON[p.kind];
  return L.divIcon({
    className: '',
    html: `<span class="map-pin map-pin--${p.kind} map-pin--${p.tone ?? 'neutral'}" aria-hidden="true">${inner}</span>`,
    iconSize: [36, 44],
    iconAnchor: [18, 44], // the point under the pin
    popupAnchor: [0, -40],
  });
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function MapView({
  pins,
  height = 360,
  label,
  path,
  fitKey,
}: {
  pins: MapPin[];
  height?: number | string;
  /** Accessible description of what the map shows. */
  label: string;
  /** Optional route drawn through these points, in order. */
  path?: { lat: number; lng: number }[];
  /** Re-fit the view when this changes (not on every live update). */
  fitKey?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const fitted = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!box.current || map.current) return undefined;
    const m = L.map(box.current, { scrollWheelZoom: false, zoomControl: true }).setView(NAIROBI, 11);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
    }).addTo(m);
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    const m = map.current;
    const g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    if (path && path.length > 1) {
      L.polyline(
        path.map((p) => [p.lat, p.lng] as L.LatLngTuple),
        { color: '#0f7b5f', weight: 4, opacity: 0.7, dashArray: '8 8' },
      ).addTo(g);
    }
    for (const p of pins) {
      const marker = L.marker([p.lat, p.lng], { icon: pinIcon(p), title: p.title, alt: p.title, keyboard: true });
      marker.bindPopup(`<strong>${escape(p.title)}</strong>${p.detail ? `<br>${escape(p.detail)}` : ''}`);
      if (p.onClick) marker.on('click', p.onClick);
      marker.addTo(g);
    }
    const key = fitKey ?? pins.map((p) => p.id).join(',');
    if (pins.length && fitted.current !== key) {
      fitted.current = key;
      if (pins.length === 1) m.setView([pins[0].lat, pins[0].lng], 15);
      else m.fitBounds(L.latLngBounds(pins.map((p) => [p.lat, p.lng] as L.LatLngTuple)), { padding: [40, 40], maxZoom: 15 });
    }
  }, [pins, path, fitKey]);

  return <div ref={box} className="map-view" style={{ height }} role="region" aria-label={label} />;
}

/** The map's legend (colour + words, never colour alone). */
export function MapLegend({ items }: { items: { kind: PinKind; tone?: PinTone; text: string }[] }) {
  return (
    <ul className="map-legend">
      {items.map((i) => (
        <li key={`${i.kind}-${i.tone}-${i.text}`}>
          <span className={`map-pin map-pin--small map-pin--${i.kind} map-pin--${i.tone ?? 'neutral'}`} aria-hidden="true">
            {ICON[i.kind]}
          </span>{' '}
          {i.text}
        </li>
      ))}
    </ul>
  );
}
