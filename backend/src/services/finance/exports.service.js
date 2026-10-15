'use strict';

/**
 * Finance exports (CSV and PDF): transactions, the financial summary and the
 * financial audit history. Every export is itself audited (who, what, filters,
 * how many rows). Exports never contain customer phone numbers, emails,
 * payment credentials or secrets.
 */

const db = require('../../config/database');
const audit = require('../audit.service');
const tx = require('./transactions.service');
const { renderPdf, ksh } = require('../../utils/pdf');
const { csvCell } = require('../../utils/csv');

const eat = (d) =>
  d
    ? new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Nairobi' }).format(
        new Date(d),
      )
    : '';
const pct = (bps) => `${(bps / 100).toLocaleString('en-KE', { maximumFractionDigits: 2 })}%`;
/** 'FINANCE_ADJUSTMENT_APPROVED' -> 'Finance adjustment approved' */
const humanize = (code) => {
  const s = String(code ?? '')
    .toLowerCase()
    .replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/**
 * A change record in words: {"proposed":{"balanceCents":-787000},"differenceCents":-900000}
 * -> "Proposed balance: -KSh 7,870 · Difference: -KSh 9,000". Amounts in cents become KSh.
 */
function plain(value, prefix = '') {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'object') return `${prefix}${value}`;
  const words = (k) =>
    k
      .replace(/(Cents|Bps)$/, '')
      .replace(/([A-Z])/g, ' $1')
      .toLowerCase();
  const parts = [];
  for (const [k, v] of Object.entries(value)) {
    if (v === null || v === undefined || k === 'checks' || k === 'requestHash' || k === 'stateKey' || k === 'input')
      continue;
    const name = `${prefix}${words(k)}`.trim();
    if (typeof v === 'number' && k.endsWith('Cents')) parts.push(`${name}: ${v < 0 ? '-' : ''}${ksh(Math.abs(v))}`);
    else if (typeof v === 'number' && k.endsWith('Bps')) parts.push(`${name} rate: ${pct(v)}`);
    else if (typeof v === 'object' && !Array.isArray(v)) {
      const inner = plain(v, `${name} `);
      if (inner) parts.push(inner);
    } else if (Array.isArray(v)) parts.push(`${name}: ${v.length} item${v.length === 1 ? '' : 's'}`);
    else parts.push(`${name}: ${v}`);
  }
  return parts.map((x) => x.charAt(0).toUpperCase() + x.slice(1)).join(' · ');
}

const csv = (header, rows) => `${[header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;

function describeFilters(f) {
  const parts = Object.entries(f)
    .filter(
      ([k, v]) =>
        v !== undefined && v !== null && v !== '' && !['page', 'limit', 'format', 'sort', 'direction'].includes(k),
    )
    .map(([k, v]) => `${k}: ${v instanceof Date ? eat(v) : v}`);
  return parts.length ? parts.join(' · ') : 'none';
}

async function recordExport(auth, what, format, f, rows, ctx) {
  await db.withTransaction(async (c) =>
    audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'FINANCE_EXPORTED',
      targetType: 'FINANCE_REPORT',
      targetLabel: `${what} (${format.toUpperCase()}, ${rows} rows)`,
      next: { report: what, format, rows, filters: { ...f, page: undefined, limit: undefined } },
      ctx,
    }),
  );
}

async function exporter(auth) {
  const { rows } = await db.query('SELECT full_name FROM users WHERE id = $1', [auth.userId]);
  return rows[0] ? rows[0].full_name : 'an admin';
}

// ---- Transactions -----------------------------------------------------------------------------
async function transactions(auth, f, format, ctx) {
  const items = await tx.all(f);
  await recordExport(auth, 'Financial transactions', format, f, items.length, ctx);
  if (format === 'csv') {
    const header = [
      'transaction_id',
      'order',
      'customer',
      'shops',
      'rider',
      'placed_at',
      'subtotal_kes',
      'discount_kes',
      'delivery_fee_kes',
      'service_fee_kes',
      'total_kes',
      'vendor_commission_rate',
      'vendor_commission_kes',
      'africart_delivery_share_rate',
      'africart_delivery_share_kes',
      'vendor_payable_kes',
      'rider_payable_kes',
      'africart_revenue_kes',
      'revenue_status',
      'payment_method',
      'payment_reference',
      'payment_status',
      'order_status',
      'refund_status',
      'refunded_kes',
      'pricing_version',
      'corrections',
      'last_modified_at',
      'last_modified_by',
    ];
    const k = (c) => (c / 100).toFixed(2);
    return {
      body: csv(
        header,
        items.map((t) => [
          t.transactionId,
          t.orderNumber,
          t.customer.name,
          t.shops.map((s) => `${s.name}${s.county ? ` (${s.county})` : ''}`).join('; '),
          t.rider?.name ?? '',
          new Date(t.placedAt).toISOString(),
          k(t.subtotalCents),
          k(t.discountCents),
          k(t.deliveryFeeCents),
          k(t.serviceFeeCents),
          k(t.totalCents),
          pct(t.vendorCommission.rateBps),
          k(t.vendorCommission.amountCents),
          pct(t.riderCommission.africartShareBps),
          k(t.riderCommission.amountCents),
          k(t.vendorPayableCents),
          k(t.riderPayableCents),
          k(t.africartRevenueCents),
          t.revenueStatus,
          t.payment.method,
          t.payment.reference ?? '',
          t.payment.status,
          t.orderStatus,
          t.refundStatus,
          k(t.refundedCents),
          t.pricingVersion ?? '',
          t.adjustments,
          new Date(t.lastModifiedAt).toISOString(),
          t.lastModifiedBy ?? '',
        ]),
      ),
      type: 'text/csv; charset=utf-8',
      name: 'africart-transactions.csv',
    };
  }
  const sum = (key) => items.reduce((n, t) => n + key(t), 0);
  return {
    body: renderPdf({
      title: 'Financial transactions',
      subtitle: `${items.length} transaction${items.length === 1 ? '' : 's'}${f.from ? ` from ${eat(f.from)}` : ''}${f.to ? ` to ${eat(f.to)}` : ''}`,
      meta: [`Exported by ${await exporter(auth)} on ${eat(new Date())} (EAT)`, `Filters: ${describeFilters(f)}`],
      blocks: [
        {
          type: 'kv',
          rows: [
            ['Order value', ksh(sum((t) => t.totalCents))],
            ['Vendor commission', ksh(sum((t) => t.vendorCommission.amountCents))],
            ["AfriCart's share of delivery fees", ksh(sum((t) => t.riderCommission.amountCents))],
            ['AfriCart revenue (confirmed + pending)', ksh(sum((t) => t.africartRevenueCents))],
            [
              'AfriCart revenue (confirmed only)',
              ksh(sum((t) => (t.revenueStatus === 'CONFIRMED' ? t.africartRevenueCents : 0))),
            ],
          ],
        },
        {
          type: 'table',
          columns: [
            { header: 'Order', weight: 1.25 },
            { header: 'Date (EAT)', weight: 1.2 },
            { header: 'Shops', weight: 1.9 },
            { header: 'Rider', weight: 1.1 },
            { header: 'Total', align: 'right' },
            { header: 'Delivery', align: 'right', weight: 0.8 },
            { header: 'Commission', align: 'right' },
            { header: 'Vendor gets', align: 'right' },
            { header: 'Rider gets', align: 'right', weight: 0.8 },
            { header: 'AfriCart', align: 'right' },
            { header: 'Payment', weight: 1.2 },
            { header: 'Refund', weight: 0.7 },
          ],
          rows: items.map((t) => [
            t.orderNumber,
            eat(t.placedAt),
            t.shops.map((s) => s.name).join(', '),
            t.rider?.name ?? '-',
            ksh(t.totalCents),
            ksh(t.deliveryFeeCents),
            `${ksh(t.vendorCommission.amountCents)} (${pct(t.vendorCommission.rateBps)})`,
            ksh(t.vendorPayableCents),
            ksh(t.riderPayableCents),
            `${ksh(t.africartRevenueCents)}${t.revenueStatus === 'PENDING' ? '*' : ''}`,
            `${t.payment.method} ${t.payment.reference ?? t.payment.status}`,
            t.refundStatus === 'NONE' ? '-' : t.refundStatus,
          ]),
          empty: 'No transactions match these filters.',
        },
        {
          type: 'paragraph',
          text: '* Pending: the order is paid but not delivered yet, so this revenue is not confirmed.',
        },
      ],
    }),
    type: 'application/pdf',
    name: 'africart-transactions.pdf',
  };
}

// ---- Summary ------------------------------------------------------------------------------------
async function summary(auth, f, format, ctx) {
  const s = await tx.summary(f);
  await recordExport(auth, 'Financial summary', format, f, 1, ctx);
  const facts = [
    ['Completed orders', String(s.confirmed.completedOrders)],
    ['Completed order value', ksh(s.confirmed.completedOrderValueCents)],
    ['Vendor commissions (confirmed)', ksh(s.confirmed.vendorCommissionCents)],
    ["Rider commission: AfriCart's share of delivery fees", ksh(s.confirmed.riderCommissionCents)],
    ['Delivery fees (settled orders)', ksh(s.confirmed.deliveryFeesCents)],
    ['Service fees', ksh(s.confirmed.serviceFeeCents)],
    ['Revenue adjustments', ksh(s.confirmed.revenueAdjustmentsCents)],
    ['Refunds paid by AfriCart after delivery', ksh(s.confirmed.refundsPaidByAfricartCents)],
    ['Net AfriCart revenue (confirmed)', ksh(s.confirmed.netAfricartRevenueCents)],
    ['Promo codes paid by AfriCart', ksh(s.confirmed.promoDiscountsPaidByAfricartCents)],
    ['Card fees paid by AfriCart', ksh(s.confirmed.cardFeesCents)],
    ['Net after card fees', ksh(s.confirmed.netAfterCardFeesCents)],
    [
      'Pending revenue (estimate, paid not delivered)',
      `${ksh(s.pending.estimatedRevenueCents)} (${s.pending.orders} orders)`,
    ],
    ['Refunds completed', `${ksh(s.refunds.completedCents)} (${s.refunds.completed})`],
    ['Refunds pending', `${ksh(s.refunds.pendingCents)} (${s.refunds.pending})`],
    ['Outstanding vendor settlements (now)', ksh(s.outstanding.vendorSettlementsCents)],
    ['Outstanding rider settlements (now)', ksh(s.outstanding.riderSettlementsCents)],
    ['Manual adjustments completed', `${s.adjustments.completed} (gross ${ksh(s.adjustments.grossCents)})`],
    ['Waiting for approval', String(s.adjustments.waitingForApproval)],
    ['Failed payments', `${s.failures.payments} (${ksh(s.failures.paymentsCents)})`],
    ['Failed payouts', `${s.failures.payouts} (${ksh(s.failures.payoutsCents)})`],
  ];
  if (format === 'csv') {
    return {
      body: csv(
        ['measure', 'value'],
        [...facts, ...s.discrepancies.map((d) => [`Discrepancy: ${d.kind}`, `${d.orderNumber ?? ''} ${d.note}`])],
      ),
      type: 'text/csv; charset=utf-8',
      name: 'africart-financial-summary.csv',
    };
  }
  return {
    body: renderPdf({
      title: 'Financial summary',
      subtitle: `${eat(f.from)} to ${eat(f.to)}`,
      meta: [`Exported by ${await exporter(auth)} on ${eat(new Date())} (EAT)`, `Filters: ${describeFilters(f)}`],
      blocks: [
        { type: 'heading', text: 'Figures' },
        { type: 'kv', rows: facts },
        { type: 'heading', text: 'Discrepancies to look at' },
        {
          type: 'table',
          columns: [
            { header: 'Kind', weight: 1.2 },
            { header: 'Order' },
            { header: 'Amount', align: 'right' },
            { header: 'What is wrong', weight: 3 },
          ],
          rows: s.discrepancies.map((d) => [d.kind, d.orderNumber ?? '-', ksh(d.amountCents), d.note]),
          empty: 'Nothing to reconcile.',
        },
        { type: 'heading', text: 'How these figures are calculated' },
        ...s.rules.map((r) => ({ type: 'paragraph', text: `• ${r}` })),
      ],
    }),
    type: 'application/pdf',
    name: 'africart-financial-summary.pdf',
  };
}

// ---- Audit history ----------------------------------------------------------------------------
async function auditHistory(auth, f, format, ctx) {
  const { items } = await tx.auditHistory(f, 20_000);
  await recordExport(auth, 'Financial audit history', format, f, items.length, ctx);
  const summarise = (v) => plain(v).slice(0, 400);
  if (format === 'csv') {
    return {
      body: csv(
        ['at', 'actor', 'role', 'action', 'target_type', 'target', 'reason', 'previous', 'new', 'ip', 'request_id'],
        items.map((a) => [
          new Date(a.at).toISOString(),
          a.actor.name,
          a.actor.role,
          a.action,
          a.target.type,
          a.target.label ?? a.target.id,
          a.reason ?? '',
          JSON.stringify(a.previous ?? null),
          JSON.stringify(a.next ?? null),
          a.ip ?? '',
          a.requestId ?? '',
        ]),
      ),
      type: 'text/csv; charset=utf-8',
      name: 'africart-financial-audit.csv',
    };
  }
  return {
    body: renderPdf({
      title: 'Financial audit history',
      subtitle: `${items.length} record${items.length === 1 ? '' : 's'}`,
      meta: [`Exported by ${await exporter(auth)} on ${eat(new Date())} (EAT)`, `Filters: ${describeFilters(f)}`],
      blocks: [
        {
          type: 'table',
          columns: [
            { header: 'When (EAT)', weight: 1.1 },
            { header: 'Who', weight: 1.1 },
            { header: 'Action', weight: 1.8 },
            { header: 'What', weight: 1.7 },
            { header: 'Reason', weight: 2 },
            { header: 'Change', weight: 3 },
          ],
          rows: items.map((a) => [
            eat(a.at),
            a.actor.name,
            humanize(a.action),
            a.target.label ?? a.target.id ?? '',
            a.reason ?? '',
            summarise(a.next),
          ]),
          empty: 'No financial actions match these filters.',
        },
      ],
    }),
    type: 'application/pdf',
    name: 'africart-financial-audit.pdf',
  };
}

module.exports = { transactions, summary, auditHistory, eat };
