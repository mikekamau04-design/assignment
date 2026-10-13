'use strict';

/**
 * The double-entry ledger (Section 24). Every money movement is one balanced
 * journal: the sum of debits equals the sum of credits, checked here AND by the
 * database at commit. Ledger rows can never be edited or deleted.
 *
 * Balance convention: balance = credits - debits. So a vendor's or rider's wallet
 * shows what AfriCart owes them; PAYMENT_CLEARING goes negative by the cash held.
 */

const { randomUUID } = require('node:crypto');
const AppError = require('../utils/AppError');

async function systemWallet(q, ownerType) {
  const { rows } = await q.query('SELECT id FROM wallets WHERE owner_type = $1 AND owner_id IS NULL', [ownerType]);
  if (!rows.length) throw new Error(`System wallet ${ownerType} is missing. Run: npm run db:seed`);
  return rows[0].id;
}

/** A vendor's or rider's wallet, created on first use. */
async function ownerWallet(q, ownerType, ownerId) {
  await q.query(
    'INSERT INTO wallets (owner_type, owner_id) VALUES ($1, $2) ON CONFLICT (owner_type, owner_id) DO NOTHING',
    [ownerType, ownerId],
  );
  const { rows } = await q.query('SELECT id FROM wallets WHERE owner_type = $1 AND owner_id = $2', [
    ownerType,
    ownerId,
  ]);
  return rows[0].id;
}

/**
 * Posts one balanced journal.
 * @param lines [{ walletId, direction: 'DEBIT'|'CREDIT', amountCents, type, description? }]
 * @param lines may also carry reversesId (a REVERSAL line points at the line it undoes)
 * @param refs  { reference, orderId?, orderVendorId?, paymentId?, refundId?, withdrawalId?, createdBy?, adjustmentId? }
 * @returns the journal id
 */
async function postJournal(q, lines, refs) {
  const real = lines.filter((l) => l.amountCents > 0);
  const debits = real.filter((l) => l.direction === 'DEBIT').reduce((n, l) => n + l.amountCents, 0);
  const credits = real.filter((l) => l.direction === 'CREDIT').reduce((n, l) => n + l.amountCents, 0);
  if (!real.length) return null;
  if (debits !== credits) {
    throw new AppError('INTERNAL_ERROR', undefined, {
      cause: new Error(`Unbalanced journal: debits ${debits} != credits ${credits}`),
    });
  }
  const journalId = randomUUID();
  for (const [i, l] of real.entries()) {
    await q.query(
      `INSERT INTO transactions (journal_id, line_no, wallet_id, direction, amount_cents, type, reference, description,
                                 order_id, order_vendor_id, payment_id, refund_id, withdrawal_id, created_by,
                                 adjustment_id, reverses_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [
        journalId,
        i + 1,
        l.walletId,
        l.direction,
        l.amountCents,
        l.type,
        refs.reference,
        l.description ?? null,
        refs.orderId ?? null,
        l.orderVendorId ?? refs.orderVendorId ?? null,
        refs.paymentId ?? null,
        refs.refundId ?? null,
        refs.withdrawalId ?? null,
        refs.createdBy ?? null,
        refs.adjustmentId ?? null,
        l.reversesId ?? null,
      ],
    );
  }
  return journalId;
}

const debit = (walletId, amountCents, type, extra = {}) => ({
  walletId,
  direction: 'DEBIT',
  amountCents,
  type,
  ...extra,
});
const credit = (walletId, amountCents, type, extra = {}) => ({
  walletId,
  direction: 'CREDIT',
  amountCents,
  type,
  ...extra,
});

/** Balance, money already on its way out, and what can still be withdrawn. */
async function walletSummary(q, walletId) {
  const { rows } = await q.query(
    `SELECT w.balance_cents,
            coalesce((SELECT sum(amount_cents) FROM withdrawals
                       WHERE wallet_id = w.id AND status IN ('REQUESTED', 'APPROVED', 'PROCESSING')), 0) AS pending_cents
       FROM wallets w WHERE w.id = $1`,
    [walletId],
  );
  const r = rows[0];
  return {
    balanceCents: r.balance_cents,
    pendingWithdrawalsCents: r.pending_cents,
    availableCents: r.balance_cents - r.pending_cents,
  };
}

module.exports = { systemWallet, ownerWallet, postJournal, debit, credit, walletSummary };
