'use strict';

const { z } = require('zod');
const f = require('./common.validators');

const page = z.coerce.number().int().min(1).max(1000).default(1);
const limit = z.coerce.number().int().min(1).max(100).default(20);
const reason = z.string().trim().min(5, 'Give a reason (at least 5 characters)').max(500);
const amountCents = z.coerce.number().int('Amount must be in whole cents').positive().max(100_000_000_00);
const isoDate = z.iso.datetime({ offset: true }).or(z.iso.date()).optional();

module.exports = {
  stkPush: z.strictObject({
    orderId: f.uuid,
    // Optional: pay from another Kenyan number (e.g. a family member's M-Pesa).
    phone: f.kenyanPhone.optional(),
  }),
  card: z.strictObject({ orderId: f.uuid }),
  // Flutterwave adds status and transaction_id too; only tx_ref is used (the rest is re-read from Flutterwave).
  cardReturn: z.object({ tx_ref: f.uuid }),
  testCardParams: z.object({ txRef: f.uuid }),
  testCardOutcome: z.strictObject({ outcome: z.enum(['approve', 'decline', 'cancel']) }),
  paymentParams: z.object({ id: f.uuid }),
  callbackParams: z.object({ token: z.string().max(200) }),
  withdraw: z.strictObject({ amountCents }),
  history: z.object({ page, limit }),

  // Admin
  summary: z.object({ from: isoDate, to: isoDate }),
  transactions: z.object({
    type: z
      .enum([
        'CUSTOMER_PAYMENT',
        'VENDOR_EARNING',
        'RIDER_EARNING',
        'PLATFORM_COMMISSION',
        'PLATFORM_DELIVERY_SHARE',
        'SERVICE_FEE',
        'PAYMENT_CHARGE',
        'PROMO_DISCOUNT',
        'REFUND',
        'WITHDRAWAL',
        'REVERSAL',
        'ADJUSTMENT',
      ])
      .optional(),
    walletType: z
      .enum([
        'VENDOR',
        'RIDER',
        'PLATFORM_REVENUE',
        'PAYMENT_CLEARING',
        'PAYMENT_FEES',
        'CUSTOMER_REFUNDS',
        'ORDER_ESCROW',
      ])
      .optional(),
    ownerId: f.uuid.optional(),
    q: z.string().trim().min(3).max(60).optional(),
    from: isoDate,
    to: isoDate,
    page,
    limit,
  }),
  payments: z.object({
    status: z.enum(['PENDING', 'INITIATED', 'SUCCESSFUL', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED']).optional(),
    q: z.string().trim().min(3).max(60).optional(),
    from: isoDate,
    to: isoDate,
    page,
    limit,
  }),
  refunds: z.object({ status: z.enum(['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED']).optional(), page, limit }),
  issueRefund: z.strictObject({ paymentId: f.uuid, amountCents, reason }),
  withdrawals: z.object({
    status: z.enum(['REQUESTED', 'APPROVED', 'PROCESSING', 'PAID', 'FAILED', 'REJECTED']).optional(),
    page,
    limit,
  }),
  approveWithdrawal: z.strictObject({ note: z.string().trim().max(500).optional() }),
  rejectWithdrawal: z.strictObject({ reason }),
  empty: z.strictObject({}),
};
