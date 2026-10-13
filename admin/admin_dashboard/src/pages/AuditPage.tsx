import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, download } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { DataTable } from '../components/DataTable';
import { Modal } from '../components/Modal';
import { Button, ErrorBox, KeyValues, PageHeader, SearchInput, Select } from '../components/ui';
import { count, dateTime, label } from '../lib/format';
import { useListParams } from '../lib/useListParams';

interface AuditEntry {
  id: number;
  createdAt: string;
  actor: { id: string | null; name: string; role: string };
  action: string;
  target: { type: string; id: string | null; label: string | null };
  previousValue: unknown;
  newValue: unknown;
  reason: string | null;
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
}

interface Verification {
  intact: boolean;
  rowsChecked: number;
  problems: { id: number; problem: string }[];
  checkedAt: string;
}

const FILTERS = ['q', 'action', 'targetType', 'targetId', 'actorId', 'from', 'to'] as const;
const pretty = (v: unknown) => (v === null || v === undefined ? '—' : <pre className="json">{JSON.stringify(v, null, 2)}</pre>);

export function AuditPage() {
  const { can } = useAuth();
  const { values, set, query } = useListParams(FILTERS);
  const [open, setOpen] = useState<AuditEntry | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<unknown>(null);
  const facets = useQuery({ queryKey: ['audit-facets'], queryFn: () => api.get<{ actions: string[]; targetTypes: string[] }>('/admin/audit-logs/facets'), staleTime: 300_000 });
  const q = useQuery({ queryKey: ['audit', query], queryFn: ({ signal }) => api.list<AuditEntry>('/admin/audit-logs', query, signal), placeholderData: keepPreviousData });
  const verify = useQuery({ queryKey: ['audit-verify'], queryFn: () => api.get<Verification>('/admin/audit-logs/verify'), enabled: false });
  const filters = Object.fromEntries(Object.entries(query).filter(([k]) => k !== 'page'));

  return (
    <>
      <PageHeader
        title="Audit log"
        subtitle="Every important admin action: who, what, to what, when and from where. Entries can never be edited or deleted."
        actions={
          <>
            <Button busy={verify.isFetching} onClick={() => verify.refetch()}>Verify integrity</Button>
            {can('reports.export') && (
              <Button busy={exporting} onClick={() => (setExporting(true), setExportError(null), download('/admin/audit-logs/export', filters).catch(setExportError).finally(() => setExporting(false)))}>
                Export CSV
              </Button>
            )}
          </>
        }
      />
      {verify.data && (
        <div className={`alert ${verify.data.intact ? 'alert--good' : 'alert--bad'}`} role="status">
          {verify.data.intact
            ? `✓ Intact: all ${count(verify.data.rowsChecked)} entries match their fingerprints and are linked in order (checked ${dateTime(verify.data.checkedAt)}).`
            : `✕ Tampering detected in ${verify.data.problems.length} entr${verify.data.problems.length === 1 ? 'y' : 'ies'}: ${verify.data.problems.map((p) => `#${p.id} (${p.problem})`).join(', ')}. Report this to the Super Admin immediately.`}
        </div>
      )}
      {verify.error ? <ErrorBox error={verify.error} /> : null}
      {exportError ? <ErrorBox error={exportError} /> : null}
      <div className="filters">
        <SearchInput value={values.q} onChange={(v) => set('q', v)} placeholder="Admin, target or reason" />
        <Select value={values.action} onChange={(v) => set('action', v)} placeholder="Any action" options={facets.data?.actions ?? []} ariaLabel="Action" />
        <Select value={values.targetType} onChange={(v) => set('targetType', v)} placeholder="Any target" options={facets.data?.targetTypes ?? []} ariaLabel="Target type" />
        <label className="inline-field">From <input type="date" value={values.from} onChange={(e) => set('from', e.target.value)} /></label>
        <label className="inline-field">To <input type="date" value={values.to} onChange={(e) => set('to', e.target.value)} /></label>
        {(values.actorId || values.targetId) && <Button variant="ghost" onClick={() => (set('actorId', ''), set('targetId', ''))}>Clear person / item ✕</Button>}
      </div>
      <DataTable
        rows={q.data?.data}
        meta={q.data?.meta}
        loading={q.isFetching}
        error={q.error}
        onRetry={() => q.refetch()}
        onPage={(p) => set('page', p)}
        rowKey={(a) => String(a.id)}
        onRowClick={setOpen}
        columns={[
          { key: 'when', header: 'When', render: (a) => dateTime(a.createdAt) },
          { key: 'who', header: 'Who', render: (a) => <>{a.actor.name}<br /><span className="muted small">{label(a.actor.role)}</span></> },
          { key: 'action', header: 'Action', render: (a) => label(a.action) },
          { key: 'target', header: 'Target', render: (a) => <>{a.target.label ?? a.target.id ?? '—'}<br /><span className="muted small">{label(a.target.type)}</span></> },
          { key: 'reason', header: 'Reason', render: (a) => a.reason ?? '—' },
          { key: 'ip', header: 'IP', render: (a) => <span className="mono small">{a.ip ?? '—'}</span> },
        ]}
      />
      {open && (
        <Modal title={`${label(open.action)} · #${open.id}`} onClose={() => setOpen(null)}>
          <KeyValues
            rows={[
              ['When', dateTime(open.createdAt)],
              ['Who', `${open.actor.name} (${label(open.actor.role)})`],
              ['Target', `${label(open.target.type)}: ${open.target.label ?? ''} ${open.target.id ? `[${open.target.id}]` : ''}`],
              ['Reason', open.reason],
              ['Previous value', pretty(open.previousValue)],
              ['New value', pretty(open.newValue)],
              ['IP address', open.ip],
              ['Device', open.userAgent],
              ['Request ID', open.requestId],
            ]}
          />
          <div className="modal__footer modal__footer--inline">
            {open.actor.id && <Button variant="ghost" onClick={() => (set('actorId', open.actor.id ?? ''), setOpen(null))}>Everything by {open.actor.name}</Button>}
            {open.target.id && <Button variant="ghost" onClick={() => (set('targetId', open.target.id ?? ''), setOpen(null))}>Everything about this {label(open.target.type).toLowerCase()}</Button>}
          </div>
        </Modal>
      )}
    </>
  );
}
