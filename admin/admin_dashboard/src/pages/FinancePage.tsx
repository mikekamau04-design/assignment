import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { api, download } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { DataTable } from '../components/DataTable';
import { ActionDialog, Modal } from '../components/Modal';
import { Button, Card, ErrorBox, Field, KeyValues, Loading, PageHeader, SearchInput, Select, StatusBadge, Tabs } from '../components/ui';
import { count, dateTime, label, money } from '../lib/format';
import { useListParams } from '../lib/useListParams';

type Tab = 'overview' | 'payments' | 'transactions' | 'refunds' | 'withdrawals';

export function FinancePage() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'overview';
  return (
    <>
      <PageHeader title="Payments & finance" subtitle="M-Pesa and card payments, the double-entry ledger, refunds and withdrawals. All amounts in KES." />
      <Tabs<Tab>
        tabs={[
          ['overview', 'Overview'],
          ['payments', 'Payments'],
          ['transactions', 'Transactions'],
          ['refunds', 'Refunds'],
          ['withdrawals', 'Withdrawals'],
        ]}
        value={tab}
        onChange={(t) => setParams({ tab: t })}
      />
      {tab === 'overview' && <Overview />}
      {tab === 'payments' && <Payments />}
      {tab === 'transactions' && <Transactions />}
      {tab === 'refunds' && <Refunds />}
      {tab === 'withdrawals' && <Withdrawals />}
    </>
  );
}

// ---- Overview -----------------------------------------------------------------------------------
interface Summary {
  customerPayments: {
    cents: number;
    count: number;
    byMethod?: Record<'MPESA' | 'CARD', { cents: number; count: number }>;
    cardFeesCents?: number;
  };
  platformIncome: Record<string, { cents: number; count: number }>;
  owedTo: Record<string, { cents: number; wallets: number }>;
  systemAccounts: Record<string, number>;
  attention: Record<string, number>;
}

const ACCOUNT_HELP: Record<string, string> = {
  ORDER_ESCROW: 'Customer money held until delivery',
  PLATFORM_REVENUE: "AfriCart's earnings",
  CUSTOMER_REFUNDS: 'Refunds owed but not yet sent',
  PAYMENT_CLEARING: 'Net cash at M-Pesa and the card company (negative = held)',
  PAYMENT_FEES: 'Card fees paid by AfriCart',
};

function Overview() {
  const [range, setRange] = useState({ from: '', to: '' });
  const q = useQuery({ queryKey: ['finance-summary', range], queryFn: () => api.get<Summary>('/admin/finance/summary', range) });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const s = q.data;
  const income = Object.values(s.platformIncome).reduce((n, v) => n + Number(v.cents), 0);
  return (
    <>
      <div className="filters">
        <label className="inline-field">
          From <input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
        </label>
        <label className="inline-field">
          To <input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
        </label>
        <span className="muted small">Payments and income in this period. Balances are always as of now.</span>
      </div>
      <div className="stats">
        <div className="stat">
          <div className="stat__label">Customer payments</div>
          <div className="stat__value">{money(Number(s.customerPayments.cents))}</div>
          <div className="stat__note muted">
            {count(Number(s.customerPayments.count))} payments
            {s.customerPayments.byMethod
              ? ` · M-Pesa ${count(Number(s.customerPayments.byMethod.MPESA.count))}, card ${count(Number(s.customerPayments.byMethod.CARD.count))}`
              : ''}
          </div>
        </div>
        <div className="stat">
          <div className="stat__label">Card fees</div>
          <div className="stat__value">{money(Number(s.customerPayments.cardFeesCents ?? 0))}</div>
          <div className="stat__note muted">
            Paid by AfriCart{s.customerPayments.byMethod ? ` on ${money(Number(s.customerPayments.byMethod.CARD.cents))} of card payments` : ''}
          </div>
        </div>
        <div className="stat">
          <div className="stat__label">AfriCart income</div>
          <div className="stat__value">{money(income)}</div>
          <div className="stat__note muted">Commissions, delivery share, service fees</div>
        </div>
        <div className="stat">
          <div className="stat__label">Owed to vendors</div>
          <div className="stat__value">{money(Number(s.owedTo.VENDOR?.cents ?? 0))}</div>
          <div className="stat__note muted">{count(Number(s.owedTo.VENDOR?.wallets ?? 0))} wallets</div>
        </div>
        <div className="stat">
          <div className="stat__label">Owed to riders</div>
          <div className="stat__value">{money(Number(s.owedTo.RIDER?.cents ?? 0))}</div>
          <div className="stat__note muted">{count(Number(s.owedTo.RIDER?.wallets ?? 0))} wallets</div>
        </div>
      </div>
      <div className="grid-2">
        <Card title="Income by kind">
          <KeyValues rows={Object.entries(s.platformIncome).map(([k, v]) => [label(k), `${money(Number(v.cents))} (${count(Number(v.count))})`])} />
        </Card>
        <Card title="System accounts">
          <KeyValues
            rows={Object.entries(s.systemAccounts).map(([k, v]) => [
              label(k),
              <>
                {money(Number(v))} <span className="muted small">{ACCOUNT_HELP[k]}</span>
              </>,
            ])}
          />
        </Card>
      </div>
      <Card title="Needs attention">
        <KeyValues
          rows={[
            ['Payments waiting for M-Pesa or the card company', count(s.attention.paymentsWaiting)],
            ['Refunds in progress', count(s.attention.refundsOpen)],
            ['Refunds that failed', count(s.attention.refundsFailed)],
            ['Withdrawals to approve', count(s.attention.withdrawalsToApprove)],
            ['Withdrawals being paid', count(s.attention.withdrawalsInProgress)],
          ]}
        />
      </Card>
    </>
  );
}

// ---- Payments -------------------------------------------------------------------------------------
interface Payment {
  paymentId: string;
  orderId: string;
  orderNumber: string;
  method: 'MPESA' | 'CARD';
  status: string;
  amountCents: number;
  phone: string | null;
  card: string | null;
  feeCents: number | null;
  receipt: string | null;
  failureReason: string | null;
  refundedCents: number;
  initiatedAt: string | null;
  confirmedAt: string | null;
  createdAt: string;
}
/** "M-Pesa · 0712•••678" or "Visa •••• 4242". */
function paidWith(p: Payment) {
  return p.method === 'CARD' ? (p.card ?? 'Card') : `M-Pesa${p.phone ? ` · ${p.phone}` : ''}`;
}

interface PaymentDetail extends Payment {
  resultCode: string | null;
  lastCheckedAt: string | null;
  callbacks: { id: number; receivedAt: string; resultCode: string | null; resultDesc: string | null; processingError: string | null }[];
  refunds: Refund[];
}

function Payments() {
  const { values, set, query } = useListParams(['q', 'status', 'from', 'to'] as const);
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['payments', query],
    queryFn: ({ signal }) => api.list<Payment>('/admin/finance/payments', query, signal),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <div className="filters">
        <SearchInput value={values.q} onChange={(v) => set('q', v)} placeholder="Order number or receipt" />
        <Select
          value={values.status}
          onChange={(v) => set('status', v)}
          placeholder="Any status"
          options={['INITIATED', 'SUCCESSFUL', 'FAILED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'PENDING']}
          ariaLabel="Status"
        />
        <label className="inline-field">
          From <input type="date" value={values.from} onChange={(e) => set('from', e.target.value)} />
        </label>
        <label className="inline-field">
          To <input type="date" value={values.to} onChange={(e) => set('to', e.target.value)} />
        </label>
      </div>
      <DataTable
        rows={q.data?.data}
        meta={q.data?.meta}
        loading={q.isFetching}
        error={q.error}
        onRetry={() => q.refetch()}
        onPage={(p) => set('page', p)}
        rowKey={(p) => p.paymentId}
        onRowClick={(p) => setOpen(p.paymentId)}
        columns={[
          { key: 'order', header: 'Order', render: (p) => <span className="mono">{p.orderNumber}</span> },
          { key: 'amount', header: 'Amount', align: 'right', render: (p) => money(p.amountCents) },
          { key: 'status', header: 'Status', render: (p) => <StatusBadge status={p.status} /> },
          { key: 'method', header: 'Paid with', render: (p) => paidWith(p) },
          { key: 'receipt', header: 'Receipt', render: (p) => <span className="mono">{p.receipt ?? '—'}</span> },
          { key: 'refunded', header: 'Refunded', align: 'right', render: (p) => (p.refundedCents ? money(p.refundedCents) : '—') },
          { key: 'when', header: 'Started', render: (p) => dateTime(p.createdAt) },
        ]}
      />
      {open && <PaymentModal id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function PaymentModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const [refunding, setRefunding] = useState(false);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const q = useQuery({ queryKey: ['payment', id], queryFn: () => api.get<PaymentDetail>(`/admin/finance/payments/${id}`) });
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['payment', id] }), qc.invalidateQueries({ queryKey: ['payments'] })]);
  const p = q.data;
  return (
    <Modal title={p ? `Payment for ${p.orderNumber}` : 'Payment'} onClose={onClose}>
      {q.isLoading && <Loading />}
      {q.error ? <ErrorBox error={q.error} /> : null}
      {error ? <ErrorBox error={error} /> : null}
      {p && (
        <>
          <KeyValues
            rows={[
              ['Status', <StatusBadge status={p.status} />],
              ['Amount', money(p.amountCents)],
              ['Refunded', money(p.refundedCents)],
              ['Paid with', paidWith(p)],
              ...(p.method === 'CARD' ? ([['Card fee (paid by AfriCart)', p.feeCents === null ? '—' : money(p.feeCents)]] as [string, ReactNode][]) : []),
              [p.method === 'CARD' ? 'Card company receipt' : 'M-Pesa receipt', p.receipt],
              ['Result code', p.resultCode],
              ['Failure', p.failureReason],
              ['Confirmed', dateTime(p.confirmedAt)],
              [`Last checked with ${p.method === 'CARD' ? 'the card company' : 'M-Pesa'}`, dateTime(p.lastCheckedAt)],
            ]}
          />
          <h3>{p.method === 'CARD' ? 'Card company notifications' : 'Safaricom callbacks'}</h3>
          <DataTable
            rows={p.callbacks}
            rowKey={(c) => String(c.id)}
            empty={`No ${p.method === 'CARD' ? 'notification' : 'callback'} received (the payment is confirmed by asking ${p.method === 'CARD' ? 'the card company' : 'M-Pesa'} directly).`}
            columns={[
              { key: 'at', header: 'Received', render: (c) => dateTime(c.receivedAt) },
              { key: 'code', header: 'Result', render: (c) => `${c.resultCode ?? '—'} ${c.resultDesc ?? ''}` },
              { key: 'err', header: 'Processing note', render: (c) => c.processingError ?? 'OK' },
            ]}
          />
          {p.refunds.length > 0 && (
            <>
              <h3>Refunds</h3>
              <RefundTable rows={p.refunds} />
            </>
          )}
          <div className="modal__footer modal__footer--inline">
            {p.status === 'INITIATED' && (
              <Button
                busy={busy}
                onClick={() => (
                  setBusy(true),
                  api
                    .post(`/admin/finance/payments/${id}/reconcile`)
                    .then(refresh)
                    .catch(setError)
                    .finally(() => setBusy(false))
                )}
              >
                {p.method === 'CARD' ? 'Check with the card company now' : 'Check with M-Pesa now'}
              </Button>
            )}
            {can('refunds.issue') && ['SUCCESSFUL', 'PARTIALLY_REFUNDED'].includes(p.status) && (
              <Button variant="danger" onClick={() => setRefunding(true)}>
                Refund…
              </Button>
            )}
          </div>
        </>
      )}
      {refunding && p && (
        <ActionDialog
          title={`Refund order ${p.orderNumber}`}
          danger
          confirmText="Create refund"
          description={`Up to ${money(p.amountCents - p.refundedCents)} can still be refunded. ${p.method === 'CARD' ? `It goes back to the customer's ${p.card ?? 'card'} (banks take 5 to 10 working days).` : `It is sent to ${p.phone} by M-Pesa.`} Orders still in progress are refunded by cancelling them instead.`}
          extra={
            <Field label="Amount (KES, whole shillings)">
              {(fid) => <input id={fid} type="number" min={1} step={1} value={amount} onChange={(e) => setAmount(e.target.value)} />}
            </Field>
          }
          onConfirm={(reason) => api.post('/admin/finance/refunds', { paymentId: id, amountCents: Math.round(Number(amount) * 100), reason }).then(refresh)}
          onClose={() => setRefunding(false)}
        />
      )}
    </Modal>
  );
}

// ---- Transactions (ledger) ---------------------------------------------------------------------------
interface Tx {
  id: string;
  journalId: string;
  line: number;
  wallet: { type: string; ownerId: string | null; ownerName: string | null };
  direction: 'DEBIT' | 'CREDIT';
  amountCents: number;
  type: string;
  reference: string;
  description: string | null;
  orderNumber: string | null;
  createdAt: string;
}
const TX_TYPES = [
  'CUSTOMER_PAYMENT',
  'VENDOR_EARNING',
  'RIDER_EARNING',
  'PLATFORM_COMMISSION',
  'PLATFORM_DELIVERY_SHARE',
  'SERVICE_FEE',
  'REFUND',
  'WITHDRAWAL',
  'REVERSAL',
  'ADJUSTMENT',
];
const WALLET_TYPES = ['VENDOR', 'RIDER', 'PLATFORM_REVENUE', 'ORDER_ESCROW', 'PAYMENT_CLEARING', 'CUSTOMER_REFUNDS', 'PAYMENT_FEES'];

function Transactions() {
  const { can } = useAuth();
  const { values, set, query } = useListParams(['q', 'type', 'walletType', 'ownerId', 'from', 'to'] as const);
  const [exportError, setExportError] = useState<unknown>(null);
  const [exporting, setExporting] = useState(false);
  const q = useQuery({
    queryKey: ['transactions', query],
    queryFn: ({ signal }) => api.list<Tx>('/admin/finance/transactions', query, signal),
    placeholderData: keepPreviousData,
  });
  const { page, ...filters } = query; // eslint-disable-line @typescript-eslint/no-unused-vars
  return (
    <>
      <div className="filters">
        <SearchInput value={values.q} onChange={(v) => set('q', v)} placeholder="Order number or reference" />
        <Select value={values.type} onChange={(v) => set('type', v)} placeholder="Any type" options={TX_TYPES} ariaLabel="Type" />
        <Select value={values.walletType} onChange={(v) => set('walletType', v)} placeholder="Any account" options={WALLET_TYPES} ariaLabel="Account" />
        <label className="inline-field">
          From <input type="date" value={values.from} onChange={(e) => set('from', e.target.value)} />
        </label>
        <label className="inline-field">
          To <input type="date" value={values.to} onChange={(e) => set('to', e.target.value)} />
        </label>
        {values.ownerId && (
          <Button variant="ghost" onClick={() => set('ownerId', '')}>
            One wallet only ✕
          </Button>
        )}
        {can('reports.export') && (
          <Button
            busy={exporting}
            onClick={() => (
              setExporting(true),
              setExportError(null),
              download('/admin/finance/transactions/export', filters)
                .catch(setExportError)
                .finally(() => setExporting(false))
            )}
          >
            Export CSV
          </Button>
        )}
      </div>
      {exportError ? <ErrorBox error={exportError} /> : null}
      <DataTable
        rows={q.data?.data}
        meta={q.data?.meta}
        loading={q.isFetching}
        error={q.error}
        onRetry={() => q.refetch()}
        onPage={(p) => set('page', p)}
        rowKey={(t) => t.id}
        columns={[
          { key: 'when', header: 'Time', render: (t) => dateTime(t.createdAt) },
          { key: 'account', header: 'Account', render: (t) => (t.wallet.ownerName ? `${label(t.wallet.type)}: ${t.wallet.ownerName}` : label(t.wallet.type)) },
          { key: 'type', header: 'Type', render: (t) => label(t.type) },
          { key: 'debit', header: 'Debit', align: 'right', render: (t) => (t.direction === 'DEBIT' ? money(t.amountCents) : '') },
          { key: 'credit', header: 'Credit', align: 'right', render: (t) => (t.direction === 'CREDIT' ? money(t.amountCents) : '') },
          { key: 'order', header: 'Order', render: (t) => <span className="mono">{t.orderNumber ?? '—'}</span> },
          { key: 'ref', header: 'Reference', render: (t) => <span className="mono small">{t.reference}</span> },
          {
            key: 'journal',
            header: 'Journal',
            render: (t) => (
              <span className="mono small muted" title={t.journalId}>
                {t.journalId.slice(-8)} #{t.line}
              </span>
            ),
          },
        ]}
      />
      <p className="muted small">Every journal's debits equal its credits. Ledger lines can never be edited or deleted; corrections are new journals.</p>
    </>
  );
}

// ---- Refunds ----------------------------------------------------------------------------------------------
interface Refund {
  id: string;
  paymentId: string;
  orderNumber?: string;
  kind: string;
  amountCents: number;
  reason: string;
  status: string;
  method?: 'MPESA' | 'CARD';
  phone: string | null;
  reference: string | null;
  failureReason: string | null;
  createdAt: string;
  completedAt: string | null;
}

function RefundTable({ rows, onRetry }: { rows: Refund[]; onRetry?: (r: Refund) => void }) {
  return (
    <DataTable
      rows={rows}
      rowKey={(r) => r.id}
      empty="No refunds."
      columns={[
        { key: 'order', header: 'Order', render: (r) => <span className="mono">{r.orderNumber ?? '—'}</span> },
        {
          key: 'kind',
          header: 'Kind',
          render: (r) => ({ PART: 'Shop could not fulfil', FEES: 'Fees of a cancelled order', MANUAL: 'Manual / late payment' })[r.kind] ?? label(r.kind),
        },
        { key: 'amount', header: 'Amount', align: 'right', render: (r) => money(r.amountCents) },
        {
          key: 'status',
          header: 'Status',
          render: (r) => (
            <>
              <StatusBadge status={r.status} />
              {r.failureReason && <div className="muted small">{r.failureReason}</div>}
            </>
          ),
        },
        { key: 'reason', header: 'Reason', render: (r) => r.reason },
        { key: 'to', header: 'To', render: (r) => (r.method === 'CARD' ? 'Card' : (r.phone ?? '—')) },
        { key: 'ref', header: 'Reference', render: (r) => <span className="mono">{r.reference ?? '—'}</span> },
        { key: 'when', header: 'Created', render: (r) => dateTime(r.createdAt) },
        ...(onRetry
          ? [
              {
                key: 'retry',
                header: '',
                align: 'right' as const,
                render: (r: Refund) => (r.status === 'FAILED' ? <Button onClick={() => onRetry(r)}>Retry</Button> : null),
              },
            ]
          : []),
      ]}
    />
  );
}

function Refunds() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const { values, set, query } = useListParams(['status'] as const);
  const [retrying, setRetrying] = useState<Refund | null>(null);
  const q = useQuery({
    queryKey: ['refunds', query],
    queryFn: ({ signal }) => api.list<Refund>('/admin/finance/refunds', query, signal),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <div className="filters">
        <Select
          value={values.status}
          onChange={(v) => set('status', v)}
          placeholder="Any status"
          options={['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED']}
          ariaLabel="Status"
        />
        <span className="muted small">
          Refunds are created automatically when a shop declines or a paid order is cancelled. Manual refunds start from a payment.
        </span>
      </div>
      {q.error ? <ErrorBox error={q.error} /> : <RefundTable rows={q.data?.data ?? []} onRetry={can('refunds.issue') ? setRetrying : undefined} />}
      {q.data?.meta && q.data.meta.total > q.data.meta.limit && (
        <Button variant="ghost" onClick={() => set('page', (q.data!.meta!.page ?? 1) + 1)}>
          Next page →
        </Button>
      )}
      {retrying && (
        <ActionDialog
          title="Retry this refund"
          confirmText="Send again"
          reason="none"
          description={`${money(retrying.amountCents)} ${retrying.method === 'CARD' ? 'will be sent back to the card again. Check the Flutterwave dashboard first that the earlier attempt did not go through.' : `will be sent to ${retrying.phone ?? 'the paying number'} again. Check the M-Pesa portal first that the earlier attempt did not go through.`}`}
          onConfirm={() => api.post(`/admin/finance/refunds/${retrying.id}/retry`).then(() => qc.invalidateQueries({ queryKey: ['refunds'] }))}
          onClose={() => setRetrying(null)}
        />
      )}
    </>
  );
}

// ---- Withdrawals ------------------------------------------------------------------------------------------
interface Withdrawal {
  id: string;
  amountCents: number;
  phone: string;
  status: string;
  reference: string | null;
  failureReason: string | null;
  requestedAt: string;
  paidAt: string | null;
  owner: { type: string; id: string; name: string };
  walletBalanceCents: number;
}

function Withdrawals() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const { values, set, query } = useListParams(['status'] as const);
  const [deciding, setDeciding] = useState<{ w: Withdrawal; approve: boolean } | null>(null);
  const q = useQuery({
    queryKey: ['withdrawals', query],
    queryFn: ({ signal }) => api.list<Withdrawal>('/admin/finance/withdrawals', query, signal),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <div className="filters">
        <Select
          value={values.status}
          onChange={(v) => set('status', v)}
          placeholder="Any status"
          options={['REQUESTED', 'APPROVED', 'PROCESSING', 'PAID', 'FAILED', 'REJECTED']}
          ariaLabel="Status"
        />
        <span className="muted small">Small withdrawals are paid automatically. Larger ones wait here. Money only goes to the owner's registered phone.</span>
      </div>
      <DataTable
        rows={q.data?.data}
        meta={q.data?.meta}
        loading={q.isFetching}
        error={q.error}
        onRetry={() => q.refetch()}
        onPage={(p) => set('page', p)}
        rowKey={(w) => w.id}
        columns={[
          {
            key: 'owner',
            header: 'Who',
            render: (w) => (
              <>
                {w.owner.name} <span className="muted small">{label(w.owner.type)}</span>
              </>
            ),
          },
          { key: 'amount', header: 'Amount', align: 'right', render: (w) => money(w.amountCents) },
          { key: 'balance', header: 'Wallet balance', align: 'right', render: (w) => money(w.walletBalanceCents) },
          { key: 'phone', header: 'To', render: (w) => w.phone },
          {
            key: 'status',
            header: 'Status',
            render: (w) => (
              <>
                <StatusBadge status={w.status} />
                {w.failureReason && <div className="muted small">{w.failureReason}</div>}
              </>
            ),
          },
          { key: 'when', header: 'Requested', render: (w) => dateTime(w.requestedAt) },
          {
            key: 'decide',
            header: '',
            align: 'right',
            render: (w) =>
              w.status === 'REQUESTED' && can('withdrawals.approve') ? (
                <span className="row-actions">
                  <Button variant="ghost" onClick={() => setDeciding({ w, approve: false })}>
                    Reject
                  </Button>
                  <Button variant="primary" onClick={() => setDeciding({ w, approve: true })}>
                    Approve
                  </Button>
                </span>
              ) : (
                <span className="mono small">{w.reference ?? ''}</span>
              ),
          },
        ]}
      />
      {deciding && (
        <ActionDialog
          title={`${deciding.approve ? 'Approve' : 'Reject'} ${money(deciding.w.amountCents)} for ${deciding.w.owner.name}`}
          danger={!deciding.approve}
          confirmText={deciding.approve ? 'Approve and pay' : 'Reject'}
          reason={deciding.approve ? 'optional' : 'required'}
          reasonLabel={deciding.approve ? 'Note' : 'Reason (sent to them)'}
          onConfirm={(text) =>
            api
              .post(
                `/admin/finance/withdrawals/${deciding.w.id}/${deciding.approve ? 'approve' : 'reject'}`,
                deciding.approve ? (text ? { note: text } : {}) : { reason: text },
              )
              .then(() => qc.invalidateQueries({ queryKey: ['withdrawals'] }))
          }
          onClose={() => setDeciding(null)}
        />
      )}
    </>
  );
}
