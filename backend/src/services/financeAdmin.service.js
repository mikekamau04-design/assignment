'use strict';

/**
 * Finance section of the admin dashboard (Section 24): payments, the ledger,
 * refunds, withdrawals and a summary. Every change is audited; exports too,
 * because a ledger export is a sensitive data extract.
 */

const db = require('../config/database');
const ledger = require('./ledger.service');
const audit = require('./audit.service');
const notifications = require('./notification.service');
const payment = require('./payment.service');
const wallets = require('./wallet.service');
const AppError = require('../utils/AppError');
const { maskPhone } = require('../utils/phone');
const { csvCell } = require('../utils/csv');

const meta = (rows, page, limit) => ({ page, limit, total: rows[0] ? Number(rows[0].total) : 0 });

// -----------------------------------------------------------------------------
// Summary
// -----------------------------------------------------------------------------

async function summary({ from, to }) {
  const range = [from ?? null, to ?? null];
  const { rows: system } = await db.query(
    `SELECT owner_type::text AS type, balance_cents FROM wallets WHERE owner_id IS NULL ORDER BY owner_type`,
  );
  const { rows: owed } = await db.query(
    `SELECT owner_type::text AS type, coalesce(sum(balance_cents), 0) AS cents, count(*) AS wallets
       FROM wallets WHERE owner_type IN ('VENDOR', 'RIDER') GROUP BY owner_type`,
  );
  const { rows: income } = await db.query(
    `SELECT kind::text AS kind, coalesce(sum(amount_cents), 0) AS cents, count(*) AS n
       FROM commissions
      WHERE ($1::timestamptz IS NULL OR created_at >= $1) AND ($2::timestamptz IS NULL OR created_at < $2)
      GROUP BY kind`,
    range,
  );
  const { rows: paid } = await db.query(
    `SELECT coalesce(sum(amount_cents), 0) AS cents, count(*) AS n,
            coalesce(sum(amount_cents) FILTER (WHERE method = 'CARD'), 0) AS card_cents,
            count(*) FILTER (WHERE method = 'CARD') AS card_n,
            coalesce(sum(fee_cents) FILTER (WHERE method = 'CARD'), 0) AS card_fees
       FROM payments
      WHERE status IN ('SUCCESSFUL', 'PARTIALLY_REFUNDED', 'REFUNDED')
        AND ($1::timestamptz IS NULL OR confirmed_at >= $1) AND ($2::timestamptz IS NULL OR confirmed_at < $2)`,
    range,
  );
  const { rows: open } = await db.query(
    `SELECT (SELECT count(*) FROM refunds WHERE status IN ('PENDING', 'PROCESSING')) AS refunds_open,
            (SELECT count(*) FROM refunds WHERE status = 'FAILED') AS refunds_failed,
            (SELECT count(*) FROM withdrawals WHERE status = 'REQUESTED') AS withdrawals_to_approve,
            (SELECT count(*) FROM withdrawals WHERE status IN ('APPROVED', 'PROCESSING')) AS withdrawals_in_progress,
            (SELECT count(*) FROM payments WHERE status = 'INITIATED') AS payments_waiting`,
  );
  return {
    range: { from: from ?? null, to: to ?? null },
    customerPayments: {
      cents: paid[0].cents,
      count: paid[0].n,
      byMethod: {
        MPESA: { cents: paid[0].cents - paid[0].card_cents, count: paid[0].n - paid[0].card_n },
        CARD: { cents: paid[0].card_cents, count: paid[0].card_n },
      },
      // AfriCart bears card fees (the customer pays the same total either way).
      cardFeesCents: paid[0].card_fees,
    },
    platformIncome: Object.fromEntries(income.map((r) => [r.kind, { cents: r.cents, count: r.n }])),
    owedTo: Object.fromEntries(owed.map((r) => [r.type, { cents: r.cents, wallets: r.wallets }])),
    systemAccounts: Object.fromEntries(system.map((r) => [r.type, r.balance_cents])),
    attention: {
      refundsOpen: open[0].refunds_open,
      refundsFailed: open[0].refunds_failed,
      withdrawalsToApprove: open[0].withdrawals_to_approve,
      withdrawalsInProgress: open[0].withdrawals_in_progress,
      paymentsWaiting: open[0].payments_waiting,
    },
  };
}

// -----------------------------------------------------------------------------
// Ledger
// -----------------------------------------------------------------------------

const TX_FILTER = `
  WHERE ($1::ledger_entry_type IS NULL OR t.type = $1)
    AND ($2::wallet_owner_type IS NULL OR w.owner_type = $2)
    AND ($3::uuid IS NULL OR w.owner_id = $3)
    AND ($4::text IS NULL OR o.order_number = $4 OR t.reference = $4)
    AND ($5::timestamptz IS NULL OR t.created_at >= $5)
    AND ($6::timestamptz IS NULL OR t.created_at < $6)`;
const txParams = (f) => [
  f.type ?? null,
  f.walletType ?? null,
  f.ownerId ?? null,
  f.q ?? null,
  f.from ?? null,
  f.to ?? null,
];

const TX_SELECT = `
  SELECT t.id, t.journal_id, t.line_no, t.direction, t.amount_cents, t.type, t.reference, t.description, t.created_at,
         w.owner_type, w.owner_id, u.full_name AS owner_name, o.order_number
    FROM transactions t
    JOIN wallets w ON w.id = t.wallet_id
    LEFT JOIN users u ON u.id = w.owner_id
    LEFT JOIN orders o ON o.id = t.order_id`;

function txView(t) {
  return {
    id: t.id,
    journalId: t.journal_id,
    line: t.line_no,
    wallet: { type: t.owner_type, ownerId: t.owner_id, ownerName: t.owner_name },
    direction: t.direction,
    amountCents: t.amount_cents,
    type: t.type,
    reference: t.reference,
    description: t.description,
    orderNumber: t.order_number,
    createdAt: t.created_at,
  };
}

async function transactions(f) {
  const { page, limit } = f;
  const { rows } = await db.query(
    `SELECT x.*, count(*) OVER () AS total FROM (${TX_SELECT} ${TX_FILTER}) x
      ORDER BY x.created_at DESC, x.journal_id, x.line_no LIMIT $7 OFFSET $8`,
    [...txParams(f), limit, (page - 1) * limit],
  );
  return { items: rows.map(txView), meta: meta(rows, page, limit) };
}

const EXPORT_LIMIT = 50_000;

/** CSV of the filtered ledger. Audited (who exported what, and when). */
async function exportTransactions(f, auth, ctx) {
  const { rows } = await db.query(
    `SELECT * FROM (${TX_SELECT} ${TX_FILTER}) x ORDER BY x.created_at, x.journal_id, x.line_no LIMIT ${EXPORT_LIMIT + 1}`,
    txParams(f),
  );
  if (rows.length > EXPORT_LIMIT) {
    throw new AppError('VALIDATION_ERROR', `More than ${EXPORT_LIMIT} rows match. Narrow the date range.`);
  }
  const header = [
    'created_at',
    'journal_id',
    'line',
    'wallet_type',
    'wallet_owner',
    'direction',
    'amount_kes',
    'type',
    'reference',
    'order_number',
    'description',
  ];
  const lines = rows.map((t) =>
    [
      t.created_at,
      t.journal_id,
      t.line_no,
      t.owner_type,
      t.owner_name,
      t.direction,
      (t.amount_cents / 100).toFixed(2),
      t.type,
      t.reference,
      t.order_number,
      t.description,
    ]
      .map(csvCell)
      .join(','),
  );
  await db.withTransaction(async (c) =>
    audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'TRANSACTIONS_EXPORTED',
      targetType: 'LEDGER',
      targetLabel: `${rows.length} rows`,
      next: { filters: { ...f, page: undefined, limit: undefined }, rows: rows.length },
      ctx,
    }),
  );
  return `${[header.join(','), ...lines].join('\r\n')}\r\n`;
}

// -----------------------------------------------------------------------------
// Payments and refunds
// -----------------------------------------------------------------------------

function adminPaymentView(p) {
  return {
    ...payment.view(p),
    feeCents: p.fee_cents ?? null,
    orderNumber: p.order_number,
    provider: p.provider,
    receipt: p.provider_receipt,
    resultCode: p.provider_result_code,
    refundedCents: p.refunded_cents ?? 0,
    lastCheckedAt: p.last_checked_at,
    createdAt: p.created_at,
  };
}

async function payments({ status, q, from, to, page, limit }) {
  const { rows } = await db.query(
    `SELECT p.*, o.order_number,
            (SELECT coalesce(sum(amount_cents), 0) FROM refunds r WHERE r.payment_id = p.id AND r.status = 'COMPLETED') AS refunded_cents,
            count(*) OVER () AS total
       FROM payments p JOIN orders o ON o.id = p.order_id
      WHERE ($1::payment_status IS NULL OR p.status = $1)
        AND ($2::text IS NULL OR o.order_number = $2 OR p.provider_receipt = $2)
        AND ($3::timestamptz IS NULL OR p.created_at >= $3) AND ($4::timestamptz IS NULL OR p.created_at < $4)
      ORDER BY p.created_at DESC LIMIT $5 OFFSET $6`,
    [status ?? null, q ?? null, from ?? null, to ?? null, limit, (page - 1) * limit],
  );
  return { items: rows.map(adminPaymentView), meta: meta(rows, page, limit) };
}

async function paymentDetail(paymentId) {
  const { rows } = await db.query(
    `SELECT p.*, o.order_number,
            (SELECT coalesce(sum(amount_cents), 0) FROM refunds r WHERE r.payment_id = p.id AND r.status = 'COMPLETED') AS refunded_cents
       FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.id = $1`,
    [paymentId],
  );
  if (!rows.length) throw new AppError('NOT_FOUND', 'Payment not found.');
  const p = rows[0];
  // Callback bodies contain the payer's phone number: only their outcome is shown.
  const { rows: callbacks } = await db.query(
    `SELECT id, received_at, processed_at, processing_error, payload #>> '{Body,stkCallback,ResultCode}' AS result_code,
            payload #>> '{Body,stkCallback,ResultDesc}' AS result_desc
       FROM payment_callbacks WHERE provider_request_id = $1 ORDER BY id`,
    [p.provider_request_id],
  );
  const { rows: refunds } = await db.query('SELECT * FROM refunds WHERE payment_id = $1 ORDER BY created_at', [
    paymentId,
  ]);
  return {
    ...adminPaymentView(p),
    callbacks: callbacks.map((c) => ({
      id: c.id,
      receivedAt: c.received_at,
      resultCode: c.result_code,
      resultDesc: c.result_desc,
      processingError: c.processing_error,
    })),
    refunds: refunds.map(refundView),
  };
}

/** Asks M-Pesa for the latest state of a payment that is still waiting. */
async function reconcilePayment(paymentId) {
  await payment.reconcileOne(paymentId);
  return paymentDetail(paymentId);
}

function refundView(r) {
  return {
    id: r.id,
    paymentId: r.payment_id,
    orderNumber: r.order_number,
    orderVendorId: r.order_vendor_id,
    kind: r.kind,
    amountCents: r.amount_cents,
    reason: r.reason,
    status: r.status,
    method: r.method ?? 'MPESA',
    phone: r.phone_e164 ? maskPhone(r.phone_e164) : null,
    reference: r.provider_reference,
    failureReason: r.failure_reason,
    initiatedBy: r.initiated_by,
    createdAt: r.created_at,
    completedAt: r.completed_at,
  };
}

async function refunds({ status, page, limit }) {
  const { rows } = await db.query(
    `SELECT r.*, o.order_number, count(*) OVER () AS total
       FROM refunds r JOIN payments p ON p.id = r.payment_id JOIN orders o ON o.id = p.order_id
      WHERE ($1::refund_status IS NULL OR r.status = $1)
      ORDER BY r.created_at DESC LIMIT $2 OFFSET $3`,
    [status ?? null, limit, (page - 1) * limit],
  );
  return { items: rows.map(refundView), meta: meta(rows, page, limit) };
}

/** What this order still holds in escrow (paid in, minus settled and refunded). */
async function orderEscrowCents(c, orderId) {
  const escrow = await ledger.systemWallet(c, 'ORDER_ESCROW');
  const { rows } = await c.query(
    `SELECT coalesce(sum(CASE direction WHEN 'CREDIT' THEN amount_cents ELSE -amount_cents END), 0) AS cents
       FROM transactions WHERE wallet_id = $1 AND order_id = $2`,
    [escrow, orderId],
  );
  return { escrow, cents: rows[0].cents };
}

const ACTIVE_ORDER = [
  'PAYMENT_CONFIRMED',
  'ORDER_CONFIRMED',
  'VENDOR_PREPARING',
  'READY_FOR_PICKUP',
  'RIDER_ASSIGNED',
  'RIDER_GOING_TO_VENDOR',
  'PICKING_UP',
  'ALL_ITEMS_COLLECTED',
  'OUT_FOR_DELIVERY',
];

/**
 * A refund decided by an admin (e.g. a failed delivery or a complaint).
 * Funded from the order's escrow while the order was never settled; after
 * settlement the platform pays it from its revenue (vendor and rider earnings
 * already credited are not clawed back automatically).
 */
async function issueRefund(auth, input, ctx) {
  return db.withTransaction((c) => issueRefundIn(c, auth, input, ctx));
}

/** The same, inside the caller's transaction (used by approved finance corrections). */
async function issueRefundIn(c, auth, { paymentId, amountCents, reason }, ctx) {
  if (amountCents % 100 !== 0) throw new AppError('INVALID_AMOUNT', 'Refunds are paid in whole shillings.');
  const { rows } = await c.query(
    `SELECT p.*, o.status AS order_status, o.settled_at, o.order_number, o.customer_id
       FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.id = $1 FOR UPDATE OF p`,
    [paymentId],
  );
  const p = rows[0];
  if (!p) throw new AppError('NOT_FOUND', 'Payment not found.');
  if (!['SUCCESSFUL', 'PARTIALLY_REFUNDED'].includes(p.status)) {
    throw new AppError('INVALID_STATE', `A ${p.status} payment cannot be refunded.`);
  }
  if (ACTIVE_ORDER.includes(p.order_status)) {
    throw new AppError(
      'INVALID_STATE',
      'This order is still in progress. Cancel it (or the shop part) instead; the refund then happens automatically.',
    );
  }
  const { rows: used } = await c.query(
    `SELECT coalesce(sum(amount_cents), 0) AS cents FROM refunds WHERE payment_id = $1 AND status <> 'FAILED'`,
    [paymentId],
  );
  if (amountCents > p.amount_cents - used[0].cents) {
    throw new AppError(
      'REFUND_TOO_LARGE',
      `At most KES ${(p.amount_cents - used[0].cents) / 100} can still be refunded.`,
    );
  }

  let source;
  if (p.settled_at) source = await ledger.systemWallet(c, 'PLATFORM_REVENUE');
  else {
    const held = await orderEscrowCents(c, p.order_id);
    if (amountCents > held.cents) {
      throw new AppError('REFUND_TOO_LARGE', `Only KES ${held.cents / 100} of this order is still held.`);
    }
    source = held.escrow;
  }

  const { rows: created } = await c.query(
    `INSERT INTO refunds (payment_id, amount_cents, reason, status, kind, phone_e164, initiated_by)
     VALUES ($1, $2, $3, 'PENDING', 'MANUAL', $4, $5) RETURNING *`,
    [paymentId, amountCents, reason, p.phone_e164, auth.userId],
  );
  await ledger.postJournal(
    c,
    [
      ledger.debit(source, amountCents, 'REFUND', { description: reason }),
      ledger.credit(await ledger.systemWallet(c, 'CUSTOMER_REFUNDS'), amountCents, 'REFUND'),
    ],
    {
      reference: `REFUND-${p.order_number}`,
      orderId: p.order_id,
      paymentId,
      refundId: created[0].id,
      createdBy: auth.userId,
    },
  );
  await notifications.notifyUser(c, p.customer_id, {
    app: 'CUSTOMER',
    type: 'REFUND_STARTED',
    title: 'Refund on its way',
    body:
      p.method === 'CARD'
        ? `KES ${amountCents / 100} for order ${p.order_number} will be sent back to your card. Banks usually show it within 5 to 10 working days.`
        : `KES ${amountCents / 100} for order ${p.order_number} will be sent to your M-Pesa shortly.`,
    data: { orderId: p.order_id },
  });
  await audit.record(c, {
    actor: await audit.actorFromAuth(c, auth),
    action: 'REFUND_ISSUED',
    targetType: 'PAYMENT',
    targetId: paymentId,
    targetLabel: p.order_number,
    next: { refundId: created[0].id, amountCents, fundedFrom: p.settled_at ? 'PLATFORM_REVENUE' : 'ORDER_ESCROW' },
    reason,
    ctx,
  });
  return refundView({ ...created[0], order_number: p.order_number });
}

/** A refund whose payout failed is sent again. */
async function retryRefund(refundId, auth, ctx) {
  return db.withTransaction(async (c) => {
    const { rows } = await c.query(
      `UPDATE refunds SET status = 'PENDING', failure_reason = NULL WHERE id = $1 AND status = 'FAILED' RETURNING *`,
      [refundId],
    );
    if (!rows.length) throw new AppError('INVALID_STATE', 'Only a failed refund can be retried.');
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'REFUND_RETRIED',
      targetType: 'REFUND',
      targetId: refundId,
      previous: { status: 'FAILED' },
      next: { status: 'PENDING' },
      ctx,
    });
    return refundView(rows[0]);
  });
}

// -----------------------------------------------------------------------------
// Withdrawals
// -----------------------------------------------------------------------------

async function withdrawals({ status, page, limit }) {
  const { rows } = await db.query(
    `SELECT w.*, wa.owner_type, wa.owner_id, u.full_name AS owner_name, wa.balance_cents, count(*) OVER () AS total
       FROM withdrawals w JOIN wallets wa ON wa.id = w.wallet_id JOIN users u ON u.id = wa.owner_id
      WHERE ($1::withdrawal_status IS NULL OR w.status = $1)
      ORDER BY (w.status = 'REQUESTED') DESC, w.created_at DESC LIMIT $2 OFFSET $3`,
    [status ?? null, limit, (page - 1) * limit],
  );
  return {
    items: rows.map((w) => ({
      ...wallets.withdrawalView(w),
      owner: { type: w.owner_type, id: w.owner_id, name: w.owner_name },
      walletBalanceCents: w.balance_cents,
      approvedBy: w.approved_by,
    })),
    meta: meta(rows, page, limit),
  };
}

module.exports = {
  issueRefundIn,
  summary,
  transactions,
  exportTransactions,
  payments,
  paymentDetail,
  reconcilePayment,
  refunds,
  issueRefund,
  retryRefund,
  withdrawals,
  approveWithdrawal: wallets.approve,
  rejectWithdrawal: wallets.reject,
  csvCell,
};
