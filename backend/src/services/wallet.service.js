'use strict';

/**
 * Vendor and rider wallets and withdrawals (Section 24).
 *
 * A wallet shows what AfriCart owes its owner: delivered orders credit it
 * (settlement.service), withdrawals debit it when the M-Pesa payout succeeds.
 *
 *   REQUESTED  -> waits for an admin with withdrawals.approve (large amounts)
 *   APPROVED   -> picked up by the payout job (small amounts are approved automatically)
 *   PROCESSING -> sent to M-Pesa, waiting for the B2C result
 *   PAID | FAILED | REJECTED
 *
 * Money only ever goes to the owner's own registered phone number, so a stolen
 * session cannot send earnings to someone else's M-Pesa.
 */

const db = require('../config/database');
const ledger = require('./ledger.service');
const settings = require('./settings.service');
const notifications = require('./notification.service');
const audit = require('./audit.service');
const payments = require('../providers/payments');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const { maskPhone } = require('../utils/phone');

const { debit, credit } = ledger;

function withdrawalView(w) {
  return {
    id: w.id,
    amountCents: w.amount_cents,
    phone: maskPhone(w.phone_e164),
    status: w.status,
    reference: w.provider_reference,
    failureReason: w.failure_reason,
    requestedAt: w.created_at,
    approvedAt: w.approved_at,
    paidAt: w.paid_at,
  };
}

function entryView(t) {
  return {
    id: t.id,
    direction: t.direction,
    amountCents: t.amount_cents,
    type: t.type,
    reference: t.reference,
    description: t.description,
    orderNumber: t.order_number,
    createdAt: t.created_at,
  };
}

/** Wallet overview for the vendor or rider app. `ownerType` is VENDOR or RIDER. */
async function myWallet(userId, ownerType, { page = 1, limit = 20 } = {}) {
  const walletId = await ledger.ownerWallet(db, ownerType, userId);
  const summary = await ledger.walletSummary(db, walletId);
  const { rows } = await db.query(
    `SELECT t.*, o.order_number, count(*) OVER () AS total
       FROM transactions t LEFT JOIN orders o ON o.id = t.order_id
      WHERE t.wallet_id = $1 ORDER BY t.created_at DESC, t.line_no LIMIT $2 OFFSET $3`,
    [walletId, limit, (page - 1) * limit],
  );
  const { rows: earned } = await db.query(
    `SELECT coalesce(sum(amount_cents) FILTER (WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'Africa/Nairobi') AT TIME ZONE 'Africa/Nairobi'), 0) AS today,
            coalesce(sum(amount_cents) FILTER (WHERE created_at >= now() - interval '7 days'), 0) AS week,
            coalesce(sum(amount_cents), 0) AS all_time
       FROM transactions WHERE wallet_id = $1 AND direction = 'CREDIT' AND type IN ('VENDOR_EARNING', 'RIDER_EARNING')`,
    [walletId],
  );
  const minCents = Number(await settings.get('withdrawals.min_cents'));
  return {
    balanceCents: summary.balanceCents,
    pendingWithdrawalsCents: summary.pendingWithdrawalsCents,
    availableCents: Math.max(0, summary.availableCents),
    minimumWithdrawalCents: minCents,
    earnings: { todayCents: earned[0].today, last7DaysCents: earned[0].week, allTimeCents: earned[0].all_time },
    entries: rows.map(entryView),
    meta: { page, limit, total: rows[0] ? rows[0].total : 0 },
  };
}

async function myWithdrawals(userId, ownerType, { page = 1, limit = 20 } = {}) {
  const walletId = await ledger.ownerWallet(db, ownerType, userId);
  const { rows } = await db.query(
    `SELECT *, count(*) OVER () AS total FROM withdrawals WHERE wallet_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
    [walletId, limit, (page - 1) * limit],
  );
  return { items: rows.map(withdrawalView), meta: { page, limit, total: rows[0] ? rows[0].total : 0 } };
}

async function requestWithdrawal(userId, ownerType, { amountCents }) {
  const minCents = Number(await settings.get('withdrawals.min_cents'));
  if (amountCents % 100 !== 0) throw new AppError('INVALID_AMOUNT', 'M-Pesa only sends whole shillings.');
  if (amountCents < minCents) throw new AppError('INVALID_AMOUNT', `The smallest withdrawal is KES ${minCents / 100}.`);

  const w = await db.withTransaction(async (c) => {
    const walletId = await ledger.ownerWallet(c, ownerType, userId);
    // Serialises withdrawals for this wallet, so two requests cannot both spend the same balance.
    await c.query('SELECT id FROM wallets WHERE id = $1 FOR UPDATE', [walletId]);
    const summary = await ledger.walletSummary(c, walletId);
    if (amountCents > summary.availableCents) {
      throw new AppError(
        'INSUFFICIENT_BALANCE',
        `You can withdraw up to KES ${Math.max(0, summary.availableCents) / 100}.`,
      );
    }
    const { rows: u } = await c.query('SELECT phone_e164 FROM users WHERE id = $1', [userId]);
    const autoMax = Number(await settings.get('withdrawals.auto_approve_max_cents', c));
    const auto = amountCents <= autoMax;
    const { rows } = await c.query(
      `INSERT INTO withdrawals (wallet_id, amount_cents, phone_e164, status, requested_by, approved_at)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [walletId, amountCents, u[0].phone_e164, auto ? 'APPROVED' : 'REQUESTED', userId, auto ? new Date() : null],
    );
    if (!auto) {
      await notifications.notifyPermissionHolders(c, 'withdrawals.approve', {
        type: 'WITHDRAWAL_TO_APPROVE',
        title: 'Withdrawal to approve',
        body: `A ${ownerType.toLowerCase()} asked to withdraw KES ${amountCents / 100}.`,
        data: { withdrawalId: rows[0].id },
      });
    }
    return rows[0];
  });
  return withdrawalView(w);
}

// -----------------------------------------------------------------------------
// Paying out
// -----------------------------------------------------------------------------

async function ownerOf(c, withdrawalId) {
  const { rows } = await c.query(
    'SELECT w.*, wa.owner_id FROM withdrawals w JOIN wallets wa ON wa.id = w.wallet_id WHERE w.id = $1 FOR UPDATE OF w',
    [withdrawalId],
  );
  return rows[0];
}

/** The payout succeeded: the money has left AfriCart. Idempotent. */
async function completeWithdrawal(c, withdrawalId, { providerReference }) {
  const w = await ownerOf(c, withdrawalId);
  if (!w || w.status === 'PAID') return;
  await c.query(`UPDATE withdrawals SET status = 'PAID', paid_at = now(), provider_reference = $2 WHERE id = $1`, [
    withdrawalId,
    providerReference,
  ]);
  await ledger.postJournal(
    c,
    [
      debit(w.wallet_id, w.amount_cents, 'WITHDRAWAL', { description: 'Withdrawal to M-Pesa' }),
      credit(await ledger.systemWallet(c, 'PAYMENT_CLEARING'), w.amount_cents, 'WITHDRAWAL'),
    ],
    { reference: providerReference, withdrawalId },
  );
  await notifications.notifyUser(c, w.owner_id, {
    type: 'WITHDRAWAL_PAID',
    title: 'Withdrawal sent',
    body: `KES ${w.amount_cents / 100} has been sent to your M-Pesa (${providerReference}).`,
    data: { withdrawalId },
  });
}

async function failWithdrawal(c, withdrawalId, reason) {
  const w = await ownerOf(c, withdrawalId);
  if (!w || ['PAID', 'FAILED', 'REJECTED'].includes(w.status)) return;
  await c.query(`UPDATE withdrawals SET status = 'FAILED', failure_reason = $2 WHERE id = $1`, [withdrawalId, reason]);
  await notifications.notifyUser(c, w.owner_id, {
    type: 'WITHDRAWAL_FAILED',
    title: 'Withdrawal failed',
    body: `Your withdrawal of KES ${w.amount_cents / 100} could not be sent. The money is still in your wallet.`,
    data: { withdrawalId },
  });
}

/** Job: send approved withdrawals to M-Pesa. */
async function processWithdrawals({ batch = 25 } = {}) {
  const { rows } = await db.query(
    `UPDATE withdrawals SET status = 'PROCESSING'
      WHERE id IN (SELECT id FROM withdrawals WHERE status = 'APPROVED' ORDER BY approved_at LIMIT $1 FOR UPDATE SKIP LOCKED)
      RETURNING id, amount_cents, phone_e164`,
    [batch],
  );
  for (const w of rows) {
    let result;
    try {
      result = await payments
        .provider()
        .payout({ amountCents: w.amount_cents, phone: w.phone_e164, remarks: 'AfriCart earnings' });
    } catch (err) {
      logger.error({ err, withdrawalId: w.id }, 'Withdrawal payout failed');
      result = { state: 'FAILED', resultDesc: 'Could not reach M-Pesa' };
    }
    await db.withTransaction(async (c) => {
      if (result.state === 'COMPLETED')
        await completeWithdrawal(c, w.id, { providerReference: result.providerReference });
      else if (result.state === 'PROCESSING') {
        await c.query('UPDATE withdrawals SET provider_conversation_id = $2 WHERE id = $1', [
          w.id,
          result.conversationId,
        ]);
      } else await failWithdrawal(c, w.id, result.resultDesc || 'Payout rejected');
    });
  }
  return rows.length;
}

// -----------------------------------------------------------------------------
// Admin decisions (audited)
// -----------------------------------------------------------------------------

async function approve(withdrawalId, auth, { note }, ctx) {
  return db.withTransaction(async (c) => {
    const w = await ownerOf(c, withdrawalId);
    if (!w) throw new AppError('NOT_FOUND', 'Withdrawal not found.');
    if (w.status !== 'REQUESTED') throw new AppError('INVALID_STATE', `This withdrawal is already ${w.status}.`);
    // The balance may have changed (e.g. an adjustment) since the request.
    const summary = await ledger.walletSummary(c, w.wallet_id);
    if (summary.balanceCents - (summary.pendingWithdrawalsCents - w.amount_cents) < w.amount_cents) {
      throw new AppError('INSUFFICIENT_BALANCE', 'The wallet no longer has enough balance for this withdrawal.');
    }
    const { rows } = await c.query(
      `UPDATE withdrawals SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1 RETURNING *`,
      [withdrawalId, auth.userId],
    );
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'WITHDRAWAL_APPROVED',
      targetType: 'WITHDRAWAL',
      targetId: withdrawalId,
      targetLabel: `KES ${w.amount_cents / 100}`,
      previous: { status: w.status },
      next: { status: 'APPROVED' },
      reason: note || null,
      ctx,
    });
    return withdrawalView(rows[0]);
  });
}

async function reject(withdrawalId, auth, { reason }, ctx) {
  return db.withTransaction(async (c) => {
    const w = await ownerOf(c, withdrawalId);
    if (!w) throw new AppError('NOT_FOUND', 'Withdrawal not found.');
    if (!['REQUESTED', 'APPROVED'].includes(w.status)) {
      throw new AppError('INVALID_STATE', `This withdrawal is already ${w.status}.`);
    }
    const { rows } = await c.query(
      `UPDATE withdrawals SET status = 'REJECTED', failure_reason = $2 WHERE id = $1 RETURNING *`,
      [withdrawalId, reason],
    );
    await notifications.notifyUser(c, w.owner_id, {
      type: 'WITHDRAWAL_REJECTED',
      title: 'Withdrawal declined',
      body: `Your withdrawal of KES ${w.amount_cents / 100} was declined: ${reason}. The money is still in your wallet.`,
      data: { withdrawalId },
    });
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'WITHDRAWAL_REJECTED',
      targetType: 'WITHDRAWAL',
      targetId: withdrawalId,
      targetLabel: `KES ${w.amount_cents / 100}`,
      previous: { status: w.status },
      next: { status: 'REJECTED' },
      reason,
      ctx,
    });
    return withdrawalView(rows[0]);
  });
}

module.exports = {
  myWallet,
  myWithdrawals,
  requestWithdrawal,
  processWithdrawals,
  completeWithdrawal,
  failWithdrawal,
  approve,
  reject,
  withdrawalView,
};
