import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../../api/client';
import { ActionDialog, Modal } from '../../../components/Modal';
import { Button, Card, ErrorBox, Field, KeyValues, Loading, StatusBadge } from '../../../components/ui';
import { dateTime, fromLocalInput, ksh, label, pct, toLocalInput } from '../../../lib/format';
import { toCents } from './shared';
import type { PricingConfig, PricingPreview, PricingVersion } from './types';

interface PricingList {
  inForce: number;
  versions: PricingVersion[];
}

/** The rules in plain words. */
export function describeRules(c: PricingConfig): [string, string][] {
  const b = c.vendorCommission.brackets;
  const brackets = b.map((x, i) => {
    const from = i === 0 ? null : b[i - 1].upToCents;
    if (x.upToCents === null) return `${pct(x.bps)} ${from === null ? 'on every order' : `above ${ksh(from)}`}`;
    return `${pct(x.bps)} ${from === null ? 'from KSh 0' : `above ${ksh(from)}`} up to and including ${ksh(x.upToCents)}`;
  });
  const d = c.delivery;
  return [
    ['Vendor commission (per shop)', brackets.join('; ')],
    ['Category-specific rates', c.vendorCommission.categoryOverrides ? 'Used where a category has its own rate' : 'Ignored'],
    ['Rider commission', `AfriCart keeps ${pct(10_000 - c.riderShareBps)} of the delivery fee; the rider gets ${pct(c.riderShareBps)}`],
    ['Delivery fee', `${ksh(d.baseCents)} covers the first ${d.includedKm} km, then ${ksh(d.perKmCents)} per km`],
    ['Extra shops', d.extraStopEnabled ? `${ksh(d.perExtraStopCents)} for each extra shop` : 'No extra charge'],
    ['Limits', d.limitsEnabled ? `At least ${ksh(d.minCents)}, at most ${ksh(d.maxCents)}` : 'None'],
    ['Rounding', `${d.rounding === 'UP' ? 'Up' : 'To the nearest'} ${ksh(d.roundToCents)}`],
    ['Service fee', c.serviceFee.enabled ? `${pct(c.serviceFee.bps)} + ${ksh(c.serviceFee.flatCents)}` : 'Off'],
  ];
}

// Superseded versions are history, not errors: they get the neutral badge.
const tone = (s: PricingVersion['status']) => (s === 'IN_FORCE' ? 'ACTIVE' : s === 'SCHEDULED' ? 'PENDING' : s === 'CANCELLED' ? 'CANCELLED' : 'SUPERSEDED');

export function PricingTab({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['fin-pricing'], queryFn: () => api.get<PricingList>('/super-admin/finance/pricing') });
  const [editing, setEditing] = useState(false);
  const [restore, setRestore] = useState<PricingVersion | null>(null);
  const [cancel, setCancel] = useState<PricingVersion | null>(null);
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error} onRetry={() => void q.refetch()} />;
  const current = q.data.versions.find((v) => v.version === q.data.inForce)!;
  const scheduled = q.data.versions.filter((v) => v.status === 'SCHEDULED');
  const refresh = () => qc.invalidateQueries({ queryKey: ['fin-pricing'] });

  return (
    <div className="stack">
      <Card
        title={`Rules in force: version ${current.version}`}
        actions={
          canEdit && (
            <Button variant="primary" onClick={() => setEditing(true)}>
              Edit Commission
            </Button>
          )
        }
      >
        <KeyValues rows={describeRules(current.config)} />
        <p className="muted small">
          Since {dateTime(current.effectiveFrom)} · {current.reason}
          {current.reference ? ` · ${current.reference}` : ''}. Orders keep the rules they were priced with; a change never recalculates past orders.
        </p>
      </Card>
      {scheduled.map((v) => (
        <div key={v.version} className="alert alert--warn">
          Version {v.version} starts {dateTime(v.effectiveFrom)}: {v.reason}
        </div>
      ))}
      <Card title="All versions">
        <div className="table-wrap">
          <table className="table table--compact">
            <thead>
              <tr>
                <th>Version</th>
                <th>Status</th>
                <th>Effective</th>
                <th>Reason</th>
                <th>By</th>
                <th className="num">Orders priced</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {q.data.versions.map((v) => (
                <tr key={v.version}>
                  <td>
                    v{v.version}
                    {v.restoredFrom ? <span className="muted small"> (restores v{v.restoredFrom})</span> : null}
                  </td>
                  <td>
                    <StatusBadge status={tone(v.status)} text={label(v.status)} />
                  </td>
                  <td>{dateTime(v.effectiveFrom)}</td>
                  <td>
                    {v.reason}
                    {v.reference ? <span className="muted small"> · {v.reference}</span> : null}
                    {v.cancelReason ? <span className="muted small"> · cancelled: {v.cancelReason}</span> : null}
                  </td>
                  <td>{v.createdBy?.fullName ?? 'Installed'}</td>
                  <td className="num">{v.ordersPriced ?? '—'}</td>
                  <td className="row-actions">
                    {canEdit && v.status === 'SUPERSEDED' && (
                      <Button variant="ghost" onClick={() => setRestore(v)}>
                        Restore
                      </Button>
                    )}
                    {canEdit && v.status === 'SCHEDULED' && (
                      <Button variant="ghost" onClick={() => setCancel(v)}>
                        Cancel
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {editing && <EditRulesDialog base={current.config} onClose={() => setEditing(false)} onSaved={refresh} />}
      {restore && (
        <ActionDialog
          title={`Restore version ${restore.version}?`}
          description="Its rules become a new version, in force now. Past orders are not changed."
          confirmText="Restore"
          onConfirm={(reason) => api.post(`/super-admin/finance/pricing/${restore.version}/restore`, { reason }).then(refresh)}
          onClose={() => setRestore(null)}
        />
      )}
      {cancel && (
        <ActionDialog
          title={`Cancel version ${cancel.version}?`}
          description="It has not started, so nothing was priced with it. The cancellation is recorded."
          confirmText="Cancel version"
          danger
          onConfirm={(reason) => api.post(`/super-admin/finance/pricing/${cancel.version}/cancel`, { reason }).then(refresh)}
          onClose={() => setCancel(null)}
        />
      )}
    </div>
  );
}

const kshText = (cents: number) => String(cents / 100);
const pctText = (bps: number) => String(bps / 100);
const toBps = (text: string) => {
  const n = Number(text);
  return text.trim() === '' || Number.isNaN(n) ? NaN : Math.round(n * 100);
};

/** Edit the rules, preview the effect on recent orders, then schedule them. */
function EditRulesDialog({ base, onClose, onSaved }: { base: PricingConfig; onClose: () => void; onSaved: () => void }) {
  const [brackets, setBrackets] = useState(
    base.vendorCommission.brackets.map((b) => ({ upTo: b.upToCents === null ? '' : kshText(b.upToCents), rate: pctText(b.bps) })),
  );
  const [overrides, setOverrides] = useState(base.vendorCommission.categoryOverrides);
  const [africartShare, setAfricartShare] = useState(pctText(10_000 - base.riderShareBps));
  const d0 = base.delivery;
  const [d, setD] = useState({
    base: kshText(d0.baseCents),
    includedKm: String(d0.includedKm),
    perKm: kshText(d0.perKmCents),
    extraStopEnabled: d0.extraStopEnabled,
    perStop: kshText(d0.perExtraStopCents),
    limitsEnabled: d0.limitsEnabled,
    min: kshText(d0.minCents),
    max: kshText(d0.maxCents),
    roundTo: String(d0.roundToCents),
    rounding: d0.rounding,
  });
  const [svc, setSvc] = useState({ enabled: base.serviceFee.enabled, rate: pctText(base.serviceFee.bps), flat: kshText(base.serviceFee.flatCents) });
  const [effective, setEffective] = useState(toLocalInput(new Date().toISOString()));
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState('');
  const [preview, setPreview] = useState<PricingPreview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const config = (): PricingConfig => ({
    vendorCommission: {
      brackets: brackets.map((b, i) => ({ upToCents: i === brackets.length - 1 ? null : (toCents(b.upTo) ?? -1), bps: toBps(b.rate) })),
      categoryOverrides: overrides,
    },
    riderShareBps: 10_000 - toBps(africartShare),
    delivery: {
      baseCents: toCents(d.base) ?? -1,
      includedKm: Number(d.includedKm),
      perKmCents: toCents(d.perKm) ?? -1,
      extraStopEnabled: d.extraStopEnabled,
      perExtraStopCents: toCents(d.perStop) ?? -1,
      limitsEnabled: d.limitsEnabled,
      minCents: toCents(d.min) ?? -1,
      maxCents: toCents(d.max) ?? -1,
      roundToCents: Number(d.roundTo),
      rounding: d.rounding,
    },
    serviceFee: { enabled: svc.enabled, bps: toBps(svc.rate), flatCents: toCents(svc.flat) ?? -1 },
  });
  const changed = () => {
    setPreview(null);
    setConfirmed(false);
  };

  async function runPreview() {
    setBusy(true);
    setError(null);
    try {
      setPreview((await api.post<PricingPreview>('/super-admin/finance/pricing/preview', { config: config(), days: 30 })).data);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api.post('/super-admin/finance/pricing', { config: config(), effectiveFrom: fromLocalInput(effective), reason, reference: reference || undefined });
      onSaved();
      onClose();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const num = (value: string, set: (v: string) => void, labelText: string, suffix?: string) => (
    <Field label={labelText}>
      {(id) => (
        <span className="inline-field">
          <input
            id={id}
            inputMode="decimal"
            size={8}
            value={value}
            onChange={(e) => {
              set(e.target.value);
              changed();
            }}
          />
          {suffix}
        </span>
      )}
    </Field>
  );

  return (
    <Modal
      title="Edit commission and fees"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {!preview ? (
            <Button variant="primary" busy={busy} onClick={() => void runPreview()}>
              Preview impact
            </Button>
          ) : (
            <Button variant="primary" busy={busy} disabled={!confirmed || reason.trim().length < 5} onClick={() => void save()}>
              Schedule change
            </Button>
          )}
        </>
      }
    >
      <div className="stack">
        <h3>Vendor commission (per shop part)</h3>
        {brackets.map((b, i) => (
          <div className="row" key={i}>
            {i < brackets.length - 1 ? (
              num(b.upTo, (v) => setBrackets(brackets.map((x, j) => (j === i ? { ...x, upTo: v } : x))), `Orders up to and including (KSh)`)
            ) : (
              <p className="muted">{brackets.length > 1 ? 'Every order above the last limit' : 'Every order'}</p>
            )}
            {num(b.rate, (v) => setBrackets(brackets.map((x, j) => (j === i ? { ...x, rate: v } : x))), 'Commission', '%')}
            {brackets.length > 1 && (
              <Button
                variant="ghost"
                onClick={() => {
                  setBrackets(brackets.filter((_, j) => j !== i));
                  changed();
                }}
              >
                Remove
              </Button>
            )}
          </div>
        ))}
        {brackets.length < 6 && (
          <Button
            variant="ghost"
            onClick={() => {
              setBrackets([{ upTo: '', rate: brackets[0].rate }, ...brackets]);
              changed();
            }}
          >
            Add a bracket
          </Button>
        )}
        <label className="checkbox">
          <input
            type="checkbox"
            checked={overrides}
            onChange={(e) => {
              setOverrides(e.target.checked);
              changed();
            }}
          />{' '}
          Use a category’s own rate where one is set
        </label>
        <h3>Rider commission</h3>
        {num(africartShare, setAfricartShare, 'AfriCart keeps of the delivery fee', '%')}
        <h3>Delivery fee</h3>
        <div className="row">
          {num(d.base, (v) => setD({ ...d, base: v }), 'Base (KSh)')}
          {num(d.includedKm, (v) => setD({ ...d, includedKm: v }), 'Base covers (km)')}
          {num(d.perKm, (v) => setD({ ...d, perKm: v }), 'Then per km (KSh)')}
        </div>
        <div className="row">
          <label className="checkbox">
            <input
              type="checkbox"
              checked={d.extraStopEnabled}
              onChange={(e) => {
                setD({ ...d, extraStopEnabled: e.target.checked });
                changed();
              }}
            />{' '}
            Charge for extra shops
          </label>
          {d.extraStopEnabled && num(d.perStop, (v) => setD({ ...d, perStop: v }), 'Per extra shop (KSh)')}
        </div>
        <div className="row">
          <label className="checkbox">
            <input
              type="checkbox"
              checked={d.limitsEnabled}
              onChange={(e) => {
                setD({ ...d, limitsEnabled: e.target.checked });
                changed();
              }}
            />{' '}
            Minimum and maximum
          </label>
          {d.limitsEnabled && num(d.min, (v) => setD({ ...d, min: v }), 'Minimum (KSh)')}
          {d.limitsEnabled && num(d.max, (v) => setD({ ...d, max: v }), 'Maximum (KSh)')}
        </div>
        <div className="row">
          <Field label="Round">
            {(id) => (
              <select
                id={id}
                value={d.rounding}
                onChange={(e) => {
                  setD({ ...d, rounding: e.target.value as 'NEAREST' | 'UP' });
                  changed();
                }}
              >
                <option value="NEAREST">To the nearest</option>
                <option value="UP">Up to</option>
              </select>
            )}
          </Field>
          <Field label="Step">
            {(id) => (
              <select
                id={id}
                value={d.roundTo}
                onChange={(e) => {
                  setD({ ...d, roundTo: e.target.value });
                  changed();
                }}
              >
                <option value="100">KSh 1</option>
                <option value="500">KSh 5</option>
                <option value="1000">KSh 10</option>
                <option value="5000">KSh 50</option>
              </select>
            )}
          </Field>
        </div>
        <h3>Service fee</h3>
        <div className="row">
          <label className="checkbox">
            <input
              type="checkbox"
              checked={svc.enabled}
              onChange={(e) => {
                setSvc({ ...svc, enabled: e.target.checked });
                changed();
              }}
            />{' '}
            Charge a service fee
          </label>
          {svc.enabled && num(svc.rate, (v) => setSvc({ ...svc, rate: v }), 'Of items', '%')}
          {svc.enabled && num(svc.flat, (v) => setSvc({ ...svc, flat: v }), 'Plus (KSh)')}
        </div>
        <h3>When and why</h3>
        <div className="row">
          <Field label="Takes effect" hint="Now or later. It never changes orders already placed.">
            {(id) => <input id={id} type="datetime-local" value={effective} onChange={(e) => setEffective(e.target.value)} />}
          </Field>
          <Field label="Internal reference (optional)">
            {(id) => <input id={id} maxLength={100} value={reference} onChange={(e) => setReference(e.target.value)} />}
          </Field>
        </div>
        <Field label="Reason (saved in the audit log)">
          {(id) => <textarea id={id} rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
        {preview && <ImpactPreview preview={preview} />}
        {preview && (
          <label className="checkbox">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> I reviewed the impact. Orders from the effective date
            will be priced with these rules.
          </label>
        )}
        {error ? <ErrorBox error={error} /> : null}
      </div>
    </Modal>
  );
}

function ImpactPreview({ preview: p }: { preview: PricingPreview }) {
  const rows: [string, string][] = [
    ['Vendor commission', 'vendorCommission'],
    ['Delivery fees', 'deliveryFees'],
    ['Rider earnings', 'riderEarnings'],
    ['Service fees', 'serviceFees'],
    ['AfriCart revenue', 'africartRevenue'],
  ];
  return (
    <Card title={`If these rules had applied to the last ${p.days} days (${p.totals.orders} paid orders)`}>
      <div className="table-wrap">
        <table className="table table--compact">
          <thead>
            <tr>
              <th />
              <th className="num">Actual</th>
              <th className="num">With new rules</th>
              <th className="num">Difference</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([name, k]) => (
              <tr key={k}>
                <td>{name}</td>
                <td className="num">{ksh(p.totals.actual[k])}</td>
                <td className="num">{ksh(p.totals.proposed[k])}</td>
                <td className="num">{(p.difference[k] > 0 ? '+' : '') + ksh(p.difference[k])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">
        Customers would pay more on {p.totals.customersPayMore} orders and less on {p.totals.customersPayLess}.
      </p>
      <div className="grid-2">
        <table className="table table--compact">
          <thead>
            <tr>
              <th>Shop subtotal</th>
              <th className="num">Commission now</th>
              <th className="num">New</th>
            </tr>
          </thead>
          <tbody>
            {p.examples.commission.map((e) => (
              <tr key={e.subtotalCents}>
                <td>{ksh(e.subtotalCents)}</td>
                <td className="num">{ksh(e.current)}</td>
                <td className="num">
                  {ksh(e.proposed)} · {pct(e.proposedBps)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <table className="table table--compact">
          <thead>
            <tr>
              <th>Route</th>
              <th className="num">Fee now</th>
              <th className="num">New fee</th>
              <th className="num">Rider gets</th>
            </tr>
          </thead>
          <tbody>
            {p.examples.delivery.map((e) => (
              <tr key={e.km}>
                <td>{e.km} km</td>
                <td className="num">{ksh(e.current)}</td>
                <td className="num">{ksh(e.proposed)}</td>
                <td className="num">{ksh(e.proposedRider)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
