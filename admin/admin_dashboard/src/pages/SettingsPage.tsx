import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { DataTable } from '../components/DataTable';
import { ActionDialog, Modal } from '../components/Modal';
import { Button, Card, ErrorBox, Field, Loading, PageHeader, Tabs } from '../components/ui';
import { dateTime, money, percentFromBps } from '../lib/format';

interface Setting {
  key: string;
  value: unknown;
  type: 'INTEGER' | 'NUMBER' | 'BOOLEAN' | 'STRING' | 'JSON';
  min: number | null;
  max: number | null;
  category: string;
  description: string;
  isPublic: boolean;
  version: number;
  updatedAt: string;
  updatedBy: string | null;
}

interface HistoryEntry {
  version: number;
  oldValue: unknown;
  newValue: unknown;
  reason: string | null;
  changedAt: string;
  changedBy: string | null;
}

const MONEY_RULES = /^(commission\.|fees\.|delivery\.fee\.)/;
/** Mirrors the API: which permission changes which setting. */
const permissionFor = (key: string) => (MONEY_RULES.test(key) ? 'commissions.edit' : key.startsWith('themes.') ? 'themes.manage' : 'settings.edit');

type Group = 'all' | 'money' | 'finance' | 'platform';
const GROUPS: Record<Group, (s: Setting) => boolean> = {
  all: () => true,
  money: (s) => MONEY_RULES.test(s.key),
  finance: (s) => ['Finance', 'Payments'].includes(s.category),
  platform: (s) => !MONEY_RULES.test(s.key) && !['Finance', 'Payments'].includes(s.category),
};

/** Unit shown to people: KES for *_cents, % for *_bps. */
const unitOf = (key: string) => (key.endsWith('_cents') ? 'KES' : key.endsWith('_bps') ? '%' : key.endsWith('_km') ? 'km' : key.endsWith('_minutes') ? 'minutes' : key.endsWith('_seconds') ? 'seconds' : key.endsWith('_days') ? 'days' : '');
const toDisplay = (key: string, v: number) => (key.endsWith('_cents') ? v / 100 : key.endsWith('_bps') ? v / 100 : v);
const fromDisplay = (key: string, v: number) => (key.endsWith('_cents') || key.endsWith('_bps') ? Math.round(v * 100) : v);

function show(key: string, value: unknown) {
  if (typeof value === 'number') {
    if (key.endsWith('_cents')) return money(value);
    if (key.endsWith('_bps')) return percentFromBps(value);
    const unit = unitOf(key);
    return unit ? `${value} ${unit}` : String(value);
  }
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  return <code className="small">{JSON.stringify(value)}</code>;
}

export function SettingsPage() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const group = (params.get('group') as Group) || 'all';
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api.get<Setting[]>('/admin/settings') });
  const [history, setHistory] = useState<Setting | null>(null);
  const [editing, setEditing] = useState<Setting | null>(null);
  const [draft, setDraft] = useState('');
  const h = useQuery({ queryKey: ['setting-history', history?.key], queryFn: () => api.get<HistoryEntry[]>(`/admin/settings/${history!.key}/history`), enabled: Boolean(history) });

  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const visible = q.data.filter(GROUPS[group]);
  const categories = [...new Set(visible.map((s) => s.category))];
  const editable = (s: Setting) => can(permissionFor(s.key));

  const startEdit = (s: Setting) => {
    setDraft(
      s.type === 'JSON' ? JSON.stringify(s.value, null, 2) : typeof s.value === 'number' ? String(toDisplay(s.key, s.value)) : String(s.value),
    );
    setEditing(s);
  };
  const parsed = (s: Setting): unknown => {
    if (s.type === 'BOOLEAN') return draft === 'true';
    if (s.type === 'INTEGER' || s.type === 'NUMBER') return draft.trim() === '' ? NaN : fromDisplay(s.key, Number(draft));
    if (s.type === 'JSON') {
      try {
        return JSON.parse(draft);
      } catch {
        return undefined;
      }
    }
    return draft;
  };

  return (
    <>
      <PageHeader
        title="Settings"
        subtitle="The business rules the platform runs on. Every change needs a reason, keeps its full history, and applies to new orders only: past orders keep the values they were placed with."
      />
      <Tabs<Group>
        tabs={[
          ['all', 'All'],
          ['money', 'Commissions & fees'],
          ['finance', 'Financial'],
          ['platform', 'Platform'],
        ]}
        value={group}
        onChange={(g) => setParams(g === 'all' ? {} : { group: g })}
      />
      {categories.map((c) => (
        <Card key={c} title={c}>
          <DataTable
            rows={visible.filter((s) => s.category === c)}
            rowKey={(s) => s.key}
            columns={[
              { key: 'desc', header: 'Rule', render: (s) => <>{s.description}<br /><code className="muted small">{s.key}</code></> },
              { key: 'value', header: 'Value', render: (s) => <strong>{show(s.key, s.value)}</strong> },
              { key: 'version', header: 'Version', align: 'right', render: (s) => <button className="link" onClick={() => setHistory(s)}>v{s.version}</button> },
              { key: 'changed', header: 'Last changed', render: (s) => (s.version > 1 ? `${dateTime(s.updatedAt)}${s.updatedBy ? ` by ${s.updatedBy}` : ''}` : 'Default') },
              { key: 'edit', header: '', align: 'right', render: (s) => (editable(s) ? <Button variant="ghost" onClick={() => startEdit(s)}>Change</Button> : null) },
            ]}
          />
        </Card>
      ))}

      {editing && (
        <ActionDialog
          title="Change setting"
          confirmText="Save change"
          reasonLabel="Reason (kept in the setting's history and the audit log)"
          description={editing.description}
          extra={
            <Field
              label={`New value${unitOf(editing.key) ? ` (${unitOf(editing.key)})` : ''}`}
              hint={
                editing.min !== null || editing.max !== null
                  ? `Allowed: ${editing.min !== null ? show(editing.key, editing.min) : '…'} to ${editing.max !== null ? show(editing.key, editing.max) : '…'}. Now: ${typeof editing.value === 'number' ? show(editing.key, editing.value) : ''}`
                  : MONEY_RULES.test(editing.key)
                    ? 'Affects new orders only.'
                    : undefined
              }
            >
              {(id) =>
                editing.type === 'BOOLEAN' ? (
                  <select id={id} value={draft} onChange={(e) => setDraft(e.target.value)}>
                    <option value="true">On</option>
                    <option value="false">Off</option>
                  </select>
                ) : editing.type === 'JSON' ? (
                  <textarea id={id} rows={6} className="mono" value={draft} onChange={(e) => setDraft(e.target.value)} />
                ) : (
                  <input id={id} type={editing.type === 'STRING' ? 'text' : 'number'} step="any" value={draft} onChange={(e) => setDraft(e.target.value)} />
                )
              }
            </Field>
          }
          onConfirm={async (reason) => {
            const value = parsed(editing);
            if (value === undefined) throw new Error('That is not valid JSON.');
            await api.patch(`/super-admin/settings/${editing.key}`, { value, reason });
            await qc.invalidateQueries({ queryKey: ['settings'] });
            await qc.invalidateQueries({ queryKey: ['setting-history', editing.key] });
          }}
          onClose={() => setEditing(null)}
        />
      )}

      {history && (
        <Modal title={`History: ${history.key}`} onClose={() => setHistory(null)}>
          {h.isLoading && <Loading />}
          {h.error ? <ErrorBox error={h.error} /> : null}
          <DataTable
            rows={h.data}
            rowKey={(e) => String(e.version)}
            empty="Never changed: still the default value."
            columns={[
              { key: 'v', header: 'Version', render: (e) => e.version },
              { key: 'from', header: 'From', render: (e) => (e.oldValue === null ? '—' : show(history.key, e.oldValue)) },
              { key: 'to', header: 'To', render: (e) => show(history.key, e.newValue) },
              { key: 'by', header: 'By', render: (e) => e.changedBy ?? 'System' },
              { key: 'why', header: 'Reason', render: (e) => e.reason ?? '—' },
              { key: 'when', header: 'When', render: (e) => dateTime(e.changedAt) },
            ]}
          />
        </Modal>
      )}
    </>
  );
}
