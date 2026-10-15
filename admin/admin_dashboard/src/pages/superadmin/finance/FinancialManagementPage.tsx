import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { api } from '../../../api/client';
import { useAuth } from '../../../auth/AuthContext';
import { DataTable } from '../../../components/DataTable';
import { Modal } from '../../../components/Modal';
import { Button, Card, ErrorBox, KeyValues, Loading, PageHeader, SearchInput, Tabs } from '../../../components/ui';
import { count, dateTime, ksh, label } from '../../../lib/format';
import { useListParams } from '../../../lib/useListParams';
import { AdjustmentsTab } from './AdjustmentsTab';
import { PricingTab } from './PricingTab';
import { ExportButtons } from './shared';
import { TransactionsTab } from './TransactionsTab';
import type { AuditRecord, FinanceSummary } from './types';

type Tab = 'overview' | 'transactions' | 'corrections' | 'pricing' | 'audit';

/**
 * Financial Settings & Commission Management (Super Admin): analytics, every paid
 * order's money split, corrections with second-person approval, versioned
 * pricing rules, and the financial audit history.
 */
export function FinancialManagementPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'overview';
  const tabs: [Tab, string][] = [
    ['overview', 'Overview'],
    ['transactions', 'Transactions'],
    ['corrections', 'Corrections'],
    ['pricing', 'Commission & fees'],
    ...(can('finance.audit') ? ([['audit', 'Audit history']] as [Tab, string][]) : []),
  ];
  return (
    <>
      <PageHeader
        title="Financial management"
        subtitle="Commission settings, delivery pricing, every transaction and its corrections. Amounts in Kenyan shillings (KSh). Original records are never changed: corrections are separate, linked entries."
      />
      <Tabs<Tab> tabs={tabs} value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />
      <div className="stack" style={{ marginTop: 16 }}>
        {tab === 'overview' && <OverviewTab onOpen={(t) => setParams({ tab: t }, { replace: true })} />}
        {tab === 'transactions' && <TransactionsTab />}
        {tab === 'corrections' && <AdjustmentsTab />}
        {tab === 'pricing' && <PricingTab canEdit={can('commissions.edit')} />}
        {tab === 'audit' && <AuditTab />}
      </div>
    </>
  );
}

function Stat({ title, value, note, tone }: { title: string; value: string; note?: string; tone?: 'warn' | 'bad' }) {
  return (
    <div className={`stat${tone ? ` stat--${tone}` : ''}`}>
      <div className="stat__label">{title}</div>
      <div className="stat__value">{value}</div>
      {note && <div className="stat__note muted">{note}</div>}
    </div>
  );
}

const dayStart = (d: string) => (d ? new Date(`${d}T00:00:00+03:00`).toISOString() : undefined);
const dayEnd = (d: string) => (d ? new Date(`${d}T23:59:59+03:00`).toISOString() : undefined);

function OverviewTab({ onOpen }: { onOpen: (tab: Tab) => void }) {
  const [range, setRange] = useState({ from: '', to: '', status: '' });
  const query = { from: dayStart(range.from), to: dayEnd(range.to), status: range.status || undefined };
  const q = useQuery({
    queryKey: ['fin-summary', query],
    queryFn: () => api.get<FinanceSummary>('/super-admin/finance/summary', query),
    placeholderData: keepPreviousData,
  });
  const s = q.data;
  return (
    <>
      <div className="filters">
        <label className="inline-field">
          From <input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
        </label>
        <label className="inline-field">
          To <input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
        </label>
        <select aria-label="Order status" value={range.status} onChange={(e) => setRange({ ...range, status: e.target.value })}>
          <option value="">Every order status</option>
          <option value="DELIVERED">Delivered</option>
          <option value="CANCELLED">Cancelled</option>
        </select>
        <span className="muted small">{s ? `${dateTime(s.period.from)} – ${dateTime(s.period.to)}` : 'Last 30 days'}</span>
        <ExportButtons path="/super-admin/finance/summary/export" query={query} />
      </div>
      {q.isLoading && <Loading />}
      {q.error ? <ErrorBox error={q.error} onRetry={() => void q.refetch()} /> : null}
      {s && (
        <>
          <h3>Confirmed income</h3>
          <div className="stats">
            <Stat title="Net AfriCart revenue" value={ksh(s.confirmed.netAfricartRevenueCents)} note="Confirmed only (after delivery)" />
            <Stat
              title="Card fees paid by AfriCart"
              value={ksh(s.confirmed.cardFeesCents ?? 0)}
              note={`Net after card fees: ${ksh(s.confirmed.netAfterCardFeesCents ?? s.confirmed.netAfricartRevenueCents)}`}
            />
            <Stat
              title="Completed order value"
              value={ksh(s.confirmed.completedOrderValueCents)}
              note={`${count(s.confirmed.completedOrders)} delivered orders`}
            />
            <Stat title="Vendor commissions" value={ksh(s.confirmed.vendorCommissionCents)} />
            <Stat
              title="Rider commission (AfriCart share)"
              value={ksh(s.confirmed.riderCommissionCents)}
              note={`Riders earned ${ksh(s.confirmed.riderEarningsCents)}`}
            />
            <Stat title="Delivery revenue" value={ksh(s.confirmed.deliveryFeesCents)} note="Delivery fees on settled orders" />
          </div>
          <h3>Not yet income</h3>
          <div className="stats stats--small">
            <Stat title="Pending revenue (estimate)" value={ksh(s.pending.estimatedRevenueCents)} note={`${count(s.pending.orders)} paid, not delivered`} />
            <Stat
              title="Refunds completed"
              value={ksh(s.refunds.completedCents)}
              note={`${count(s.refunds.completed)} · pending ${ksh(s.refunds.pendingCents)}`}
            />
            <Stat title="Owed to vendors" value={ksh(s.outstanding.vendorSettlementsCents)} note="Outstanding settlements now" />
            <Stat title="Owed to riders" value={ksh(s.outstanding.riderSettlementsCents)} note="Outstanding settlements now" />
            <Stat
              title="Manual adjustments"
              value={count(s.adjustments.completed)}
              note={`Gross ${ksh(s.adjustments.grossCents)} · ${s.adjustments.waitingForApproval} waiting`}
              tone={s.adjustments.waitingForApproval ? 'warn' : undefined}
            />
            <Stat
              title="Failed payments / payouts"
              value={`${count(s.failures.payments)} / ${count(s.failures.payouts)}`}
              note={`${ksh(s.failures.paymentsCents)} / ${ksh(s.failures.payoutsCents)}`}
              tone={s.failures.payouts ? 'bad' : undefined}
            />
          </div>
          <div className="grid-2">
            <Card
              title={`Reconciliation (${s.discrepancies.length})`}
              actions={
                s.adjustments.waitingForApproval > 0 && (
                  <Button onClick={() => onOpen('corrections')}>{s.adjustments.waitingForApproval} waiting for approval</Button>
                )
              }
            >
              {s.discrepancies.length === 0 ? (
                <p className="muted">Everything reconciles: the ledger balances and nothing is stuck.</p>
              ) : (
                <KeyValues
                  rows={s.discrepancies
                    .slice(0, 20)
                    .map((d) => [
                      `${label(d.kind)}${d.orderNumber ? ` · ${d.orderNumber}` : ''}`,
                      `${d.note}${d.amountCents ? ` (${ksh(d.amountCents)})` : ''}`,
                    ])}
                />
              )}
            </Card>
            <Card title="How these figures are calculated">
              <ul className="small">
                {s.rules.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
              <KeyValues
                rows={[
                  ['Service fees', ksh(s.confirmed.serviceFeeCents)],
                  ['Revenue adjustments', ksh(s.confirmed.revenueAdjustmentsCents)],
                  ['Refunds paid by AfriCart after delivery', ksh(s.confirmed.refundsPaidByAfricartCents)],
                ]}
              />
            </Card>
          </div>
        </>
      )}
    </>
  );
}

function AuditTab() {
  const { values, set, query } = useListParams(['from', 'to', 'action', 'q'] as const);
  const [open, setOpen] = useState<AuditRecord | null>(null);
  const apiQuery = { ...query, from: dayStart(values.from), to: dayEnd(values.to), limit: 50 };
  const q = useQuery({
    queryKey: ['fin-audit', apiQuery],
    queryFn: () => api.list<AuditRecord>('/super-admin/finance/audit', apiQuery),
    placeholderData: keepPreviousData,
  });
  const actions = [
    'PRICING_RULES_SCHEDULED',
    'PRICING_RULES_RESTORED',
    'PRICING_RULES_CANCELLED',
    'FINANCE_ADJUSTMENT_REQUESTED',
    'FINANCE_ADJUSTMENT_APPROVED',
    'FINANCE_ADJUSTMENT_REJECTED',
    'FINANCE_ADJUSTMENT_COMPLETED',
    'FINANCE_ADJUSTMENT_FAILED',
    'FINANCE_ADJUSTMENT_CANCELLED',
    'FINANCE_EXPORTED',
    'REFUND_ISSUED',
    'REFUND_RETRIED',
    'WITHDRAWAL_APPROVED',
    'WITHDRAWAL_REJECTED',
  ];
  return (
    <>
      <div className="filters">
        <label className="inline-field">
          From <input type="date" value={values.from} onChange={(e) => set('from', e.target.value)} />
        </label>
        <label className="inline-field">
          To <input type="date" value={values.to} onChange={(e) => set('to', e.target.value)} />
        </label>
        <select aria-label="Action" value={values.action} onChange={(e) => set('action', e.target.value)}>
          <option value="">Every financial action</option>
          {actions.map((a) => (
            <option key={a} value={a}>
              {label(a)}
            </option>
          ))}
        </select>
        <SearchInput value={values.q} onChange={(v) => set('q', v)} placeholder="Who, what or why" />
        <ExportButtons path="/super-admin/finance/audit/export" query={{ ...apiQuery, page: undefined, limit: undefined }} />
      </div>
      <p className="muted small">The audit log is append-only and hash-chained: records cannot be edited or deleted from the dashboard.</p>
      <DataTable<AuditRecord>
        rows={q.data?.data}
        meta={q.data?.meta}
        loading={q.isLoading}
        error={q.error}
        onRetry={() => void q.refetch()}
        onPage={(p) => set('page', p)}
        rowKey={(a) => String(a.id)}
        onRowClick={(a) => setOpen(a)}
        empty="No financial actions in this period."
        columns={[
          { key: 'at', header: 'When', render: (a) => dateTime(a.at) },
          { key: 'who', header: 'Who', render: (a) => `${a.actor.name} (${label(a.actor.role)})` },
          { key: 'action', header: 'Action', render: (a) => label(a.action) },
          { key: 'target', header: 'What', render: (a) => a.target.label ?? a.target.id ?? '—' },
          { key: 'reason', header: 'Reason', render: (a) => a.reason ?? '—' },
        ]}
      />
      {open && (
        <Modal title={label(open.action)} onClose={() => setOpen(null)}>
          <KeyValues
            rows={[
              ['When', dateTime(open.at)],
              ['Who', `${open.actor.name} (${label(open.actor.role)})`],
              ['What', `${label(open.target.type)} ${open.target.label ?? open.target.id ?? ''}`],
              ['Reason', open.reason ?? '—'],
              ['From address', open.ip ?? '—'],
              ['Request', open.requestId ?? '—'],
            ]}
          />
          <h3>Before</h3>
          <pre className="json">{JSON.stringify(open.previous, null, 2)}</pre>
          <h3>After</h3>
          <pre className="json">{JSON.stringify(open.next, null, 2)}</pre>
        </Modal>
      )}
    </>
  );
}
