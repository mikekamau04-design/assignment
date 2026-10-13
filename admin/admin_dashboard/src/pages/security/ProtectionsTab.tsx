/**
 * Security Center → Protections: every threat AfriCart defends against, grouped, with
 * how it is detected, what happens automatically, its thresholds (editable by whoever
 * holds the setting's permission, with a reason, recorded), how often it fired in the
 * last 24 hours, and the playbook: what an admin should do.
 */

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { ActionDialog } from '../../components/Modal';
import { Button, ErrorBox, Field, Loading, SearchInput, Select } from '../../components/ui';
import { count, dateTime } from '../../lib/format';

interface ProtectionSetting {
  key: string;
  value: unknown;
  type: 'INTEGER' | 'NUMBER' | 'BOOLEAN' | 'STRING' | 'JSON' | null;
  min: number | null;
  max: number | null;
  description: string | null;
}
interface Protection {
  id: string;
  category: string;
  categoryName: string;
  name: string;
  threat: string;
  how: string;
  action: string;
  note?: string;
  automatic: boolean;
  settings: ProtectionSetting[];
  events: string[];
  playbook: string[];
  triggeredLast24h: number;
  lastTriggeredAt: string | null;
}
interface Catalogue {
  shield: { mode: string; level: string; label: string };
  categories: { id: string; name: string }[];
  protections: Protection[];
}

/** Who may change a setting (the API checks the same rule). */
const permissionFor = (key: string) => (key.startsWith('security.shield') ? 'security.shield' : 'settings.edit');
const SHIELD_MODES: [string, string][] = [
  ['AUTO', 'Automatic'],
  ['NORMAL', 'Normal'],
  ['ELEVATED', 'Elevated'],
  ['UNDER_ATTACK', 'Under attack'],
];

function show(s: ProtectionSetting) {
  if (s.type === 'BOOLEAN') return s.value ? 'Yes' : 'No';
  if (s.key === 'security.shield_mode') return SHIELD_MODES.find(([k]) => k === s.value)?.[1] ?? String(s.value);
  return typeof s.value === 'number' ? count(s.value) : String(s.value ?? '—');
}

export function ProtectionsTab({ onOpenEvents }: { onOpenEvents: (type: string) => void }) {
  const [category, setCategory] = useState('');
  const [q, setQ] = useState('');
  const [onlyActive, setOnlyActive] = useState('');
  const [editing, setEditing] = useState<ProtectionSetting | null>(null);
  const query = useQuery({
    queryKey: ['security', 'protections'],
    queryFn: ({ signal }) => api.get<Catalogue>('/admin/security/protections', undefined, signal),
    refetchInterval: 30_000,
  });

  const list = useMemo(() => {
    const all = query.data?.protections ?? [];
    const needle = q.trim().toLowerCase();
    return all.filter(
      (p) =>
        (!category || p.category === category) &&
        (!onlyActive || p.triggeredLast24h > 0) &&
        (!needle || `${p.name} ${p.threat} ${p.how} ${p.action}`.toLowerCase().includes(needle)),
    );
  }, [query.data, category, q, onlyActive]);

  if (query.error) return <ErrorBox error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return <Loading />;
  const d = query.data;
  const fired = d.protections.filter((p) => p.triggeredLast24h > 0).length;

  return (
    <>
      <p className="muted">
        {d.protections.length} protections. {fired} fired in the last 24 hours. Attack shield: <strong>{d.shield.label}</strong>
        {d.shield.mode === 'AUTO' ? ' (automatic)' : ' (fixed by a Super Admin)'}. Thresholds are platform settings: every change needs a reason and is
        recorded in the settings history and the audit log.
      </p>
      <div className="row" style={{ marginBottom: 12 }}>
        <SearchInput value={q} onChange={setQ} placeholder="Search threats…" />
        <Select ariaLabel="Category" value={category} onChange={setCategory} placeholder="All categories" options={d.categories.map((c) => [c.id, c.name])} />
        <Select ariaLabel="Activity" value={onlyActive} onChange={setOnlyActive} placeholder="All protections" options={[['FIRED', 'Fired in the last 24 h']]} />
      </div>

      {d.categories
        .filter((c) => list.some((p) => p.category === c.id))
        .map((c) => (
          <section key={c.id} aria-labelledby={`cat-${c.id}`}>
            <h2 id={`cat-${c.id}`}>{c.name}</h2>
            {list
              .filter((p) => p.category === c.id)
              .map((p) => (
                <ProtectionCard key={p.id} p={p} onEdit={setEditing} onOpenEvents={onOpenEvents} />
              ))}
          </section>
        ))}
      {list.length === 0 && <p className="muted">No protection matches.</p>}
      {editing && <EditSettingDialog setting={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function ProtectionCard({ p, onEdit, onOpenEvents }: { p: Protection; onEdit: (s: ProtectionSetting) => void; onOpenEvents: (type: string) => void }) {
  const { can } = useAuth();
  const tone = p.triggeredLast24h === 0 ? 'neutral' : p.triggeredLast24h >= 10 ? 'bad' : 'warn';
  return (
    <details className="protection">
      <summary>
        <strong>{p.name}</strong>
        <span className={`badge badge--${p.automatic ? 'good' : 'neutral'}`}>{p.automatic ? '✓ Automatic' : '• Outside the API'}</span>
        {p.events.length > 0 && (
          <span className={`badge badge--${tone}`}>
            {p.triggeredLast24h === 0 ? 'Quiet in the last 24 h' : p.triggeredLast24h === 1 ? 'Fired once in 24 h' : `Fired ${count(p.triggeredLast24h)} times in 24 h`}
          </span>
        )}
        <p className="protection__threat muted">{p.threat}</p>
      </summary>
      <div className="protection__section">
        <h4>How it is detected</h4>
        <p>{p.how}</p>
        <h4>What happens automatically</h4>
        <p>{p.action}</p>
        {p.note && <p className="muted">{p.note}</p>}
        {p.lastTriggeredAt && (
          <p className="muted">
            Last fired {dateTime(p.lastTriggeredAt)}.{' '}
            <Button variant="ghost" onClick={() => onOpenEvents(p.events[p.events.length - 1])}>
              View events
            </Button>
          </p>
        )}
        {p.settings.length > 0 && (
          <>
            <h4>Thresholds</h4>
            <table className="table table--compact">
              <tbody>
                {p.settings.map((s) => (
                  <tr key={s.key}>
                    <td>
                      {s.description ?? s.key}
                      <div className="muted">
                        <code>{s.key}</code>
                        {s.min !== null && s.max !== null ? ` · allowed ${count(s.min)}–${count(s.max)}` : ''}
                      </div>
                    </td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <strong>{show(s)}</strong>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {can(permissionFor(s.key)) && (
                        <Button variant="ghost" onClick={() => onEdit(s)} aria-label={`Change ${s.description ?? s.key}`}>
                          Change
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        <h4>What to do</h4>
        <ol>
          {p.playbook.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </div>
    </details>
  );
}

function EditSettingDialog({ setting, onClose }: { setting: ProtectionSetting; onClose: () => void }) {
  const qc = useQueryClient();
  const [value, setValue] = useState(setting.type === 'BOOLEAN' ? (setting.value ? 'true' : 'false') : String(setting.value ?? ''));
  const parsed = (): unknown => {
    if (setting.type === 'BOOLEAN') return value === 'true';
    if (setting.type === 'INTEGER' || setting.type === 'NUMBER') return Number(value);
    return value;
  };
  const numberProblem =
    (setting.type === 'INTEGER' || setting.type === 'NUMBER') &&
    (value.trim() === '' ||
      !Number.isFinite(Number(value)) ||
      (setting.type === 'INTEGER' && !Number.isInteger(Number(value))) ||
      (setting.min !== null && Number(value) < setting.min) ||
      (setting.max !== null && Number(value) > setting.max));
  return (
    <ActionDialog
      title={`Change: ${setting.description ?? setting.key}`}
      description={<code>{setting.key}</code>}
      confirmText="Save"
      extra={
        <Field
          label="New value"
          hint={setting.min !== null && setting.max !== null ? `Between ${count(setting.min)} and ${count(setting.max)}` : undefined}
          error={numberProblem ? 'Enter a whole number in the allowed range.' : undefined}
        >
          {(id) =>
            setting.type === 'BOOLEAN' ? (
              <select id={id} value={value} onChange={(e) => setValue(e.target.value)}>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </select>
            ) : setting.key === 'security.shield_mode' ? (
              <select id={id} value={value} onChange={(e) => setValue(e.target.value)}>
                {SHIELD_MODES.map(([k, t]) => (
                  <option key={k} value={k}>
                    {t}
                  </option>
                ))}
              </select>
            ) : (
              <input id={id} value={value} inputMode="numeric" onChange={(e) => setValue(e.target.value)} />
            )
          }
        </Field>
      }
      onConfirm={async (reason) => {
        if (numberProblem) throw new Error('Enter a whole number in the allowed range.');
        if (setting.key === 'security.shield_mode') {
          await api.put('/admin/security/shield', { mode: value, reason });
        } else {
          await api.patch(`/super-admin/settings/${setting.key}`, { value: parsed(), reason });
        }
        await qc.invalidateQueries({ queryKey: ['security'] });
      }}
      onClose={onClose}
    />
  );
}
