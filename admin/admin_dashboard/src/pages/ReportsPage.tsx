import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, download } from '../api/client';
import { DataTable } from '../components/DataTable';
import { Button, ErrorBox, PageHeader, Select, Tabs } from '../components/ui';
import { count, dateTime, money } from '../lib/format';
import { useCounties } from '../lib/useCounties';

type ReportType = 'orders' | 'shop-sales' | 'rider-deliveries';
interface Report {
  title: string;
  from: string;
  to: string;
  columns: { key: string; label: string; money: boolean }[];
  rows: Record<string, unknown>[];
}

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const PAGE = 50;

function cell(key: string, isMoney: boolean, v: unknown) {
  if (v === null || v === undefined) return '—';
  if (isMoney) return money(Number(v));
  if (key.endsWith('_at')) return dateTime(String(v));
  if (key === 'rating') return Number(v) ? Number(v).toFixed(2) : '—';
  if (typeof v === 'number') return count(v);
  return String(v);
}

export function ReportsPage() {
  const counties = useCounties();
  const [type, setType] = useState<ReportType>('shop-sales');
  const [from, setFrom] = useState(daysAgo(30));
  const [to, setTo] = useState(new Date().toISOString().slice(0, 10));
  const [countyId, setCountyId] = useState('');
  const [page, setPage] = useState(1);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<unknown>(null);
  // "to" is inclusive for people: send the start of the next day.
  const range = { from: new Date(`${from}T00:00:00+03:00`).toISOString(), to: new Date(new Date(`${to}T00:00:00+03:00`).getTime() + 86_400_000).toISOString(), countyId: countyId || undefined };
  const q = useQuery({ queryKey: ['report', type, range], queryFn: () => api.get<Report>(`/admin/reports/${type}`, range) });
  const rows = q.data?.rows ?? [];

  return (
    <>
      <PageHeader title="Reports" subtitle="Operational reports. Downloads open in Excel or Google Sheets; every download is recorded in the audit log." />
      <Tabs<ReportType>
        tabs={[
          ['shop-sales', 'Shop sales'],
          ['rider-deliveries', 'Rider deliveries'],
          ['orders', 'Orders'],
        ]}
        value={type}
        onChange={(t) => (setType(t), setPage(1))}
      />
      <div className="filters">
        <label className="inline-field">From <input type="date" value={from} onChange={(e) => (setFrom(e.target.value), setPage(1))} /></label>
        <label className="inline-field">To <input type="date" value={to} onChange={(e) => (setTo(e.target.value), setPage(1))} /></label>
        <Select value={countyId} onChange={(v) => (setCountyId(v), setPage(1))} placeholder="All counties" options={counties} ariaLabel="County" />
        <Button
          variant="primary"
          busy={exporting}
          onClick={() => (setExporting(true), setExportError(null), download(`/admin/reports/${type}`, { ...range, format: 'csv' }).catch(setExportError).finally(() => setExporting(false)))}
        >
          Download CSV
        </Button>
      </div>
      {exportError ? <ErrorBox error={exportError} /> : null}
      {q.data && <p className="muted small">{count(rows.length)} rows. Orders reports contain no customer names or contact details.</p>}
      <DataTable
        rows={rows.slice((page - 1) * PAGE, page * PAGE)}
        loading={q.isFetching}
        error={q.error}
        onRetry={() => q.refetch()}
        rowKey={(r) => String(r.order_number ?? r.shop ?? r.rider ?? JSON.stringify(r))}
        meta={{ page, limit: PAGE, total: rows.length }}
        onPage={setPage}
        empty="No data for this period."
        columns={(q.data?.columns ?? []).map((c) => ({
          key: c.key,
          header: c.label.replace(' (KES)', ''),
          align: c.money || ['orders', 'fulfilled', 'delivered', 'failed', 'shops', 'avg_minutes', 'rating', 'rating_count', 'declined_or_cancelled'].includes(c.key) ? ('right' as const) : ('left' as const),
          render: (r: Record<string, unknown>) => cell(c.key, c.money, r[c.key]),
        }))}
      />
    </>
  );
}
