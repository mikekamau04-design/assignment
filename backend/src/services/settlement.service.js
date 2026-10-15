'use strict';

/**
 * What happens to an order's money after payment (Sections 22 and 24).
 *
 * Settlement (on delivery), from ORDER_ESCROW:
 *   each delivered shop part  -> vendor wallet (payout) + PLATFORM_REVENUE (commission)
 *   delivery fee              -> rider wallet (rider share) + PLATFORM_REVENUE (the rest)
 *   service fee               -> PLATFORM_REVENUE
 * using the rates FROZEN on the order at checkout (business rule 13), and writing
 * one immutable `commissions` row for each amount earned.
 *
 * Refunds (automatic):
 *   a paid shop part that was rejected or cancelled   -> its items are refunded
 *   a paid order that was cancelled entirely          -> delivery + service fees too
 * Each refund is owed (ESCROW -> CUSTOMER_REFUNDS) and then paid back to the
 * customer's M-Pesa (CUSTOMER_REFUNDS -> PAYMENT_CLEARING).
 */

const db = require('../config/database');
const ledger = require('./ledger.service');
const notifications = require('./notification.service');
const { transition } = require('./orderStatus.service');
const payments = require('../providers/payments');
const cards = require('../providers/cards');
const logger = require('../utils/logger');

const { debit, credit } = ledger;

async function settingsHistoryId(q, snapshot, key) {
  const version = snapshot && snapshot.settingsVersions ? snapshot.settingsVersions[key] : null;
  if (!version) return null;
  const { rows } = await q.query('SELECT id FROM settings_history WHERE setting_key = $1 AND version = $2', [
    key,
    version,
  ]);
  return rows[0] ? rows[0].id : null;
}

// -----------------------------------------------------------------------------
// Settlement
// -----------------------------------------------------------------------------

/** Splits a delivered order's money. Runs inside the delivery-completion transaction. Idempotent. */
async function settleOrder(c, orderId) {
  const { rows } = await c.query(
    `SELECT o.id, o.order_number, o.status, o.settled_at, o.delivery_fee_cents, o.service_fee_cents, o.settings_snapshot,
            o.pricing_version,
            p.id AS payment_id, d.id AS delivery_id, d.current_rider_id, d.rider_share_bps, d.rider_earning_cents
       FROM orders o
       JOIN payments p ON p.order_id = o.id AND p.status IN ('SUCCESSFUL', 'PARTIALLY_REFUNDED')
       JOIN deliveries d ON d.order_id = o.id
      WHERE o.id = $1 FOR UPDATE OF o`,
    [orderId],
  );
  const o = rows[0];
  if (!o || o.settled_at || o.status !== 'DELIVERED') return false;

  const { rows: parts } = await c.query(
    `SELECT ov.id, ov.subtotal_cents, ov.commission_bps, ov.commission_cents, ov.vendor_payout_cents, s.vendor_id,
            ov.shop_discount_cents, ov.platform_discount_cents
       FROM order_vendors ov JOIN shops s ON s.id = ov.shop_id
      WHERE ov.order_id = $1 AND ov.status = 'PICKED_UP'`,
    [orderId],
  );
  const [escrow, revenue] = [
    await ledger.systemWallet(c, 'ORDER_ESCROW'),
    await ledger.systemWallet(c, 'PLATFORM_REVENUE'),
  ];
  const platformDeliveryShare = o.delivery_fee_cents - o.rider_earning_cents;
  // What the customer paid for the delivered parts (after promo codes), plus the fees.
  const paid = (p) => p.subtotal_cents - p.shop_discount_cents - p.platform_discount_cents;
  const total = parts.reduce((n, p) => n + paid(p), 0) + o.delivery_fee_cents + o.service_fee_cents;
  const africartPromo = parts.reduce((n, p) => n + p.platform_discount_cents, 0);

  const lines = [debit(escrow, total, 'VENDOR_EARNING', { description: `Settlement of order ${o.order_number}` })];
  // AfriCart's promo codes: its revenue covers the discount, so vendors are paid as without the code.
  if (africartPromo > 0) {
    lines.push(debit(revenue, africartPromo, 'PROMO_DISCOUNT', { description: 'AfriCart promo code' }));
  }
  for (const p of parts) {
    lines.push(
      credit(await ledger.ownerWallet(c, 'VENDOR', p.vendor_id), p.vendor_payout_cents, 'VENDOR_EARNING', {
        orderVendorId: p.id,
      }),
    );
    lines.push(credit(revenue, p.commission_cents, 'PLATFORM_COMMISSION', { orderVendorId: p.id }));
  }
  lines.push(credit(await ledger.ownerWallet(c, 'RIDER', o.current_rider_id), o.rider_earning_cents, 'RIDER_EARNING'));
  lines.push(credit(revenue, platformDeliveryShare, 'PLATFORM_DELIVERY_SHARE'));
  lines.push(credit(revenue, o.service_fee_cents, 'SERVICE_FEE'));
  await ledger.postJournal(c, lines, { reference: o.order_number, orderId, paymentId: o.payment_id });

  // The permanent record of every commission earned, with the setting version that produced it.
  const vendorRateRef = await settingsHistoryId(c, o.settings_snapshot, 'commission.vendor_default_bps');
  const riderRateRef = await settingsHistoryId(c, o.settings_snapshot, 'commission.rider_share_bps');
  for (const p of parts) {
    await c.query(
      `INSERT INTO commissions (order_id, order_vendor_id, kind, base_cents, rate_bps, amount_cents, settings_history_id,
                               pricing_version)
       VALUES ($1, $2, 'VENDOR_COMMISSION', $3, $4, $5, $6, $7)`,
      // A shop's own promo code lowers the base its commission was taken on.
      [
        orderId,
        p.id,
        p.subtotal_cents - p.shop_discount_cents,
        p.commission_bps,
        p.commission_cents,
        vendorRateRef,
        o.pricing_version,
      ],
    );
  }
  await c.query(
    `INSERT INTO commissions (order_id, delivery_id, kind, base_cents, rate_bps, amount_cents, settings_history_id,
                             pricing_version)
     VALUES ($1, $2, 'RIDER_SHARE', $3, $4, $5, $6, $9), ($1, $2, 'PLATFORM_DELIVERY_SHARE', $3, $7, $8, $6, $9)`,
    [
      orderId,
      o.delivery_id,
      o.delivery_fee_cents,
      o.rider_share_bps,
      o.rider_earning_cents,
      riderRateRef,
      10_000 - o.rider_share_bps,
      platformDeliveryShare,
      o.pricing_version,
    ],
  );
  if (o.service_fee_cents > 0) {
    await c.query(
      `INSERT INTO commissions (order_id, kind, base_cents, rate_bps, amount_cents, pricing_version)
       VALUES ($1, 'SERVICE_FEE', $2, NULL, $2, $3)`,
      [orderId, o.service_fee_cents, o.pricing_version],
    );
  }
  await c.query('UPDATE orders SET settled_at = now() WHERE id = $1', [orderId]);

  for (const p of parts) {
    await notifications.notifyUser(c, p.vendor_id, {
      app: 'VENDOR',
      type: 'EARNINGS_CREDITED',
      title: 'Earnings added',
      body: `KES ${p.vendor_payout_cents / 100} from order ${o.order_number} is now in your AfriCart wallet.`,
      data: { orderId },
    });
  }
  await notifications.notifyUser(c, o.current_rider_id, {
    app: 'RIDER',
    type: 'EARNINGS_CREDITED',
    title: 'Earnings added',
    body: `KES ${o.rider_earning_cents / 100} for delivering order ${o.order_number}.`,
    data: { orderId },
  });
  return true;
}

// -----------------------------------------------------------------------------
// Refunds
// -----------------------------------------------------------------------------

async function owe(c, refund, { orderId, paymentId, reference }) {
  await ledger.postJournal(
    c,
    [
      debit(await ledger.systemWallet(c, 'ORDER_ESCROW'), refund.amount_cents, 'REFUND'),
      credit(await ledger.systemWallet(c, 'CUSTOMER_REFUNDS'), refund.amount_cents, 'REFUND'),
    ],
    { reference, orderId, paymentId, refundId: refund.id },
  );
}

/** Job: create refunds for paid parts that will not be delivered, and fees of fully cancelled orders. */
async function createDueRefunds({ batch = 100 } = {}) {
  let created = 0;
  const { rows: parts } = await db.query(
    `SELECT ov.id AS order_vendor_id, ov.subtotal_cents - ov.shop_discount_cents - ov.platform_discount_cents AS paid_cents,
            ov.order_id, o.order_number, p.id AS payment_id, p.phone_e164,
            s.name::text AS shop_name
       FROM order_vendors ov
       JOIN orders o ON o.id = ov.order_id
       JOIN shops s ON s.id = ov.shop_id
       JOIN payments p ON p.order_id = o.id AND p.status IN ('SUCCESSFUL', 'PARTIALLY_REFUNDED')
      WHERE ov.status IN ('REJECTED', 'CANCELLED')
        AND ov.subtotal_cents - ov.shop_discount_cents - ov.platform_discount_cents > 0 -- a fully discounted part cost nothing
        AND NOT EXISTS (SELECT 1 FROM refunds r WHERE r.order_vendor_id = ov.id AND r.kind = 'PART')
      LIMIT $1`,
    [batch],
  );
  for (const p of parts) {
    const made = await db.withTransaction(async (c) => {
      const { rows } = await c.query(
        `INSERT INTO refunds (payment_id, order_vendor_id, amount_cents, reason, status, kind, phone_e164)
         VALUES ($1, $2, $3, $4, 'PENDING', 'PART', $5)
         ON CONFLICT DO NOTHING RETURNING id, amount_cents`,
        // What the customer paid for this part (after any promo code).
        [p.payment_id, p.order_vendor_id, p.paid_cents, `${p.shop_name} could not fulfil its part`, p.phone_e164],
      );
      if (!rows.length) return false;
      await owe(c, rows[0], { orderId: p.order_id, paymentId: p.payment_id, reference: `REFUND-${p.order_number}` });
      return true;
    });
    if (made) created += 1;
  }

  const { rows: cancelled } = await db.query(
    `SELECT o.id, o.order_number, o.delivery_fee_cents + o.service_fee_cents AS fees, p.id AS payment_id, p.phone_e164
       FROM orders o JOIN payments p ON p.order_id = o.id AND p.status IN ('SUCCESSFUL', 'PARTIALLY_REFUNDED')
      WHERE o.status = 'CANCELLED' AND o.delivery_fee_cents + o.service_fee_cents > 0
        AND NOT EXISTS (SELECT 1 FROM refunds r WHERE r.payment_id = p.id AND r.kind = 'FEES')
      LIMIT $1`,
    [batch],
  );
  for (const o of cancelled) {
    const made = await db.withTransaction(async (c) => {
      const { rows } = await c.query(
        `INSERT INTO refunds (payment_id, amount_cents, reason, status, kind, phone_e164)
         VALUES ($1, $2, 'Order cancelled: delivery and service fees', 'PENDING', 'FEES', $3)
         ON CONFLICT DO NOTHING RETURNING id, amount_cents`,
        [o.payment_id, o.fees, o.phone_e164],
      );
      if (!rows.length) return false;
      await owe(c, rows[0], { orderId: o.id, paymentId: o.payment_id, reference: `REFUND-${o.order_number}` });
      return true;
    });
    if (made) created += 1;
  }
  return created;
}

/** After a refund is paid: update the payment / order refund status. */
async function updateRefundStatus(c, paymentId) {
  const { rows } = await c.query(
    `SELECT p.amount_cents, p.order_id, o.status AS order_status,
            coalesce((SELECT sum(amount_cents) FROM refunds WHERE payment_id = p.id AND status = 'COMPLETED'), 0) AS refunded
       FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.id = $1 FOR UPDATE OF p`,
    [paymentId],
  );
  const r = rows[0];
  if (!r || r.refunded === 0) return;
  const full = r.refunded >= r.amount_cents;
  await c.query('UPDATE payments SET status = $2 WHERE id = $1', [paymentId, full ? 'REFUNDED' : 'PARTIALLY_REFUNDED']);
  // The ORDER keeps payment_status SUCCESSFUL while partly refunded (the rest of it is still being delivered).
  if (!full) return;
  await c.query(`UPDATE orders SET payment_status = 'REFUNDED' WHERE id = $1`, [r.order_id]);
  if (['CANCELLED', 'FAILED'].includes(r.order_status)) {
    await transition(c, {
      scope: 'ORDER',
      id: r.order_id,
      orderId: r.order_id,
      from: r.order_status,
      to: 'REFUNDED',
      actor: { type: 'SYSTEM' },
      note: 'Payment fully refunded',
    });
  }
}

const cardName = (r) => require('./payment.service').cardLabel(r) || 'card';

/** Marks a refund paid out: the money leaves AfriCart. */
async function completeRefund(c, refundId, { providerReference }) {
  const { rows } = await c.query(
    `SELECT r.*, p.order_id, p.card_brand, p.card_last4, o.order_number, o.customer_id
       FROM refunds r JOIN payments p ON p.id = r.payment_id JOIN orders o ON o.id = p.order_id
      WHERE r.id = $1 FOR UPDATE OF r`,
    [refundId],
  );
  const r = rows[0];
  if (!r || r.status === 'COMPLETED') return;
  await c.query(
    `UPDATE refunds SET status = 'COMPLETED', completed_at = now(), provider_reference = $2 WHERE id = $1`,
    [refundId, providerReference],
  );
  await ledger.postJournal(
    c,
    [
      debit(await ledger.systemWallet(c, 'CUSTOMER_REFUNDS'), r.amount_cents, 'REFUND'),
      credit(await ledger.systemWallet(c, 'PAYMENT_CLEARING'), r.amount_cents, 'REFUND', {
        description: r.method === 'CARD' ? 'Refund sent back to the card' : 'Refund paid to M-Pesa',
      }),
    ],
    { reference: providerReference, orderId: r.order_id, paymentId: r.payment_id, refundId },
  );
  await updateRefundStatus(c, r.payment_id);
  await notifications.notifyUser(c, r.customer_id, {
    app: 'CUSTOMER',
    type: 'REFUND_COMPLETED',
    title: 'Refund sent',
    body:
      r.method === 'CARD'
        ? `KES ${r.amount_cents / 100} for order ${r.order_number} has been sent back to your ${cardName(r)}. ` +
          'Banks usually show it within 5 to 10 working days.'
        : `KES ${r.amount_cents / 100} for order ${r.order_number} has been sent to your M-Pesa.`,
    data: { orderId: r.order_id },
  });
}

async function failRefund(c, refundId, reason) {
  await c.query(`UPDATE refunds SET status = 'FAILED', failure_reason = $2 WHERE id = $1 AND status <> 'COMPLETED'`, [
    refundId,
    reason,
  ]);
  await notifications.notifyPermissionHolders(c, 'refunds.issue', {
    type: 'REFUND_FAILED',
    title: 'Refund failed',
    body: `A refund could not be paid out (${reason}). Retry it from the Finance section.`,
    data: { refundId },
  });
}

/**
 * Job: pay out refunds that are owed. M-Pesa refunds go to the phone (B2C); card
 * refunds go back to the same card through the card provider.
 */
async function processRefunds({ batch = 25 } = {}) {
  const { rows } = await db.query(
    `UPDATE refunds r SET status = 'PROCESSING'
       FROM payments p
      WHERE p.id = r.payment_id
        AND r.id IN (SELECT id FROM refunds WHERE status = 'PENDING' ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED)
      RETURNING r.id, r.amount_cents, r.phone_e164, r.method, p.provider_transaction_id`,
    [batch],
  );
  for (const r of rows) {
    let result;
    try {
      if (r.method === 'CARD') {
        result = r.provider_transaction_id
          ? await cards.provider().refund({ transactionId: r.provider_transaction_id, amountCents: r.amount_cents })
          : { state: 'FAILED', resultDesc: 'The card payment has no provider transaction id' };
      } else if (!r.phone_e164) {
        result = { state: 'FAILED', resultDesc: 'No M-Pesa number to refund to' };
      } else {
        result = await payments
          .provider()
          .payout({ amountCents: r.amount_cents, phone: r.phone_e164, remarks: 'AfriCart refund' });
      }
    } catch (err) {
      logger.error({ err, refundId: r.id }, 'Refund payout failed');
      result = { state: 'FAILED', resultDesc: err.message };
    }
    await db.withTransaction(async (c) => {
      if (result.state === 'COMPLETED') await completeRefund(c, r.id, { providerReference: result.providerReference });
      else if (result.state === 'PROCESSING') {
        await c.query('UPDATE refunds SET provider_conversation_id = $2 WHERE id = $1', [r.id, result.conversationId]);
      } else await failRefund(c, r.id, result.resultDesc || 'Payout rejected');
    });
  }
  return rows.length;
}

/** Job: card refunds take days; ask the card provider how the open ones are going. */
async function checkCardRefunds({ batch = 25 } = {}) {
  const { rows } = await db.query(
    `SELECT id, provider_conversation_id FROM refunds
      WHERE status = 'PROCESSING' AND method = 'CARD' AND provider_conversation_id IS NOT NULL
      ORDER BY updated_at LIMIT $1`,
    [batch],
  );
  let done = 0;
  for (const r of rows) {
    let result;
    try {
      result = await cards.provider().refundStatus(r.provider_conversation_id);
    } catch (err) {
      logger.warn({ err, refundId: r.id }, 'Card refund status check failed; will retry');
      continue;
    }
    if (result.state === 'PROCESSING') {
      await db.query('UPDATE refunds SET updated_at = now() WHERE id = $1', [r.id]);
      continue;
    }
    await db.withTransaction(async (c) => {
      if (result.state === 'COMPLETED') await completeRefund(c, r.id, { providerReference: result.providerReference });
      else await failRefund(c, r.id, result.resultDesc || 'Card refund failed');
    });
    done += 1;
  }
  return done;
}

module.exports = {
  settleOrder,
  createDueRefunds,
  processRefunds,
  checkCardRefunds,
  completeRefund,
  failRefund,
  updateRefundStatus,
};
