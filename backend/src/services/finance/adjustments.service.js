'use strict';

/**
 * Transaction corrections and wallet adjustments (Super Admin).
 *
 * Rules that hold for every kind:
 *   - The original records are never changed. A correction posts NEW, balanced
 *     ledger journals linked to the request (transactions.adjustment_id); the
 *     ledger itself is append-only.
 *   - A request records the original value, the proposed value, the difference
 *     and the resulting balances. Its history cannot be rewritten (database
 *     trigger): only the decision and outcome are added, once.
 *   - High-risk requests (at or above finance.approval_threshold_cents, a wallet
 *     going below zero, reversing ledger entries) wait for a SECOND Super Admin.
 *     Nobody approves their own request (database check).
 *   - Applying re-reads the current state under row locks. If anything changed
 *     since the request, it is not applied (STALE_ADJUSTMENT).
 *   - Requests are idempotent: the same Idempotency-Key returns the same request.
 *   - Only one open request per thing being corrected (database unique index).
 *   - After every correction the ledger is checked: each touched wallet equals the
 *     sum of its entries, and all wallets together sum to zero.
 *   - Real money is never marked as moved by a correction. A customer refund goes
 *     through the normal refund flow (M-Pesa confirms it); a payment discrepancy
 *     is checked with M-Pesa and recorded, never overwritten by hand.
 */

const crypto = require('node:crypto');
const { z } = require('zod');
const db = require('../../config/database');
const ledger = require('../ledger.service');
const audit = require('../audit.service');
const settings = require('../settings.service');
const AppError = require('../../utils/AppError');

const { debit, credit } = ledger;
const kes = (cents) => `KSh ${(cents / 100).toLocaleString('en-KE', { maximumFractionDigits: 2 })}`;

// Journals made only of internal bookings (never a real payment, refund or payout).
const INTERNAL_TYPES = new Set([
  'VENDOR_EARNING',
  'RIDER_EARNING',
  'PLATFORM_COMMISSION',
  'PLATFORM_DELIVERY_SHARE',
  'SERVICE_FEE',
  'ADJUSTMENT',
]);

const CATEGORIES = {
  VENDOR_COMMISSION: ['INCORRECT_VENDOR_COMMISSION', 'INCORRECT_VENDOR_PAYABLE'],
  RIDER_EARNING: ['INCORRECT_RIDER_COMMISSION', 'INCORRECT_RIDER_PAYABLE'],
  DUPLICATE_JOURNAL: ['DUPLICATE_LEDGER_ENTRY'],
  PENDING_SETTLEMENT: ['MISSED_SETTLEMENT', 'SETTLEMENT_DISCREPANCY'],
  CUSTOMER_REFUND: [
    'INCORRECT_DELIVERY_CHARGE',
    'CUSTOMER_OVERCHARGED',
    'INCORRECT_REFUND_RECORD',
    'PROVIDER_DISCREPANCY',
  ],
  PAYMENT_RECONCILIATION: ['INCORRECT_TRANSACTION_STATUS', 'MISSING_PAYMENT_REFERENCE', 'PROVIDER_DISCREPANCY'],
  WALLET_ADJUSTMENT: ['SETTLEMENT_DISCREPANCY', 'OVERPAYMENT_RECOVERY', 'GOODWILL_CREDIT', 'OTHER'],
};

const money = z.number().int('Use whole cents').positive('Must be more than zero').max(1_000_000_000);
const INPUTS = {
  VENDOR_COMMISSION: z.strictObject({ orderVendorId: z.uuid(), correctCommissionCents: z.number().int().min(0) }),
  RIDER_EARNING: z.strictObject({ deliveryId: z.uuid(), correctRiderEarningCents: z.number().int().min(0) }),
  DUPLICATE_JOURNAL: z.strictObject({ journalId: z.uuid(), duplicateOfJournalId: z.uuid() }),
  PENDING_SETTLEMENT: z.strictObject({ orderId: z.uuid() }),
  CUSTOMER_REFUND: z.strictObject({
    paymentId: z.uuid(),
    amountCents: money.refine((n) => n % 100 === 0, 'Whole shillings only'),
  }),
  PAYMENT_RECONCILIATION: z.strictObject({ paymentId: z.uuid() }),
  WALLET_ADJUSTMENT: z.strictObject({
    ownerType: z.enum(['VENDOR', 'RIDER']),
    ownerId: z.uuid(),
    direction: z.enum(['CREDIT', 'DEBIT']),
    amountCents: money,
    orderId: z.uuid().optional(),
  }),
};

function parseInput(kind, input) {
  const schema = INPUTS[kind];
  if (!schema) throw new AppError('VALIDATION_ERROR', 'Unknown correction type.');
  const r = schema.safeParse(input ?? {});
  if (!r.success) {
    const details = r.error.issues.map((i) => ({ field: `input.${i.path.join('.')}`, message: i.message }));
    throw new AppError('VALIDATION_ERROR', details[0].message, { details });
  }
  return r.data;
}

// ---- Shared helpers ----------------------------------------------------------------------------
async function walletBalance(c, walletId) {
  const { rows } = await c.query('SELECT balance_cents FROM wallets WHERE id = $1 FOR UPDATE', [walletId]);
  return Number(rows[0].balance_cents);
}

/** The sum of differences already applied by completed corrections of this kind to this target. */
async function appliedDifference(c, kind, targetId) {
  const { rows } = await c.query(
    `SELECT coalesce(sum((details->>'differenceCents')::bigint), 0) AS d
       FROM financial_adjustments WHERE kind = $1 AND target_id = $2 AND status = 'COMPLETED'`,
    [kind, targetId],
  );
  return Number(rows[0].d);
}

function notFound(what) {
  return new AppError('NOT_FOUND', `${what} not found.`);
}

// ---- The kinds -------------------------------------------------------------------------------
// Each plan(c, input) reads the current state (with row locks), checks it and returns:
//   orderId, targetId, amountCents, details (shown to admins), stateKey (to detect changes),
//   needsApproval: [reasons], wallets: [wallet ids touched], post(c, adj, ctx) -> result

const PLANS = {
  async VENDOR_COMMISSION(c, { orderVendorId, correctCommissionCents }) {
    const { rows } = await c.query(
      `SELECT ov.*, o.order_number, o.settled_at, s.vendor_id, s.name AS shop_name
         FROM order_vendors ov JOIN orders o ON o.id = ov.order_id JOIN shops s ON s.id = ov.shop_id
        WHERE ov.id = $1 FOR UPDATE OF ov`,
      [orderVendorId],
    );
    const p = rows[0];
    if (!p) throw notFound('Order part');
    if (!p.settled_at || p.status !== 'PICKED_UP') {
      throw new AppError(
        'INVALID_STATE',
        'Only a delivered, settled shop part can be corrected. Earlier, cancel or refund it instead.',
      );
    }
    const subtotal = Number(p.subtotal_cents);
    const current = Number(p.commission_cents) + (await appliedDifference(c, 'VENDOR_COMMISSION', p.id));
    if (correctCommissionCents > subtotal) {
      throw new AppError(
        'VALIDATION_ERROR',
        `The commission cannot be more than the shop's subtotal (${kes(subtotal)}).`,
      );
    }
    const diff = correctCommissionCents - current; // > 0: AfriCart takes more, the vendor gets less
    if (diff === 0) throw new AppError('VALIDATION_ERROR', 'That is the commission already recorded.');
    const vendorWallet = await ledger.ownerWallet(c, 'VENDOR', p.vendor_id);
    const revenue = await ledger.systemWallet(c, 'PLATFORM_REVENUE');
    const [vendorBal, revBal] = [await walletBalance(c, vendorWallet), await walletBalance(c, revenue)];
    const details = {
      orderNumber: p.order_number,
      shop: { id: p.shop_id, name: p.shop_name },
      subtotalCents: subtotal,
      original: { commissionCents: Number(p.commission_cents), commissionBps: p.commission_bps },
      current: { commissionCents: current, vendorPayableCents: subtotal - current },
      proposed: {
        commissionCents: correctCommissionCents,
        commissionBps: subtotal ? Math.round((correctCommissionCents * 10_000) / subtotal) : 0,
        vendorPayableCents: subtotal - correctCommissionCents,
      },
      differenceCents: diff,
      balances: [
        { account: `Vendor wallet (${p.shop_name})`, beforeCents: vendorBal, afterCents: vendorBal - diff },
        { account: 'AfriCart revenue', beforeCents: revBal, afterCents: revBal + diff },
      ],
    };
    return {
      orderId: p.order_id,
      targetId: p.id,
      amountCents: Math.abs(diff),
      details,
      stateKey: `${current}`,
      needsApproval: vendorBal - diff < 0 ? ["The vendor's wallet would go below zero"] : [],
      wallets: [vendorWallet, revenue],
      async post(cc, adj) {
        const amt = Math.abs(diff);
        const description = `${adj.reference}: commission ${kes(current)} -> ${kes(correctCommissionCents)}`;
        const lines =
          diff < 0
            ? [
                debit(revenue, amt, 'ADJUSTMENT', { description, orderVendorId: p.id }),
                credit(vendorWallet, amt, 'ADJUSTMENT', { orderVendorId: p.id }),
              ]
            : [
                debit(vendorWallet, amt, 'ADJUSTMENT', { description, orderVendorId: p.id }),
                credit(revenue, amt, 'ADJUSTMENT', { orderVendorId: p.id }),
              ];
        const journalId = await ledger.postJournal(cc, lines, {
          reference: adj.reference,
          orderId: p.order_id,
          adjustmentId: adj.id,
          createdBy: adj.requested_by,
        });
        return { journalId };
      },
    };
  },

  async RIDER_EARNING(c, { deliveryId, correctRiderEarningCents }) {
    const { rows } = await c.query(
      `SELECT d.*, o.order_number, o.settled_at, u.full_name AS rider_name
         FROM deliveries d JOIN orders o ON o.id = d.order_id LEFT JOIN users u ON u.id = d.current_rider_id
        WHERE d.id = $1 FOR UPDATE OF d`,
      [deliveryId],
    );
    const d = rows[0];
    if (!d) throw notFound('Delivery');
    if (!d.settled_at || !d.current_rider_id) {
      throw new AppError('INVALID_STATE', "Only a delivered, settled order's rider earning can be corrected.");
    }
    const fee = Number(d.delivery_fee_cents);
    const current = Number(d.rider_earning_cents) + (await appliedDifference(c, 'RIDER_EARNING', d.id));
    if (correctRiderEarningCents > fee) {
      throw new AppError('VALIDATION_ERROR', `The rider's earning cannot be more than the delivery fee (${kes(fee)}).`);
    }
    const diff = correctRiderEarningCents - current; // > 0: the rider gets more, AfriCart keeps less
    if (diff === 0) throw new AppError('VALIDATION_ERROR', "That is the rider's earning already recorded.");
    const riderWallet = await ledger.ownerWallet(c, 'RIDER', d.current_rider_id);
    const revenue = await ledger.systemWallet(c, 'PLATFORM_REVENUE');
    const [riderBal, revBal] = [await walletBalance(c, riderWallet), await walletBalance(c, revenue)];
    return {
      orderId: d.order_id,
      targetId: d.id,
      amountCents: Math.abs(diff),
      details: {
        orderNumber: d.order_number,
        rider: { id: d.current_rider_id, name: d.rider_name },
        deliveryFeeCents: fee,
        original: { riderEarningCents: Number(d.rider_earning_cents), riderShareBps: d.rider_share_bps },
        current: { riderEarningCents: current, africartShareCents: fee - current },
        proposed: { riderEarningCents: correctRiderEarningCents, africartShareCents: fee - correctRiderEarningCents },
        differenceCents: diff,
        balances: [
          { account: `Rider wallet (${d.rider_name})`, beforeCents: riderBal, afterCents: riderBal + diff },
          { account: 'AfriCart revenue', beforeCents: revBal, afterCents: revBal - diff },
        ],
      },
      stateKey: `${current}`,
      needsApproval: riderBal + diff < 0 ? ["The rider's wallet would go below zero"] : [],
      wallets: [riderWallet, revenue],
      async post(cc, adj) {
        const amt = Math.abs(diff);
        const description = `${adj.reference}: rider earning ${kes(current)} -> ${kes(correctRiderEarningCents)}`;
        const lines =
          diff > 0
            ? [debit(revenue, amt, 'ADJUSTMENT', { description }), credit(riderWallet, amt, 'ADJUSTMENT')]
            : [debit(riderWallet, amt, 'ADJUSTMENT', { description }), credit(revenue, amt, 'ADJUSTMENT')];
        return {
          journalId: await ledger.postJournal(cc, lines, {
            reference: adj.reference,
            orderId: d.order_id,
            adjustmentId: adj.id,
            createdBy: adj.requested_by,
          }),
        };
      },
    };
  },

  async DUPLICATE_JOURNAL(c, { journalId, duplicateOfJournalId }) {
    if (journalId === duplicateOfJournalId) throw new AppError('VALIDATION_ERROR', 'Choose two different journals.');
    const load = async (id) => {
      const { rows } = await c.query(
        `SELECT t.*, w.owner_type FROM transactions t JOIN wallets w ON w.id = t.wallet_id
          WHERE t.journal_id = $1 ORDER BY t.line_no`,
        [id],
      );
      return rows;
    };
    const [dup, orig] = [await load(journalId), await load(duplicateOfJournalId)];
    if (!dup.length || !orig.length) throw notFound('Journal');
    const signature = (lines) =>
      lines
        .map((l) => `${l.wallet_id}|${l.direction}|${l.amount_cents}|${l.type}`)
        .sort()
        .join(';');
    if (signature(dup) !== signature(orig) || dup[0].order_id !== orig[0].order_id) {
      throw new AppError(
        'VALIDATION_ERROR',
        'These journals are not identical, so one is not a duplicate of the other.',
      );
    }
    if (!dup.every((l) => INTERNAL_TYPES.has(l.type))) {
      throw new AppError(
        'INVALID_STATE',
        'This journal records a real payment, refund or payout. Correct it through payment reconciliation or a refund instead.',
      );
    }
    const { rows: reversed } = await c.query(`SELECT 1 FROM transactions WHERE reverses_id = ANY($1::uuid[]) LIMIT 1`, [
      dup.map((l) => l.id),
    ]);
    if (reversed.length) throw new AppError('INVALID_STATE', 'This journal has already been reversed.');
    const total = dup.filter((l) => l.direction === 'DEBIT').reduce((n, l) => n + Number(l.amount_cents), 0);
    const walletIds = [...new Set(dup.map((l) => l.wallet_id))];
    const balances = [];
    for (const w of walletIds) {
      const before = await walletBalance(c, w);
      const effect = dup
        .filter((l) => l.wallet_id === w)
        .reduce((n, l) => n + (l.direction === 'CREDIT' ? -1 : 1) * Number(l.amount_cents), 0);
      balances.push({
        account: dup.find((l) => l.wallet_id === w).owner_type,
        walletId: w,
        beforeCents: before,
        afterCents: before + effect,
      });
    }
    return {
      orderId: dup[0].order_id,
      targetId: journalId,
      amountCents: total,
      details: {
        journalId,
        duplicateOfJournalId,
        reference: dup[0].reference,
        lines: dup.map((l) => ({
          account: l.owner_type,
          direction: l.direction,
          amountCents: Number(l.amount_cents),
          type: l.type,
        })),
        original: { totalCents: total },
        proposed: { totalCents: 0 },
        differenceCents: -total,
        balances,
      },
      stateKey: 'not-reversed',
      needsApproval: ['Reversing ledger entries always needs a second Super Admin'],
      wallets: walletIds,
      async post(cc, adj) {
        const lines = dup.map((l) => ({
          walletId: l.wallet_id,
          direction: l.direction === 'DEBIT' ? 'CREDIT' : 'DEBIT',
          amountCents: Number(l.amount_cents),
          type: 'REVERSAL',
          description: `${adj.reference}: reverses duplicate journal`,
          orderVendorId: l.order_vendor_id,
          reversesId: l.id,
        }));
        return {
          journalId: await ledger.postJournal(cc, lines, {
            reference: adj.reference,
            orderId: dup[0].order_id,
            adjustmentId: adj.id,
            createdBy: adj.requested_by,
          }),
        };
      },
    };
  },

  async PENDING_SETTLEMENT(c, { orderId }) {
    const { rows } = await c.query(
      `SELECT o.id, o.order_number, o.status, o.settled_at, o.total_cents, p.status AS payment_status
         FROM orders o LEFT JOIN payments p ON p.order_id = o.id AND p.status IN ('SUCCESSFUL', 'PARTIALLY_REFUNDED')
        WHERE o.id = $1 FOR UPDATE OF o`,
      [orderId],
    );
    const o = rows[0];
    if (!o) throw notFound('Order');
    if (o.settled_at) throw new AppError('INVALID_STATE', 'This order is already settled.');
    if (o.status !== 'DELIVERED' || !o.payment_status) {
      throw new AppError('INVALID_STATE', 'Only a delivered order with a confirmed payment can be settled.');
    }
    return {
      orderId: o.id,
      targetId: o.id,
      amountCents: Number(o.total_cents),
      details: {
        orderNumber: o.order_number,
        original: { settled: false },
        proposed: { settled: true },
        differenceCents: 0,
        note: 'Runs the normal settlement with the rates frozen on the order: vendors, the rider and AfriCart are credited from escrow.',
        balances: [],
      },
      stateKey: 'unsettled',
      needsApproval: [],
      wallets: [],
      async post(cc) {
        const settlement = require('../settlement.service');
        if (!(await settlement.settleOrder(cc, o.id)))
          throw new AppError('INVALID_STATE', 'The order could not be settled.');
        return { settled: true };
      },
    };
  },

  async CUSTOMER_REFUND(c, { paymentId, amountCents }) {
    const { rows } = await c.query(
      `SELECT p.*, o.order_number, o.settled_at,
              (SELECT coalesce(sum(amount_cents), 0) FROM refunds r WHERE r.payment_id = p.id AND r.status <> 'FAILED') AS refunded
         FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.id = $1`,
      [paymentId],
    );
    const p = rows[0];
    if (!p) throw notFound('Payment');
    const left = Number(p.amount_cents) - Number(p.refunded);
    if (amountCents > left) throw new AppError('REFUND_TOO_LARGE', `At most ${kes(left)} can still be refunded.`);
    return {
      orderId: p.order_id,
      targetId: p.id,
      amountCents,
      details: {
        orderNumber: p.order_number,
        paidCents: Number(p.amount_cents),
        original: { refundedCents: Number(p.refunded) },
        proposed: { refundedCents: Number(p.refunded) + amountCents },
        differenceCents: amountCents,
        fundedFrom: p.settled_at ? 'AfriCart revenue (the order is settled)' : "The order's escrow",
        note: 'Starts a real M-Pesa refund. It is only marked as paid when M-Pesa confirms it.',
        balances: [],
      },
      stateKey: `${p.refunded}`,
      needsApproval: [],
      wallets: [],
      async post(cc, adj, { auth, ctx }) {
        const financeAdmin = require('../financeAdmin.service');
        const refund = await financeAdmin.issueRefundIn(
          cc,
          auth,
          { paymentId, amountCents, reason: `${adj.reference}: ${adj.reason}` },
          ctx,
        );
        return { refundId: refund.id, refundStatus: refund.status };
      },
    };
  },

  async PAYMENT_RECONCILIATION(c, { paymentId }) {
    const { rows } = await c.query(
      'SELECT p.*, o.order_number FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.id = $1',
      [paymentId],
    );
    const p = rows[0];
    if (!p) throw notFound('Payment');
    if (!p.provider_request_id)
      throw new AppError('INVALID_STATE', 'This payment never reached M-Pesa, so there is nothing to check.');
    return {
      orderId: p.order_id,
      targetId: p.id,
      amountCents: 0,
      details: {
        orderNumber: p.order_number,
        original: { status: p.status, receipt: p.provider_receipt },
        proposed: { status: 'As confirmed by M-Pesa' },
        differenceCents: 0,
        note: 'Asks M-Pesa for the payment. A waiting payment is confirmed or failed from its answer; any other mismatch is recorded for follow-up, never overwritten by hand.',
        balances: [],
      },
      stateKey: 'reconcile',
      needsApproval: [],
      wallets: [],
      // The M-Pesa check runs before the transaction (see apply); this records it.
      async post(cc, adj, { pre }) {
        const { rows: now } = await cc.query('SELECT status, provider_receipt FROM payments WHERE id = $1', [
          paymentId,
        ]);
        return { provider: pre, after: { status: now[0].status, receipt: now[0].provider_receipt } };
      },
    };
  },

  async WALLET_ADJUSTMENT(c, { ownerType, ownerId, direction, amountCents, orderId }) {
    const { rows: owner } = await c.query(
      `SELECT u.full_name FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
        WHERE u.id = $1 AND r.code = $2`,
      [ownerId, ownerType],
    );
    if (!owner.length) throw notFound(ownerType === 'VENDOR' ? 'Vendor' : 'Rider');
    if (orderId) {
      const { rows } = await c.query('SELECT order_number, settled_at FROM orders WHERE id = $1', [orderId]);
      if (!rows.length) throw notFound('Order');
      if (rows[0].settled_at) {
        throw new AppError(
          'INVALID_STATE',
          'This order is settled. Use Correct Transaction on the order so the change is linked to its commission or earning.',
        );
      }
    }
    const wallet = await ledger.ownerWallet(c, ownerType, ownerId);
    const revenue = await ledger.systemWallet(c, 'PLATFORM_REVENUE');
    const summary = await ledger.walletSummary(c, wallet);
    const bal = await walletBalance(c, wallet);
    const revBal = await walletBalance(c, revenue);
    const signed = direction === 'CREDIT' ? amountCents : -amountCents;
    const reasons = [];
    if (bal + signed < 0) reasons.push('The wallet would go below zero (the owner would owe AfriCart)');
    if (summary.availableCents + signed < 0 && summary.pendingWithdrawalsCents > 0) {
      reasons.push('A withdrawal is waiting and the wallet would not cover it');
    }
    return {
      orderId: orderId ?? null,
      targetId: wallet,
      amountCents,
      details: {
        owner: { type: ownerType, id: ownerId, name: owner[0].full_name },
        direction,
        original: { balanceCents: bal },
        proposed: { balanceCents: bal + signed },
        differenceCents: signed,
        pendingWithdrawalsCents: summary.pendingWithdrawalsCents,
        balances: [
          {
            account: `${ownerType === 'VENDOR' ? 'Vendor' : 'Rider'} wallet (${owner[0].full_name})`,
            beforeCents: bal,
            afterCents: bal + signed,
          },
          { account: 'AfriCart revenue', beforeCents: revBal, afterCents: revBal - signed },
        ],
      },
      stateKey: `${bal}`,
      needsApproval: reasons,
      wallets: [wallet, revenue],
      async post(cc, adj) {
        const description = `${adj.reference}: ${direction === 'CREDIT' ? 'credit' : 'debit'} ${kes(amountCents)}`;
        const lines =
          direction === 'CREDIT'
            ? [debit(revenue, amountCents, 'ADJUSTMENT', { description }), credit(wallet, amountCents, 'ADJUSTMENT')]
            : [debit(wallet, amountCents, 'ADJUSTMENT', { description }), credit(revenue, amountCents, 'ADJUSTMENT')];
        return {
          journalId: await ledger.postJournal(cc, lines, {
            reference: adj.reference,
            orderId: orderId ?? null,
            adjustmentId: adj.id,
            createdBy: adj.requested_by,
          }),
        };
      },
    };
  },
};

/** After a correction: each touched wallet equals its entries, and all wallets sum to zero. */
async function verifyLedger(c, walletIds) {
  const checks = [];
  for (const w of walletIds) {
    const { rows } = await c.query(
      `SELECT w.balance_cents,
              coalesce(sum(CASE t.direction WHEN 'CREDIT' THEN t.amount_cents ELSE -t.amount_cents END), 0) AS entries
         FROM wallets w LEFT JOIN transactions t ON t.wallet_id = w.id WHERE w.id = $1 GROUP BY w.id`,
      [w],
    );
    checks.push({ walletId: w, ok: Number(rows[0].balance_cents) === Number(rows[0].entries) });
  }
  const { rows: total } = await c.query('SELECT coalesce(sum(balance_cents), 0) AS s FROM wallets');
  const ok = checks.every((x) => x.ok) && Number(total[0].s) === 0;
  if (!ok) {
    throw new AppError('INTERNAL_ERROR', undefined, {
      cause: new Error(`Ledger check failed: ${JSON.stringify(checks)} total ${total[0].s}`),
    });
  }
  return { walletsChecked: checks.length, allWalletsSumToZero: true };
}

async function approvalReasons(plan, kind, q) {
  const threshold = Number(await settings.get('finance.approval_threshold_cents', q));
  const reasons = [...plan.needsApproval];
  if (kind !== 'PAYMENT_RECONCILIATION' && kind !== 'PENDING_SETTLEMENT' && plan.amountCents >= threshold) {
    reasons.push(`The amount is ${kes(threshold)} or more`);
  }
  return reasons;
}

// ---- Views -------------------------------------------------------------------------------------
const SELECT = `
  SELECT a.*, rq.full_name AS requested_by_name, dc.full_name AS decided_by_name, o.order_number,
         rf.status AS refund_status
    FROM financial_adjustments a
    JOIN users rq ON rq.id = a.requested_by
    LEFT JOIN users dc ON dc.id = a.decided_by
    LEFT JOIN orders o ON o.id = a.order_id
    LEFT JOIN refunds rf ON rf.id = a.refund_id`;

const view = (a) => ({
  id: a.id,
  reference: a.reference,
  kind: a.kind,
  category: a.category,
  status: a.status,
  orderId: a.order_id,
  orderNumber: a.order_number,
  targetId: a.target_id,
  amountCents: Number(a.amount_cents),
  details: a.details,
  reason: a.reason,
  evidenceReference: a.evidence_reference,
  hasEvidenceFile: Boolean(a.evidence_key),
  approvalRequired: a.approval_required,
  approvalReason: a.approval_reason,
  requestedBy: { id: a.requested_by, fullName: a.requested_by_name },
  requestedAt: a.requested_at,
  decidedBy: a.decided_by ? { id: a.decided_by, fullName: a.decided_by_name } : null,
  decidedAt: a.decided_at,
  decisionNote: a.decision_note,
  appliedJournalId: a.applied_journal_id,
  refund: a.refund_id ? { id: a.refund_id, status: a.refund_status } : null,
  result: a.result,
  completedAt: a.completed_at,
});

async function get(id) {
  const { rows } = await db.query(`${SELECT} WHERE a.id = $1`, [id]);
  if (!rows.length) throw notFound('Adjustment');
  return view(rows[0]);
}

async function list({ status, kind, q, orderId, page, limit }) {
  const where = [];
  const params = [];
  const add = (sql, v) => {
    params.push(v);
    where.push(sql.replaceAll('?', `$${params.length}`));
  };
  if (status) add('a.status = ?', status);
  if (kind) add('a.kind = ?', kind);
  if (orderId) add('a.order_id = ?', orderId);
  if (q) add('(a.reference ILIKE ? OR o.order_number ILIKE ? OR a.reason ILIKE ?)', `%${q}%`);
  const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const { rows } = await db.query(
    `SELECT x.*, count(*) OVER () AS total FROM (${SELECT} ${filter}) x
      ORDER BY (x.status = 'PENDING_APPROVAL') DESC, x.requested_at DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, (page - 1) * limit],
  );
  return { items: rows.map(view), meta: { page, limit, total: rows.length ? Number(rows[0].total) : 0 } };
}

// ---- Workflow ----------------------------------------------------------------------------------
/** What a correction would do, without saving anything (the confirmation screen). */
async function preview({ kind, input }) {
  const clean = parseInput(kind, input);
  return db.withTransaction(async (c) => {
    const plan = await PLANS[kind](c, clean);
    const reasons = await approvalReasons(plan, kind, c);
    return {
      kind,
      amountCents: plan.amountCents,
      details: plan.details,
      approvalRequired: reasons.length > 0,
      approvalReasons: reasons,
    };
  });
}

const requestHash = (body) =>
  crypto
    .createHash('sha256')
    .update(JSON.stringify([body.kind, body.category, body.input, body.reason, body.evidenceReference ?? null]))
    .digest('hex');

async function request(auth, body, idempotencyKey, ctx) {
  if (!idempotencyKey || !/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)) throw new AppError('IDEMPOTENCY_KEY_REQUIRED');
  const { kind, category, reason, evidenceReference, evidenceKey } = body;
  const input = parseInput(kind, body.input);
  if (!CATEGORIES[kind].includes(category)) {
    throw new AppError('VALIDATION_ERROR', `Choose one of: ${CATEGORIES[kind].join(', ')}.`, {
      details: [{ field: 'category', message: 'Not a category for this correction type' }],
    });
  }
  if (evidenceKey && !/^finance-evidence\/[\w/-]+\.(pdf|jpe?g|png|webp)$/i.test(evidenceKey)) {
    throw new AppError('VALIDATION_ERROR', 'Unknown evidence file.');
  }
  const hash = requestHash({ kind, category, input, reason, evidenceReference });

  // The same request sent again (e.g. after a timeout) returns the first one.
  const { rows: prior } = await db.query(
    'SELECT id, details FROM financial_adjustments WHERE requested_by = $1 AND idempotency_key = $2',
    [auth.userId, idempotencyKey],
  );
  if (prior.length) {
    if (prior[0].details.requestHash !== hash) throw new AppError('IDEMPOTENCY_KEY_REUSED');
    return { ...(await get(prior[0].id)), replayed: true };
  }

  let created;
  try {
    created = await db.withTransaction(async (c) => {
      const plan = await PLANS[kind](c, input);
      const reasons = await approvalReasons(plan, kind, c);
      const { rows: seq } = await c.query(`SELECT nextval('financial_adjustment_seq') AS n`);
      const reference = `ADJ-${String(seq[0].n).padStart(6, '0')}`;
      const { rows } = await c.query(
        `INSERT INTO financial_adjustments (reference, kind, category, order_id, target_id, details, amount_cents, reason,
                                            evidence_reference, evidence_key, status, approval_required, approval_reason,
                                            requested_by, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'PENDING_APPROVAL', $11, $12, $13, $14) RETURNING *`,
        [
          reference,
          kind,
          category,
          plan.orderId,
          plan.targetId,
          { ...plan.details, input, stateKey: plan.stateKey, requestHash: hash, approvalReasons: reasons },
          plan.amountCents,
          reason.trim(),
          evidenceReference || null,
          evidenceKey || null,
          reasons.length > 0,
          reasons.join('; ') || null,
          auth.userId,
          idempotencyKey,
        ],
      );
      await audit.record(c, {
        actor: await audit.actorFromAuth(c, auth),
        action: 'FINANCE_ADJUSTMENT_REQUESTED',
        targetType: 'FINANCIAL_ADJUSTMENT',
        targetId: rows[0].id,
        targetLabel: `${reference} ${kind}${plan.details.orderNumber ? ` (${plan.details.orderNumber})` : ''}`,
        previous: plan.details.original ?? null,
        next: {
          proposed: plan.details.proposed ?? null,
          differenceCents: plan.details.differenceCents,
          approvalRequired: reasons.length > 0,
        },
        reason,
        ctx,
      });
      return rows[0];
    });
  } catch (err) {
    if (err.code === '23505' && err.constraint === 'financial_adjustments_one_pending') {
      throw new AppError(
        'INVALID_STATE',
        'A correction for this is already waiting for approval. Approve or reject it first.',
      );
    }
    if (err.code === '23505' && err.constraint === 'financial_adjustments_requested_by_idempotency_key_key') {
      return request(auth, body, idempotencyKey, ctx); // a concurrent retry won: replay it
    }
    throw err;
  }
  if (!created.approval_required) {
    try {
      await apply(created.id, auth, null, ctx);
    } catch (err) {
      if (!(err instanceof AppError)) throw err; // recorded as FAILED; the result says why
    }
  }
  return get(created.id);
}

/**
 * Applies a request: re-reads the state under locks, refuses if it changed, posts the
 * correction, checks the ledger and records the outcome, all in one transaction.
 * A failure is recorded (status FAILED) and nothing else is changed.
 */
async function apply(id, auth, approver, ctx) {
  const { rows: found } = await db.query('SELECT * FROM financial_adjustments WHERE id = $1', [id]);
  if (!found.length) throw notFound('Adjustment');
  let pre = null;
  if (found[0].kind === 'PAYMENT_RECONCILIATION') pre = await checkWithProvider(found[0].details.input.paymentId);
  try {
    return await db.withTransaction(async (c) => {
      const { rows } = await c.query('SELECT * FROM financial_adjustments WHERE id = $1 FOR UPDATE', [id]);
      const adj = rows[0];
      if (adj.status !== 'PENDING_APPROVAL')
        throw new AppError('INVALID_STATE', `This request is already ${adj.status.toLowerCase()}.`);
      const plan = await PLANS[adj.kind](c, adj.details.input);
      if (plan.stateKey !== adj.details.stateKey) {
        throw new AppError('STALE_ADJUSTMENT');
      }
      const actorAuth = approver ?? auth;
      const result = await plan.post(c, adj, { auth: actorAuth, ctx, pre });
      const checks = plan.wallets.length ? await verifyLedger(c, plan.wallets) : null;
      await c.query(
        `UPDATE financial_adjustments
            SET status = 'COMPLETED', decided_by = $2, decided_at = CASE WHEN $2::uuid IS NULL THEN NULL ELSE now() END,
                decision_note = $3, applied_journal_id = $4, refund_id = $5, result = $6, completed_at = now()
          WHERE id = $1`,
        [
          id,
          approver ? approver.userId : null,
          approver ? approver.note : null,
          result.journalId ?? null,
          result.refundId ?? null,
          { ...result, checks },
        ],
      );
      await audit.record(c, {
        actor: await audit.actorFromAuth(c, actorAuth),
        action: approver ? 'FINANCE_ADJUSTMENT_APPROVED' : 'FINANCE_ADJUSTMENT_COMPLETED',
        targetType: 'FINANCIAL_ADJUSTMENT',
        targetId: id,
        targetLabel: `${adj.reference} ${adj.kind}`,
        previous: adj.details.current ?? adj.details.original ?? null,
        next: {
          proposed: adj.details.proposed ?? null,
          differenceCents: adj.details.differenceCents,
          result: { ...result, checks },
        },
        reason: approver ? approver.note || adj.reason : adj.reason,
        ctx,
      });
      return id;
    });
  } catch (err) {
    if (err instanceof AppError && err.errorCode !== 'INVALID_STATE') await recordFailure(id, auth, err, ctx);
    throw err;
  }
}

async function recordFailure(id, auth, err, ctx) {
  await db.withTransaction(async (c) => {
    const { rows } = await c.query(
      `UPDATE financial_adjustments SET status = 'FAILED', result = $2, completed_at = now()
        WHERE id = $1 AND status = 'PENDING_APPROVAL' RETURNING reference, kind`,
      [id, { error: err.errorCode, message: err.message }],
    );
    if (!rows.length) return;
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'FINANCE_ADJUSTMENT_FAILED',
      targetType: 'FINANCIAL_ADJUSTMENT',
      targetId: id,
      targetLabel: `${rows[0].reference} ${rows[0].kind}`,
      next: { error: err.errorCode, message: err.message },
      ctx,
    });
  });
}

/** Asks M-Pesa about a payment (outside any database transaction). */
async function checkWithProvider(paymentId) {
  const paymentService = require('../payment.service');
  const provider = require('../../providers/payments');
  const { rows } = await db.query('SELECT status, provider_request_id, provider_receipt FROM payments WHERE id = $1', [
    paymentId,
  ]);
  const before = rows[0];
  if (!before) throw notFound('Payment');
  if (before.status === 'INITIATED') {
    const status = await paymentService.reconcileOne(paymentId);
    return { asked: true, before: { status: before.status }, outcome: status, match: true };
  }
  try {
    const answer = await provider.provider().query(before.provider_request_id);
    const providerSays = answer.state;
    const ours = ['SUCCESSFUL', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(before.status)
      ? 'SUCCESSFUL'
      : before.status;
    return {
      asked: true,
      before: { status: before.status, receipt: before.provider_receipt },
      provider: { state: providerSays, receipt: answer.receipt ?? null, resultCode: answer.resultCode ?? null },
      match: providerSays === ours,
      followUp:
        providerSays === ours
          ? null
          : 'AfriCart and M-Pesa disagree. Nothing was changed automatically: check the M-Pesa statement and, if the customer paid, refund or confirm through support.',
    };
  } catch (err) {
    return { asked: false, before: { status: before.status }, error: `M-Pesa could not be reached: ${err.message}` };
  }
}

async function approve(id, auth, { note }, ctx) {
  const { rows } = await db.query('SELECT requested_by, status FROM financial_adjustments WHERE id = $1', [id]);
  if (!rows.length) throw notFound('Adjustment');
  if (rows[0].requested_by === auth.userId)
    throw new AppError('FORBIDDEN', 'Another Super Admin must approve your request.');
  if (rows[0].status !== 'PENDING_APPROVAL')
    throw new AppError('INVALID_STATE', 'Only a request waiting for approval can be approved.');
  await apply(id, auth, { ...auth, note: note || null }, ctx);
  return get(id);
}

async function decide(id, auth, { note }, ctx, status) {
  return db
    .withTransaction(async (c) => {
      const { rows } = await c.query('SELECT * FROM financial_adjustments WHERE id = $1 FOR UPDATE', [id]);
      const adj = rows[0];
      if (!adj) throw notFound('Adjustment');
      if (adj.status !== 'PENDING_APPROVAL')
        throw new AppError('INVALID_STATE', 'Only a request waiting for approval can be changed.');
      if (status === 'REJECTED' && adj.requested_by === auth.userId) {
        throw new AppError('FORBIDDEN', 'Cancel your own request instead of rejecting it.');
      }
      if (status === 'CANCELLED' && adj.requested_by !== auth.userId) {
        throw new AppError('FORBIDDEN', 'Only the admin who asked can cancel a request.');
      }
      await c.query(
        `UPDATE financial_adjustments SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4, completed_at = now()
        WHERE id = $1`,
        [id, status, status === 'REJECTED' ? auth.userId : null, note],
      );
      await audit.record(c, {
        actor: await audit.actorFromAuth(c, auth),
        action: status === 'REJECTED' ? 'FINANCE_ADJUSTMENT_REJECTED' : 'FINANCE_ADJUSTMENT_CANCELLED',
        targetType: 'FINANCIAL_ADJUSTMENT',
        targetId: id,
        targetLabel: `${adj.reference} ${adj.kind}`,
        previous: { status: 'PENDING_APPROVAL' },
        next: { status },
        reason: note,
        ctx,
      });
      return id;
    })
    .then(() => get(id));
}

const reject = (id, auth, body, ctx) => decide(id, auth, body, ctx, 'REJECTED');
const cancel = (id, auth, body, ctx) => decide(id, auth, body, ctx, 'CANCELLED');

/** The evidence file attached to a request (private storage). */
async function evidence(id) {
  const { rows } = await db.query('SELECT evidence_key FROM financial_adjustments WHERE id = $1', [id]);
  if (!rows.length || !rows[0].evidence_key) throw notFound('Evidence');
  const storage = require('../../providers/storage');
  const key = rows[0].evidence_key;
  const ext = key.split('.').pop().toLowerCase();
  const mime =
    ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  return { body: await storage.get('private', key), mime, name: key.split('/').pop() };
}

module.exports = { CATEGORIES, preview, request, approve, reject, cancel, list, get, evidence, PLANS };
