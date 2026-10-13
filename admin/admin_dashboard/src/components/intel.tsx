/**
 * Building blocks for Data & Intelligence: the data-class label every dataset
 * carries, a self-formatting table, a weekday x hour heatmap, and a map of
 * Kenya with one bubble per county.
 */

import type { ReactNode } from 'react';
import { count, label, money } from '../lib/format';

export type DataClass = 'RAW' | 'AGGREGATED' | 'CALCULATED' | 'ESTIMATE';
export interface Dataset<T = unknown> {
  class: DataClass;
  data: T;
  note?: string;
  method?: string;
}

const CLASS_TEXT: Record<DataClass, [string, string]> = {
  RAW: ['Raw data', 'Individual records, as stored'],
  AGGREGATED: ['Aggregated', 'Counts and sums of recorded events'],
  CALCULATED: ['Calculated', 'Rates, averages, shares and scores computed from the data'],
  ESTIMATE: ['Estimate', 'A projection or prediction, not a fact'],
};

export function DataClassBadge({ cls }: { cls: DataClass }) {
  const [text, help] = CLASS_TEXT[cls];
  return (
    <span className={`badge data-class data-class--${cls.toLowerCase()}`} title={help}>
      {text}
    </span>
  );
}

export function DatasetCard({ title, ds, onExport, children }: { title: string; ds?: Dataset; onExport?: () => void; children: ReactNode }) {
  return (
    <section className="panel dataset">
      <header className="panel__header">
        <h2>{title}</h2>
        <div className="panel__actions">
          {ds && <DataClassBadge cls={ds.class} />}
          {onExport && (
            <button className="btn btn--ghost" onClick={onExport}>
              CSV ⇩
            </button>
          )}
        </div>
      </header>
      {ds?.method && <p className="muted small dataset__method">Method: {ds.method}</p>}
      {children}
      {ds?.note && <p className="muted small">{ds.note}</p>}
    </section>
  );
}

// ---- Formatting by column name ---------------------------------------------------------------------
const header = (key: string) =>
  label(key.replace(/([a-z])([A-Z])/g, '$1_$2').replace(/_?cents$/i, '').replace(/_?percent$/i, ' %').replace(/^m(\d)Rate$/, 'month $1 %'));

export function formatCell(key: string, value: unknown, row?: Record<string, unknown>): ReactNode {
  if (value === null || value === undefined)
    return row?.suppressed === key ? <span className="muted" title="Hidden for privacy: fewer than 5 people">1–4</span> : '—';
  if (typeof value === 'number') {
    if (/cents$/i.test(key)) return money(value);
    if (/(percent|rate)$/i.test(key)) return `${value}%`;
    if (key === 'rating') return value ? value.toFixed(2) : '—';
    if (key === 'lift') return value.toFixed(2);
    if (/minutes/i.test(key)) return `${value} min`;
    return count(value);
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'object') return <code className="small">{JSON.stringify(value)}</code>;
  const s = String(value);
  if (/^[A-Z][A-Z_]+$/.test(s)) return label(s);
  return s;
}

const HIDDEN = new Set(['shop_id', 'rider_id', 'product_id', 'ad_id', 'county_id', 'category_id', 'sub_county_id', 'suppressed', 'hq_lat', 'hq_lng']);

export function AutoTable({ rows, columns, limit }: { rows: Record<string, unknown>[]; columns?: string[]; limit?: number }) {
  if (!rows.length) return <p className="state muted">No data for these filters.</p>;
  const cols = columns ?? Object.keys(rows[0]).filter((k) => !HIDDEN.has(k));
  const numeric = (k: string) => rows.some((r) => typeof r[k] === 'number');
  return (
    <div className="table-wrap">
      <table className="table table--compact">
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c} style={{ textAlign: numeric(c) ? 'right' : 'left' }}>
                {header(c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(limit ? rows.slice(0, limit) : rows).map((r, i) => (
            <tr key={i}>
              {cols.map((c) => (
                <td key={c} style={{ textAlign: numeric(c) ? 'right' : 'left' }}>
                  {formatCell(c, r[c], r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Kpis({ items }: { items: { label: string; value: string; change?: number | null; note?: string; goodWhenUp?: boolean }[] }) {
  return (
    <div className="stats">
      {items.map((k) => (
        <div className="stat" key={k.label}>
          <div className="stat__label">{k.label}</div>
          <div className="stat__value">{k.value}</div>
          {k.change !== undefined && k.change !== null && (
            <div className={`stat__note ${(k.change >= 0) === (k.goodWhenUp ?? true) ? 'delta--good' : 'delta--bad'}`}>
              {k.change >= 0 ? '▲' : '▼'} {Math.abs(k.change)}% vs previous period
            </div>
          )}
          {k.note && <div className="stat__note muted">{k.note}</div>}
        </div>
      ))}
    </div>
  );
}

// ---- Heatmap ------------------------------------------------------------------------------------------
/** Sequential blue ramp (one hue, light to dark), validated in the dataviz palette. */
const RAMP = ['#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#2a78d6', '#1c5cab', '#104281'];
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function Heatmap({ rows, valueKey, unit }: { rows: Record<string, number>[]; valueKey: string; unit: string }) {
  const grid = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const r of rows) grid[(r.day_of_week ?? 1) - 1][r.hour_of_day] += r[valueKey];
  const max = Math.max(1, ...grid.flat());
  const step = (v: number) => (v === 0 ? null : RAMP[Math.min(RAMP.length - 1, Math.floor((v / max) * RAMP.length))]);
  const peak = grid.flatMap((row, d) => row.map((v, h) => ({ v, d, h }))).sort((a, b) => b.v - a.v)[0];
  return (
    <>
      <div className="heatmap" role="img" aria-label={`${unit} by weekday and hour`}>
        <div className="heatmap__corner" />
        {Array.from({ length: 24 }, (_, h) => (
          <div key={h} className="heatmap__hour">{h % 3 === 0 ? `${String(h).padStart(2, '0')}` : ''}</div>
        ))}
        {grid.map((row, d) => (
          <div key={d} className="heatmap__row">
            <div className="heatmap__day">{DAYS[d]}</div>
            {row.map((v, h) => (
              <div
                key={h}
                className="heatmap__cell"
                style={{ background: step(v) ?? 'var(--surface-2)' }}
                title={`${DAYS[d]} ${String(h).padStart(2, '0')}:00–${String(h).padStart(2, '0')}:59: ${count(v)} ${unit}`}
              />
            ))}
          </div>
        ))}
      </div>
      <div className="heatmap__legend">
        <span className="muted small">Fewer</span>
        {RAMP.map((c) => (
          <span key={c} style={{ background: c }} />
        ))}
        <span className="muted small">More (max {count(max)})</span>
        {peak && peak.v > 0 && (
          <span className="small">
            Busiest: <strong>{DAYS[peak.d]} {String(peak.h).padStart(2, '0')}:00</strong>
          </span>
        )}
      </div>
    </>
  );
}

// ---- Kenya map --------------------------------------------------------------------------------------------
// Simplified national outline (lng, lat). Approximate: for orientation only.
const KENYA = [
  [33.9, 4.25], [34.4, 4.6], [35.3, 5.0], [35.9, 4.6], [36.9, 4.4], [38.1, 3.6], [39.1, 3.5], [39.6, 3.4], [40.0, 3.9],
  [41.0, 4.0], [41.9, 3.95], [41.0, 2.8], [41.0, -0.9], [41.55, -1.65], [40.9, -2.1], [40.2, -2.8], [39.7, -3.6],
  [39.2, -4.65], [37.7, -3.6], [37.6, -3.0], [34.0, -1.0], [33.9, -0.1], [34.1, 0.6], [34.6, 1.2], [35.0, 1.9],
  [34.9, 2.5], [34.4, 3.7],
];
const BOX = { minLng: 33.6, maxLng: 42.2, minLat: -4.9, maxLat: 5.3 };
const W = 420;
const H = Math.round(W * ((BOX.maxLat - BOX.minLat) / (BOX.maxLng - BOX.minLng)));
const px = (lng: number) => ((lng - BOX.minLng) / (BOX.maxLng - BOX.minLng)) * W;
const py = (lat: number) => ((BOX.maxLat - lat) / (BOX.maxLat - BOX.minLat)) * H;

export function KenyaMap({ points, format, unit }: { points: { name: string; lat: number; lng: number; value: number; paused?: boolean }[]; format: (v: number) => string; unit: string }) {
  const max = Math.max(1, ...points.map((p) => p.value));
  const top = new Set([...points].sort((a, b) => b.value - a.value).slice(0, 5).filter((p) => p.value > 0).map((p) => p.name));
  return (
    <svg className="kenya-map" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${unit} by county`}>
      <polygon points={KENYA.map(([lng, lat]) => `${px(lng)},${py(lat)}`).join(' ')} className="kenya-map__land" />
      {points
        .filter((p) => p.value > 0)
        .sort((a, b) => b.value - a.value)
        .map((p) => (
          <circle key={p.name} cx={px(p.lng)} cy={py(p.lat)} r={4 + 22 * Math.sqrt(p.value / max)} className="kenya-map__bubble">
            <title>{`${p.name}: ${format(p.value)} ${unit}`}</title>
          </circle>
        ))}
      {points
        .filter((p) => p.value === 0)
        .map((p) => (
          <circle key={p.name} cx={px(p.lng)} cy={py(p.lat)} r={2} className={p.paused ? 'kenya-map__dot kenya-map__dot--paused' : 'kenya-map__dot'}>
            <title>{`${p.name}: none${p.paused ? ' (service paused)' : ''}`}</title>
          </circle>
        ))}
      {points
        .filter((p) => top.has(p.name))
        .map((p) => (
          <text key={`${p.name}-l`} x={px(p.lng) + 8 + 22 * Math.sqrt(p.value / max) * 0.7} y={py(p.lat) + 4} className="kenya-map__label">
            {p.name}
          </text>
        ))}
    </svg>
  );
}
