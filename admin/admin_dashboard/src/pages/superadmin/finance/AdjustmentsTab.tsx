import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../../api/client';
import { useAuth } from '../../../auth/AuthContext';
import { DataTable } from '../../../components/DataTable';
import { Modal } from '../../../components/Modal';
import { Button, Card, ErrorBox, Field, KeyValues, Loading, SearchInput, Tabs } from '../../../components/ui';
import { dateTime, ksh, label } from '../../../lib/format';
import { useListParams } from '../../../lib/useListParams';
import { AdjustmentStatus, BalancesTable, describe, newKey, toCents } from './shared';
import { EvidenceLink } from './TransactionsTab';
import { CATEGORIES, KIND_LABEL, type Adjustment, type AdjustmentPreview } from './types';

type Status = 'PENDING_APPROVAL' | 'COMPLETED' | 'REJECTED' | 'FAILED' | '';

export function AdjustmentsTab() {
  const { values, set, query } = useListParams(['status', 'kind', 'q'] as const);
  const status = (values.status || 'PENDING_APPROVAL') as Status;
  const [openId, setOpenId] = useState<string | null>(null);
  const [walletOpen, setWalletOpen] = useState(false);
  const apiQuery = { ...query, status: status || undefined, limit: 25 };
  const list = useQuery({
    queryKey: ['fin-adjustments', apiQuery],
    queryFn: () => api.list<Adjustment>('/super-admin/finance/adjustments', apiQuery),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <div className="filters">
        <Tabs<Status>
          tabs={[
            ['PENDING_APPROVAL', 'Waiting for approval'],
            ['COMPLETED', 'Completed'],
            ['REJECTED', 'Rejected'],
            ['FAILED', 'Failed'],
            ['', 'All'],
          ]}
          value={status}
          onChange={(s) => set('status', s === '' ? 'ALL' : s)}
        />
        <select aria-label="Type" value={values.kind} onChange={(e) => set('kind', e.target.value)}>
          <option value="">Every type</option>
          {Object.entries(KIND_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <SearchInput value={values.q} onChange={(v) => set('q', v)} placeholder="ADJ number, order or reason" />
        <span className="topbar__spacer" />
        <Button variant="primary" onClick={() => setWalletOpen(true)}>
          Adjust a wallet
        </Button>
      </div>
      <DataTable<Adjustment>
        rows={list.data?.data}
        meta={list.data?.meta}
        loading={list.isLoading}
        error={list.error}
        onRetry={() => void list.refetch()}
        onPage={(p) => set('page', p)}
        rowKey={(a) => a.id}
        onRowClick={(a) => setOpenId(a.id)}
        empty={status === 'PENDING_APPROVAL' ? 'Nothing is waiting for approval.' : 'No corrections here.'}
        columns={[
          { key: 'ref', header: 'Reference', render: (a) => <span className="mono">{a.reference}</span> },
          { key: 'kind', header: 'Type', render: (a) => KIND_LABEL[a.kind] },
          { key: 'order', header: 'Order', render: (a) => a.orderNumber ?? '—' },
          { key: 'amount', header: 'Amount', align: 'right', render: (a) => ksh(a.amountCents) },
          { key: 'status', header: 'Status', render: (a) => <AdjustmentStatus status={a.status} /> },
          { key: 'by', header: 'Requested by', render: (a) => `${a.requestedBy.fullName} · ${dateTime(a.requestedAt)}` },
          { key: 'decided', header: 'Decided by', render: (a) => (a.decidedBy ? a.decidedBy.fullName : a.status === 'COMPLETED' ? 'Applied directly' : '—') },
        ]}
      />
      {openId && <AdjustmentModal id={openId} onClose={() => setOpenId(null)} />}
      {walletOpen && <WalletAdjustDialog onClose={() => setWalletOpen(false)} />}
    </>
  );
}

function AdjustmentModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['fin-adjustment', id], queryFn: () => api.get<Adjustment>(`/super-admin/finance/adjustments/${id}`) });
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const a = q.data;
  const mine = a?.requestedBy.id === user?.id;

  async function act(action: 'approve' | 'reject' | 'cancel') {
    setBusy(action);
    setError(null);
    try {
      await api.post(`/super-admin/finance/adjustments/${id}/${action}`, note.trim() ? { note: note.trim() } : {});
      await qc.invalidateQueries({ queryKey: ['fin-adjustment', id] });
      void qc.invalidateQueries({ queryKey: ['fin-adjustments'] });
      void qc.invalidateQueries({ queryKey: ['fin-transactions'] });
    } catch (err) {
      setError(err);
      void qc.invalidateQueries({ queryKey: ['fin-adjustment', id] }); // a failure is recorded
    } finally {
      setBusy(null);
    }
  }

  const pending = a?.status === 'PENDING_APPROVAL';
  return (
    <Modal
      title={a ? `${a.reference} · ${KIND_LABEL[a.kind]}` : 'Correction'}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          {pending && mine && (
            <Button variant="danger" busy={busy === 'cancel'} onClick={() => void act('cancel')}>
              Cancel request
            </Button>
          )}
          {pending && !mine && (
            <>
              <Button variant="danger" busy={busy === 'reject'} disabled={note.trim().length < 5} onClick={() => void act('reject')}>
                Reject Adjustment
              </Button>
              <Button variant="primary" busy={busy === 'approve'} onClick={() => void act('approve')}>
                Approve Adjustment
              </Button>
            </>
          )}
        </>
      }
    >
      {q.isLoading && <Loading />}
      {q.error ? <ErrorBox error={q.error} /> : null}
      {a && (
        <div className="stack">
          <p>
            <AdjustmentStatus status={a.status} /> {label(a.category)}
            {a.orderNumber ? ` · order ${a.orderNumber}` : ''}
          </p>
          <KeyValues
            rows={[
              ['Recorded', describe((a.details.current ?? a.details.original) as Record<string, unknown>)],
              ['Proposed', describe(a.details.proposed as Record<string, unknown>)],
              ['Difference', ksh(a.details.differenceCents)],
              ['Reason', a.reason],
              ['Reference', a.evidenceReference ?? '—'],
              ['Requested by', `${a.requestedBy.fullName} · ${dateTime(a.requestedAt)}`],
              ['Approval', a.approvalRequired ? (a.approvalReason ?? 'Required') : 'Not needed'],
              ['Decision', a.decidedBy ? `${a.decidedBy.fullName} · ${dateTime(a.decidedAt)}${a.decisionNote ? ` · ${a.decisionNote}` : ''}` : '—'],
              ['Refund', a.refund ? label(a.refund.status) : '—'],
              [
                'Result',
                a.result ? (typeof a.result.message === 'string' ? a.result.message : a.status === 'COMPLETED' ? 'Applied; ledger checked' : '—') : '—',
              ],
            ]}
          />
          {a.details.note ? <p className="muted small">{a.details.note}</p> : null}
          <BalancesTable balances={a.details.balances} />
          <EvidenceLink adjustment={a} />
          {pending && !mine && (
            <Field label="Note (required to reject)">
              {(fid) => <textarea id={fid} rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />}
            </Field>
          )}
          {pending && mine && <div className="alert alert--info">Another Super Admin must approve your request.</div>}
          {pending && !mine && (
            <div className="alert alert--warn">
              Approving re-checks the current values and applies the change to balances. If anything changed since the request, it is refused.
            </div>
          )}
          {error ? <ErrorBox error={error} /> : null}
        </div>
      )}
    </Modal>
  );
}

interface OwnerOption {
  id: string;
  label: string;
}

/** Credit or debit a vendor's or rider's wallet (counterpart: AfriCart revenue). */
function WalletAdjustDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [ownerType, setOwnerType] = useState<'VENDOR' | 'RIDER'>('VENDOR');
  const [search, setSearch] = useState('');
  const [owner, setOwner] = useState<OwnerOption | null>(null);
  const [direction, setDirection] = useState<'CREDIT' | 'DEBIT'>('CREDIT');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState(CATEGORIES.WALLET_ADJUSTMENT[0]);
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<AdjustmentPreview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<Adjustment | null>(null);
  const [key] = useState(newKey);

  const owners = useQuery({
    queryKey: ['fin-owner-search', ownerType, search],
    enabled: search.trim().length >= 2,
    queryFn: async (): Promise<OwnerOption[]> => {
      if (ownerType === 'VENDOR') {
        const res = await api.list<{ id: string; owner: { fullName: string }; shop: { name: string } }>('/admin/vendors', { q: search, limit: 10 });
        return res.data.map((v) => ({ id: v.id, label: `${v.shop.name} · ${v.owner.fullName}` }));
      }
      const res = await api.list<{ id: string; fullName?: string; user?: { fullName: string } }>('/admin/riders', { q: search, limit: 10 });
      return res.data.map((r) => ({ id: r.id, label: r.fullName ?? r.user?.fullName ?? r.id }));
    },
  });

  const cents = toCents(amount);
  const input = owner && cents ? { ownerType, ownerId: owner.id, direction, amountCents: cents } : null;
  const reset = () => {
    setPreview(null);
    setConfirmed(false);
  };

  async function runPreview() {
    if (!input) return;
    setBusy(true);
    setError(null);
    try {
      setPreview((await api.post<AdjustmentPreview>('/super-admin/finance/adjustments/preview', { kind: 'WALLET_ADJUSTMENT', input })).data);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const res = await api.postOnce<Adjustment>('/super-admin/finance/adjustments', { kind: 'WALLET_ADJUSTMENT', category, input, reason }, key);
      setDone(res.data);
      void qc.invalidateQueries({ queryKey: ['fin-adjustments'] });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={done ? `Wallet adjustment ${done.reference}` : 'Adjust a wallet'}
      onClose={onClose}
      footer={
        done ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            {!preview ? (
              <Button variant="primary" busy={busy} disabled={!input} onClick={() => void runPreview()}>
                Preview change
              </Button>
            ) : (
              <Button variant="primary" busy={busy} disabled={!confirmed || reason.trim().length < 10} onClick={() => void submit()}>
                {preview.approvalRequired ? 'Request Approval' : 'Apply adjustment'}
              </Button>
            )}
          </>
        )
      }
    >
      {done ? (
        <p>
          <AdjustmentStatus status={done.status} />{' '}
          {done.status === 'PENDING_APPROVAL' ? 'Waiting for a second Super Admin.' : 'Applied as a new ledger entry.'}
        </p>
      ) : (
        <div className="stack">
          <div className="row">
            <Field label="Wallet of a">
              {(id) => (
                <select
                  id={id}
                  value={ownerType}
                  onChange={(e) => {
                    setOwnerType(e.target.value as 'VENDOR' | 'RIDER');
                    setOwner(null);
                    reset();
                  }}
                >
                  <option value="VENDOR">Vendor</option>
                  <option value="RIDER">Rider</option>
                </select>
              )}
            </Field>
            <Field label="Find them">
              {(id) => <input id={id} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, shop or email" />}
            </Field>
          </div>
          {owner ? (
            <p>
              <strong>{owner.label}</strong>{' '}
              <Button variant="ghost" onClick={() => setOwner(null)}>
                Change
              </Button>
            </p>
          ) : (
            <ul className="stack">
              {(owners.data ?? []).map((o) => (
                <li key={o.id}>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setOwner(o);
                      reset();
                    }}
                  >
                    {o.label}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div className="row">
            <Field label="Credit or debit">
              {(id) => (
                <select
                  id={id}
                  value={direction}
                  onChange={(e) => {
                    setDirection(e.target.value as 'CREDIT' | 'DEBIT');
                    reset();
                  }}
                >
                  <option value="CREDIT">Credit (AfriCart owes them more)</option>
                  <option value="DEBIT">Debit (recover money)</option>
                </select>
              )}
            </Field>
            <Field label="Amount (KSh)">
              {(id) => (
                <input
                  id={id}
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => {
                    setAmount(e.target.value);
                    reset();
                  }}
                />
              )}
            </Field>
          </div>
          <Field label="Category">
            {(id) => (
              <select id={id} value={category} onChange={(e) => setCategory(e.target.value)}>
                {CATEGORIES.WALLET_ADJUSTMENT.map((c) => (
                  <option key={c} value={c}>
                    {label(c)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Reason (saved in the audit log)" hint="At least 10 characters.">
            {(id) => <textarea id={id} rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
          {preview && (
            <Card title="What will happen">
              <BalancesTable balances={preview.details.balances} />
              {preview.approvalRequired ? (
                <div className="alert alert--warn">Needs a second Super Admin: {preview.approvalReasons.join('; ')}.</div>
              ) : (
                <div className="alert alert--info">Applies immediately. No money leaves AfriCart: a payout still goes through the normal withdrawal.</div>
              )}
              <label className="checkbox">
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> I checked the amount and this changes a balance
              </label>
            </Card>
          )}
          {error ? <ErrorBox error={error} /> : null}
        </div>
      )}
    </Modal>
  );
}
