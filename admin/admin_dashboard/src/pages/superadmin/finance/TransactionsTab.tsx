import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ApiError, openPrivateFile } from '../../../api/client';
import { DataTable } from '../../../components/DataTable';
import { Modal } from '../../../components/Modal';
import { Button, Card, ErrorBox, Field, KeyValues, Loading, SearchInput, StatusBadge } from '../../../components/ui';
import { dateTime, ksh, label, pct } from '../../../lib/format';
import { useListParams } from '../../../lib/useListParams';
import { AdjustmentStatus, BalancesTable, describe, ExportButtons, newKey, toCents } from './shared';
import { CATEGORIES, KIND_LABEL, type Adjustment, type AdjustmentKind, type AdjustmentPreview, type Transaction, type TransactionDetail } from './types';

const FILTERS = [
  'from',
  'to',
  'orderNumber',
  'transactionId',
  'paymentStatus',
  'refundStatus',
  'commissionBps',
  'adjusted',
  'minTotal',
  'maxTotal',
  'sort',
  'direction',
] as const;

export function TransactionsTab() {
  const { values, set, query } = useListParams(FILTERS);
  const [openId, setOpenId] = useState<string | null>(null);
  const apiQuery: Record<string, string | number | undefined> = {
    ...query,
    minTotal: undefined,
    maxTotal: undefined,
    minTotalCents: values.minTotal ? (toCents(values.minTotal) ?? undefined) : undefined,
    maxTotalCents: values.maxTotal ? (toCents(values.maxTotal) ?? undefined) : undefined,
    from: values.from ? new Date(`${values.from}T00:00:00+03:00`).toISOString() : undefined,
    to: values.to ? new Date(`${values.to}T23:59:59+03:00`).toISOString() : undefined,
    limit: 25,
  };
  const list = useQuery({
    queryKey: ['fin-transactions', apiQuery],
    queryFn: () => api.list<Transaction>('/super-admin/finance/transactions', apiQuery),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <div className="filters">
        <label className="inline-field">
          From <input type="date" value={values.from} onChange={(e) => set('from', e.target.value)} />
        </label>
        <label className="inline-field">
          To <input type="date" value={values.to} onChange={(e) => set('to', e.target.value)} />
        </label>
        <SearchInput value={values.orderNumber} onChange={(v) => set('orderNumber', v)} placeholder="Order number" />
        <SearchInput value={values.transactionId} onChange={(v) => set('transactionId', v)} placeholder="Transaction ID or M-Pesa receipt" />
        <select aria-label="Payment status" value={values.paymentStatus} onChange={(e) => set('paymentStatus', e.target.value)}>
          <option value="">Any payment status</option>
          {['SUCCESSFUL', 'PARTIALLY_REFUNDED', 'REFUNDED', 'INITIATED', 'PENDING', 'FAILED'].map((s) => (
            <option key={s} value={s}>
              {label(s)}
            </option>
          ))}
        </select>
        <select aria-label="Refund status" value={values.refundStatus} onChange={(e) => set('refundStatus', e.target.value)}>
          <option value="">Any refund status</option>
          <option value="NONE">No refund</option>
          <option value="PENDING">Refund pending</option>
          <option value="REFUNDED">Refunded</option>
          <option value="FAILED">Refund failed</option>
        </select>
        <select aria-label="Commission rate" value={values.commissionBps} onChange={(e) => set('commissionBps', e.target.value)}>
          <option value="">Any commission rate</option>
          <option value="1000">10% (up to KSh 999)</option>
          <option value="870">8.7% (above KSh 999)</option>
        </select>
        <label className="inline-field">
          KSh from <input inputMode="decimal" size={7} value={values.minTotal} onChange={(e) => set('minTotal', e.target.value)} />
        </label>
        <label className="inline-field">
          to <input inputMode="decimal" size={7} value={values.maxTotal} onChange={(e) => set('maxTotal', e.target.value)} />
        </label>
        <label className="checkbox">
          <input type="checkbox" checked={values.adjusted === 'true'} onChange={(e) => set('adjusted', e.target.checked ? 'true' : '')} /> Corrected only
        </label>
        <select aria-label="Sort by" value={values.sort || 'placedAt'} onChange={(e) => set('sort', e.target.value)}>
          <option value="placedAt">Newest</option>
          <option value="total">Order value</option>
          <option value="revenue">AfriCart revenue</option>
          <option value="commission">Commission</option>
        </select>
        <select aria-label="Direction" value={values.direction || 'desc'} onChange={(e) => set('direction', e.target.value)}>
          <option value="desc">High to low</option>
          <option value="asc">Low to high</option>
        </select>
        <ExportButtons path="/super-admin/finance/transactions/export" query={{ ...apiQuery, page: undefined, limit: undefined }} />
      </div>
      <DataTable<Transaction>
        rows={list.data?.data}
        meta={list.data?.meta}
        loading={list.isLoading}
        error={list.error}
        onRetry={() => void list.refetch()}
        onPage={(p) => set('page', p)}
        rowKey={(t) => t.orderId}
        onRowClick={(t) => setOpenId(t.orderId)}
        empty="No transactions match these filters."
        columns={[
          { key: 'order', header: 'Order', render: (t) => <span className="mono">{t.orderNumber}</span> },
          { key: 'date', header: 'Date', render: (t) => dateTime(t.placedAt) },
          { key: 'customer', header: 'Customer', render: (t) => t.customer.name },
          { key: 'shops', header: 'Vendor', render: (t) => t.shops.map((s) => s.name).join(', ') },
          { key: 'rider', header: 'Rider', render: (t) => t.rider?.name ?? '—' },
          { key: 'total', header: 'Total', align: 'right', render: (t) => ksh(t.totalCents) },
          { key: 'delivery', header: 'Delivery', align: 'right', render: (t) => ksh(t.deliveryFeeCents) },
          {
            key: 'commission',
            header: 'Commission',
            align: 'right',
            render: (t) => `${ksh(t.vendorCommission.amountCents)} · ${pct(t.vendorCommission.rateBps)}`,
          },
          { key: 'vendor', header: 'Vendor gets', align: 'right', render: (t) => ksh(t.vendorPayableCents) },
          { key: 'riderPay', header: 'Rider gets', align: 'right', render: (t) => ksh(t.riderPayableCents) },
          {
            key: 'revenue',
            header: 'AfriCart',
            align: 'right',
            render: (t) => (
              <span title={t.revenueStatus === 'PENDING' ? 'Paid, not delivered yet: not confirmed income' : undefined}>
                {ksh(t.africartRevenueCents)}
                {t.revenueStatus === 'PENDING' ? '*' : ''}
              </span>
            ),
          },
          {
            key: 'payment',
            header: 'Payment',
            render: (t) => <StatusBadge status={t.payment.status} text={`${t.payment.method} ${t.payment.reference ?? label(t.payment.status)}`} />,
          },
          { key: 'refund', header: 'Refund', render: (t) => (t.refundStatus === 'NONE' ? '—' : label(t.refundStatus)) },
          {
            key: 'modified',
            header: 'Last change',
            render: (t) => (
              <span className="small">
                {dateTime(t.lastModifiedAt)}
                {t.lastModifiedBy ? ` · ${t.lastModifiedBy}` : ''}
                {t.adjustments ? ` · ${t.adjustments} correction${t.adjustments > 1 ? 's' : ''}` : ''}
              </span>
            ),
          },
        ]}
      />
      <p className="muted small">* Pending: paid but not delivered, so not counted as income yet.</p>
      {openId && <TransactionDetailModal orderId={openId} onClose={() => setOpenId(null)} />}
    </>
  );
}

function TransactionDetailModal({ orderId, onClose }: { orderId: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['fin-transaction', orderId], queryFn: () => api.get<TransactionDetail>(`/super-admin/finance/transactions/${orderId}`) });
  const [correcting, setCorrecting] = useState(false);
  const t = q.data;
  return (
    <Modal
      title={t ? `Transaction ${t.orderNumber}` : 'Transaction'}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          {t && (
            <Button variant="primary" onClick={() => setCorrecting(true)}>
              Correct Transaction
            </Button>
          )}
        </>
      }
    >
      {q.isLoading && <Loading />}
      {q.error ? <ErrorBox error={q.error} onRetry={() => void q.refetch()} /> : null}
      {t && (
        <div className="stack">
          <KeyValues
            rows={[
              ['Transaction ID', <span className="mono">{t.transactionId}</span>],
              ['Customer', t.customer.name],
              ['Placed', dateTime(t.placedAt)],
              ['Order / payment', `${label(t.orderStatus)} · ${label(t.paymentStatus)}`],
              ['Payment', `${t.payment.method} ${t.payment.reference ?? '(no receipt)'}`],
              ['Items', ksh(t.subtotalCents)],
              ['Discount', ksh(t.discountCents)],
              ['Delivery fee', ksh(t.deliveryFeeCents)],
              ['Service fee', ksh(t.serviceFeeCents)],
              ['Total paid', ksh(t.totalCents)],
              [
                'Rider earning',
                t.riderEarning.currentCents === t.riderEarning.originalCents
                  ? ksh(t.riderEarning.currentCents)
                  : `${ksh(t.riderEarning.currentCents)} (was ${ksh(t.riderEarning.originalCents)})`,
              ],
              [
                `AfriCart revenue (${t.revenueStatus === 'CONFIRMED' ? 'confirmed' : t.revenueStatus === 'PENDING' ? 'pending' : 'none'})`,
                ksh(t.africartRevenueCents),
              ],
              [
                'Pricing rules',
                t.pricing.version ? `Version ${t.pricing.version}${t.pricing.routeKm ? ` · ${t.pricing.routeKm} km route` : ''}` : 'Before versioned pricing',
              ],
              ['Settled', t.settled ? dateTime(t.settledAt) : 'Not yet'],
            ]}
          />
          <h3>Shops</h3>
          <div className="table-wrap">
            <table className="table table--compact">
              <thead>
                <tr>
                  <th>Shop</th>
                  <th>Status</th>
                  <th className="num">Subtotal</th>
                  <th className="num">Commission (original)</th>
                  <th className="num">Commission (now)</th>
                  <th className="num">Vendor gets</th>
                </tr>
              </thead>
              <tbody>
                {t.parts.map((p) => (
                  <tr key={p.id}>
                    <td>
                      {p.shop.name}
                      {p.shop.county ? <span className="muted small"> · {p.shop.county}</span> : null}
                    </td>
                    <td>{label(p.status)}</td>
                    <td className="num">{ksh(p.subtotalCents)}</td>
                    <td className="num">
                      {ksh(p.original.commissionCents)} · {pct(p.original.commissionBps)}
                    </td>
                    <td className="num">{ksh(p.current.commissionCents)}</td>
                    <td className="num">{ksh(p.current.vendorPayableCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {t.refunds.length > 0 && (
            <>
              <h3>Refunds</h3>
              <KeyValues
                rows={t.refunds.map((r) => [
                  `${dateTime(r.createdAt)} · ${label(r.kind)}`,
                  `${ksh(r.amountCents)} · ${label(r.status)}${r.failureReason ? ` (${r.failureReason})` : ''}`,
                ])}
              />
            </>
          )}
          {t.adjustmentHistory.length > 0 && (
            <>
              <h3>Corrections</h3>
              <KeyValues
                rows={t.adjustmentHistory.map((a) => [
                  `${a.reference} · ${KIND_LABEL[a.kind as AdjustmentKind] ?? a.kind}`,
                  `${label(a.status)} · ${ksh(a.amountCents)} · ${a.requestedBy}`,
                ])}
              />
            </>
          )}
          <h3>Ledger (append-only)</h3>
          <div className="table-wrap">
            <table className="table table--compact">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Account</th>
                  <th>Type</th>
                  <th className="num">Debit</th>
                  <th className="num">Credit</th>
                  <th>Journal</th>
                </tr>
              </thead>
              <tbody>
                {t.ledger.map((l) => (
                  <tr key={l.id}>
                    <td className="small">{dateTime(l.createdAt)}</td>
                    <td>
                      {label(l.account)}
                      {l.owner ? <span className="muted small"> · {l.owner}</span> : null}
                    </td>
                    <td>
                      {label(l.type)}
                      {l.adjustmentReference ? <span className="muted small"> · {l.adjustmentReference}</span> : null}
                    </td>
                    <td className="num">{l.direction === 'DEBIT' ? ksh(l.amountCents) : ''}</td>
                    <td className="num">{l.direction === 'CREDIT' ? ksh(l.amountCents) : ''}</td>
                    <td className="mono small" title={l.journalId}>
                      {l.journalId.slice(0, 8)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {correcting && t && <CorrectDialog transaction={t} onClose={() => setCorrecting(false)} />}
    </Modal>
  );
}

type Draft = { kind: AdjustmentKind; partId: string; amount: string; journalId: string; duplicateOf: string };

/** Correct Transaction: choose what was wrong, preview the effect, confirm. */
export function CorrectDialog({ transaction: t, onClose }: { transaction: TransactionDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Draft>({ kind: 'VENDOR_COMMISSION', partId: t.parts[0]?.id ?? '', amount: '', journalId: '', duplicateOf: '' });
  const [category, setCategory] = useState(CATEGORIES.VENDOR_COMMISSION[0]);
  const [reason, setReason] = useState('');
  const [evidenceReference, setEvidenceReference] = useState('');
  const [evidenceKey, setEvidenceKey] = useState<string | null>(null);
  const [preview, setPreview] = useState<AdjustmentPreview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<Adjustment | null>(null);
  const [key] = useState(newKey); // one key per intended correction: retries never apply it twice

  const journals = [...new Map(t.ledger.map((l) => [l.journalId, l])).values()];
  const kinds: AdjustmentKind[] = [
    'VENDOR_COMMISSION',
    'RIDER_EARNING',
    'CUSTOMER_REFUND',
    'PAYMENT_RECONCILIATION',
    'PENDING_SETTLEMENT',
    'DUPLICATE_JOURNAL',
  ];

  function input(): Record<string, unknown> | null {
    const cents = toCents(draft.amount);
    switch (draft.kind) {
      case 'VENDOR_COMMISSION':
        return cents === null ? null : { orderVendorId: draft.partId, correctCommissionCents: cents };
      case 'RIDER_EARNING':
        return cents === null || !t.deliveryId ? null : { deliveryId: t.deliveryId, correctRiderEarningCents: cents };
      case 'CUSTOMER_REFUND':
        return cents === null ? null : { paymentId: t.transactionId, amountCents: cents };
      case 'PAYMENT_RECONCILIATION':
        return { paymentId: t.transactionId };
      case 'PENDING_SETTLEMENT':
        return { orderId: t.orderId };
      case 'DUPLICATE_JOURNAL':
        return draft.journalId && draft.duplicateOf ? { journalId: draft.journalId, duplicateOfJournalId: draft.duplicateOf } : null;
      default:
        return null;
    }
  }

  const change = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setPreview(null);
    setConfirmed(false);
    setError(null);
    if (patch.kind) setCategory(CATEGORIES[patch.kind][0]);
  };

  async function runPreview() {
    const body = input();
    if (!body) {
      setError(new ApiError('Fill in the corrected amount first.', 422, 'VALIDATION_ERROR'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setPreview((await api.post<AdjustmentPreview>('/super-admin/finance/adjustments/preview', { kind: draft.kind, input: body })).data);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function uploadEvidence(file: File) {
    const form = new FormData();
    form.set('file', file);
    try {
      setEvidenceKey((await api.upload<{ evidenceKey: string }>('POST', '/super-admin/finance/evidence', form)).data.evidenceKey);
    } catch (err) {
      setError(err);
    }
  }

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const res = await api.postOnce<Adjustment>(
        '/super-admin/finance/adjustments',
        { kind: draft.kind, category, input: input(), reason, evidenceReference: evidenceReference || undefined, evidenceKey: evidenceKey ?? undefined },
        key,
      );
      setResult(res.data);
      void qc.invalidateQueries({ queryKey: ['fin-transaction'] });
      void qc.invalidateQueries({ queryKey: ['fin-transactions'] });
      void qc.invalidateQueries({ queryKey: ['fin-adjustments'] });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const needsAmount = ['VENDOR_COMMISSION', 'RIDER_EARNING', 'CUSTOMER_REFUND'].includes(draft.kind);
  const part = t.parts.find((p) => p.id === draft.partId);
  return (
    <Modal
      title={result ? `Correction ${result.reference}` : `Correct Transaction ${t.orderNumber}`}
      onClose={onClose}
      footer={
        result ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            {!preview ? (
              <Button variant="primary" busy={busy} onClick={() => void runPreview()}>
                Preview change
              </Button>
            ) : (
              <Button variant="primary" busy={busy} disabled={!confirmed || reason.trim().length < 10} onClick={() => void submit()}>
                {preview.approvalRequired ? 'Request Approval' : 'Apply correction'}
              </Button>
            )}
          </>
        )
      }
    >
      {result ? (
        <div className="stack">
          <p>
            <AdjustmentStatus status={result.status} /> {result.reference}
          </p>
          {result.status === 'PENDING_APPROVAL' && <p>Another Super Admin must approve it in Finance → Corrections. Nothing has changed yet.</p>}
          {result.status === 'COMPLETED' && <p>Applied as a separate ledger entry linked to {result.reference}. The original records are unchanged.</p>}
          {result.status === 'FAILED' && <div className="alert alert--bad">Not applied: {String(result.result?.message ?? 'see the audit history')}</div>}
          {result.refund && <p>Refund to the customer: {label(result.refund.status)}. It is only marked paid when M-Pesa confirms it.</p>}
        </div>
      ) : (
        <div className="stack">
          <Field label="What was wrong?">
            {(id) => (
              <select id={id} value={draft.kind} onChange={(e) => change({ kind: e.target.value as AdjustmentKind })}>
                {kinds.map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABEL[k]}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {draft.kind === 'VENDOR_COMMISSION' && (
            <Field label="Shop">
              {(id) => (
                <select id={id} value={draft.partId} onChange={(e) => change({ partId: e.target.value })}>
                  {t.parts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.shop.name} · commission now {ksh(p.current.commissionCents)}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          )}
          {needsAmount && (
            <Field
              label={
                draft.kind === 'VENDOR_COMMISSION'
                  ? 'Correct commission (KSh)'
                  : draft.kind === 'RIDER_EARNING'
                    ? 'Correct rider earning (KSh)'
                    : 'Refund to the customer (KSh)'
              }
              hint={
                draft.kind === 'VENDOR_COMMISSION' && part
                  ? `Recorded now: ${ksh(part.current.commissionCents)} on a ${ksh(part.subtotalCents)} subtotal.`
                  : draft.kind === 'RIDER_EARNING'
                    ? `Recorded now: ${ksh(t.riderEarning.currentCents)} of a ${ksh(t.deliveryFeeCents)} delivery fee.`
                    : draft.kind === 'CUSTOMER_REFUND'
                      ? 'A real M-Pesa refund: whole shillings only.'
                      : undefined
              }
            >
              {(id) => <input id={id} inputMode="decimal" value={draft.amount} onChange={(e) => change({ amount: e.target.value })} placeholder="e.g. 80" />}
            </Field>
          )}
          {draft.kind === 'DUPLICATE_JOURNAL' && (
            <>
              <Field label="The duplicate journal (to reverse)">
                {(id) => (
                  <select id={id} value={draft.journalId} onChange={(e) => change({ journalId: e.target.value })}>
                    <option value="">Choose…</option>
                    {journals.map((l) => (
                      <option key={l.journalId} value={l.journalId}>
                        {l.journalId.slice(0, 8)} · {label(l.type)} · {dateTime(l.createdAt)}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <Field label="It duplicates">
                {(id) => (
                  <select id={id} value={draft.duplicateOf} onChange={(e) => change({ duplicateOf: e.target.value })}>
                    <option value="">Choose…</option>
                    {journals
                      .filter((l) => l.journalId !== draft.journalId)
                      .map((l) => (
                        <option key={l.journalId} value={l.journalId}>
                          {l.journalId.slice(0, 8)} · {label(l.type)} · {dateTime(l.createdAt)}
                        </option>
                      ))}
                  </select>
                )}
              </Field>
            </>
          )}
          <Field label="Category">
            {(id) => (
              <select id={id} value={category} onChange={(e) => setCategory(e.target.value)}>
                {CATEGORIES[draft.kind].map((c) => (
                  <option key={c} value={c}>
                    {label(c)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Reason (saved in the audit log)" hint="At least 10 characters: what went wrong and how you checked it.">
            {(id) => <textarea id={id} rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
          <div className="row">
            <Field label="Reference (optional)" hint="Ticket, M-Pesa statement line…">
              {(id) => <input id={id} maxLength={200} value={evidenceReference} onChange={(e) => setEvidenceReference(e.target.value)} />}
            </Field>
            <Field label="Evidence file (optional)" hint={evidenceKey ? 'Attached.' : 'PDF or photo, up to 5 MB.'}>
              {(id) => (
                <input id={id} type="file" accept="application/pdf,image/*" onChange={(e) => e.target.files?.[0] && void uploadEvidence(e.target.files[0])} />
              )}
            </Field>
          </div>
          {preview && (
            <Card title="What will happen">
              <KeyValues
                rows={[
                  ['Recorded now', describe((preview.details.current ?? preview.details.original) as Record<string, unknown>)],
                  ['Proposed', describe(preview.details.proposed as Record<string, unknown>)],
                  ['Difference', ksh(preview.details.differenceCents)],
                ]}
              />
              {preview.details.note ? <p className="muted small">{preview.details.note}</p> : null}
              <BalancesTable balances={preview.details.balances} />
              {preview.approvalRequired ? (
                <div className="alert alert--warn">Needs a second Super Admin: {preview.approvalReasons.join('; ')}. Nothing changes until it is approved.</div>
              ) : (
                <div className="alert alert--info">This applies immediately as a new ledger entry. The original records stay as they are.</div>
              )}
              <label className="checkbox">
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> I checked the amounts and this affects balances
              </label>
            </Card>
          )}
          {error ? <ErrorBox error={error} /> : null}
        </div>
      )}
    </Modal>
  );
}

export function EvidenceLink({ adjustment }: { adjustment: Adjustment }) {
  if (!adjustment.hasEvidenceFile) return null;
  return (
    <Button variant="ghost" onClick={() => void openPrivateFile(`/super-admin/finance/adjustments/${adjustment.id}/evidence`)}>
      View evidence
    </Button>
  );
}
