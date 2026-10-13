/**
 * Charts for the dashboard. One series each (so no legend: the title names it),
 * one hue (--series-1, validated against both surfaces), thin marks with 4px
 * rounded data ends, a hairline recessive grid, a hover tooltip, and a table
 * view of the same numbers for screen readers and exact values.
 */

import type { ReactNode } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export interface Point {
  label: string; // x category (day, county, status)
  value: number;
}

const AXIS = { stroke: 'var(--border)', tick: { fill: 'var(--muted)', fontSize: 12 }, tickLine: false };

function TooltipBox({ active, payload, format }: { active?: boolean; payload?: { payload: Point }[]; format: (v: number) => string }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="chart-tooltip">
      <div className="muted">{p.label}</div>
      <div className="chart-tooltip__value">
        <span className="chart-swatch" aria-hidden="true" /> {format(p.value)}
      </div>
    </div>
  );
}

function TableView({ data, valueHeader, format }: { data: Point[]; valueHeader: string; format: (v: number) => string }) {
  return (
    <details className="chart-table">
      <summary>Show as table</summary>
      <table className="table table--compact">
        <thead>
          <tr>
            <th>Item</th>
            <th style={{ textAlign: 'right' }}>{valueHeader}</th>
          </tr>
        </thead>
        <tbody>
          {data.map((d) => (
            <tr key={d.label}>
              <td>{d.label}</td>
              <td style={{ textAlign: 'right' }}>{format(d.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

export function ChartFrame({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <figure className="chart">
      <figcaption>
        <h3>{title}</h3>
        {subtitle && <p className="muted small">{subtitle}</p>}
      </figcaption>
      {children}
    </figure>
  );
}

/** Columns over time (e.g. orders per day). */
export function ColumnsOverTime({ data, format, valueHeader, axisFormat }: { data: Point[]; format: (v: number) => string; valueHeader: string; axisFormat?: (v: number) => string }) {
  return (
    <>
      <div className="chart__plot" role="img" aria-label={`${valueHeader} per day`}>
        <ResponsiveContainer width="100%" height={220}>
          <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap={2}>
            <CartesianGrid vertical={false} stroke="var(--grid)" />
            <XAxis dataKey="label" {...AXIS} interval="preserveStartEnd" minTickGap={16} />
            <YAxis {...AXIS} axisLine={false} width={56} allowDecimals={false} tickFormatter={axisFormat ?? format} />
            <Tooltip cursor={{ fill: 'var(--hover)' }} content={<TooltipBox format={format} />} />
            <Bar dataKey="value" fill="var(--series-1)" radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <TableView data={data} valueHeader={valueHeader} format={format} />
    </>
  );
}

/** One series as a line with a light wash (e.g. sales per day). */
export function AreaOverTime({ data, format, valueHeader, axisFormat }: { data: Point[]; format: (v: number) => string; valueHeader: string; axisFormat?: (v: number) => string }) {
  return (
    <>
      <div className="chart__plot" role="img" aria-label={`${valueHeader} per day`}>
        <ResponsiveContainer width="100%" height={220}>
          <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--grid)" />
            <XAxis dataKey="label" {...AXIS} interval="preserveStartEnd" minTickGap={16} />
            <YAxis {...AXIS} axisLine={false} width={72} tickFormatter={axisFormat ?? format} />
            <Tooltip cursor={{ stroke: 'var(--muted)', strokeWidth: 1 }} content={<TooltipBox format={format} />} />
            <Area
              type="monotone"
              dataKey="value"
              stroke="var(--series-1)"
              strokeWidth={2}
              fill="var(--series-1)"
              fillOpacity={0.1}
              dot={false}
              activeDot={{ r: 5, fill: 'var(--series-1)', stroke: 'var(--surface)', strokeWidth: 2 }}
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <TableView data={data} valueHeader={valueHeader} format={format} />
    </>
  );
}

/** Horizontal bars ranked by value, labelled at the tip (e.g. top counties). */
export function RankedBars({ data, format, valueHeader }: { data: Point[]; format: (v: number) => string; valueHeader: string }) {
  if (!data.length) return <p className="state muted">No data for this period yet.</p>;
  const height = Math.max(120, data.length * 36 + 16);
  return (
    <>
      <div className="chart__plot" role="img" aria-label={valueHeader}>
        <ResponsiveContainer width="100%" height={height}>
          <BarChart data={data} layout="vertical" margin={{ top: 4, right: 72, bottom: 4, left: 0 }} barCategoryGap={8}>
            <XAxis type="number" hide />
            <YAxis type="category" dataKey="label" {...AXIS} axisLine={false} width={140} />
            <Tooltip cursor={{ fill: 'var(--hover)' }} content={<TooltipBox format={format} />} />
            <Bar dataKey="value" fill="var(--series-1)" radius={[0, 4, 4, 0]} maxBarSize={20} isAnimationActive={false}>
              <LabelList dataKey="value" position="right" formatter={(v: unknown) => format(Number(v))} className="chart-label" />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <TableView data={data} valueHeader={valueHeader} format={format} />
    </>
  );
}
