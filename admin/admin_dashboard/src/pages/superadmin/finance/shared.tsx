import { useState } from 'react';
import { download } from '../../../api/client';
import { Button, ErrorBox, StatusBadge } from '../../../components/ui';
import { ksh, pct } from '../../../lib/format';
import { STATUS_LABEL, type Adjustment, type Balance } from './types';

/** Before -> after for every account a correction touches. */
export function BalancesTable({ balances }: { balances: Balance[] }) {
  if (!balances.length) return null;
  return (
    <div className="table-wrap">
      <table className="table table--compact">
        <thead>
          <tr>
            <th>Account</th>
            <th className="num">Now</th>
            <th className="num">Change</th>
            <th className="num">After</th>
          </tr>
        </thead>
        <tbody>
          {balances.map((b) => (
            <tr key={b.account}>
              <td>{b.account}</td>
              <td className="num">{ksh(b.beforeCents)}</td>
              <td className="num">{(b.afterCents - b.beforeCents > 0 ? '+' : '') + ksh(b.afterCents - b.beforeCents)}</td>
              <td className={`num${b.afterCents < 0 ? ' text-bad' : ''}`}>{ksh(b.afterCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AdjustmentStatus({ status }: { status: Adjustment['status'] }) {
  const tone = status === 'COMPLETED' ? 'COMPLETED' : status === 'PENDING_APPROVAL' ? 'PENDING' : status === 'FAILED' ? 'FAILED' : 'CANCELLED';
  return <StatusBadge status={tone} text={STATUS_LABEL[status]} />;
}

/** CSV and PDF download buttons for a finance report (each export is audited). */
export function ExportButtons({ path, query }: { path: string; query: Record<string, string | number | undefined> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const get = async (format: 'csv' | 'pdf') => {
    setBusy(format);
    setError(null);
    try {
      await download(path, { ...query, format });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <Button onClick={() => void get('csv')} busy={busy === 'csv'}>
        Export CSV
      </Button>
      <Button onClick={() => void get('pdf')} busy={busy === 'pdf'}>
        Export PDF
      </Button>
      {error ? <ErrorBox error={error} /> : null}
    </>
  );
}

/** "KSh 1,234.50" typed by a person -> cents (null when not a valid amount). */
export function toCents(text: string): number | null {
  const clean = text.replace(/[^0-9.]/g, '');
  if (!clean || !/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  return Math.round(Number(clean) * 100);
}

export const newKey = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** {commissionCents: 8000, commissionBps: 800} -> "Commission: KSh 80 · Commission rate: 8%". */
export function describe(values: Record<string, unknown> | undefined): string {
  if (!values) return '—';
  const words = (k: string) =>
    k
      .replace(/(Cents|Bps)$/, '')
      .replace(/([A-Z])/g, ' $1')
      .toLowerCase()
      .replace(/^./, (c) => c.toUpperCase());
  return (
    Object.entries(values)
      .map(([k, v]) => {
        if (typeof v === 'number' && k.endsWith('Cents')) return `${words(k)}: ${ksh(v)}`;
        if (typeof v === 'number' && k.endsWith('Bps')) return `${words(k)} rate: ${pct(v)}`;
        if (typeof v === 'boolean') return `${words(k)}: ${v ? 'yes' : 'no'}`;
        return `${words(k)}: ${v ?? '—'}`;
      })
      .join(' · ') || '—'
  );
}
