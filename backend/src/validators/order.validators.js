'use strict';

const { z } = require('zod');
const f = require('./common.validators');

const page = z.coerce.number().int().min(1).max(1000).default(1);
const limit = z.coerce.number().int().min(1).max(100).default(20);
const orderStatus = z.enum([
  'PENDING_PAYMENT',
  'PAYMENT_CONFIRMED',
  'ORDER_CONFIRMED',
  'VENDOR_PREPARING',
  'READY_FOR_PICKUP',
  'RIDER_ASSIGNED',
  'RIDER_GOING_TO_VENDOR',
  'PICKING_UP',
  'ALL_ITEMS_COLLECTED',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
  'FAILED',
  'REFUNDED',
  'DISPUTED',
]);
const reason = z.string().trim().min(5, 'Give a reason (at least 5 characters)').max(500);

// Promo codes are letters, numbers and dashes (UPDATE-7); case does not matter.
const promoCode = z
  .string()
  .trim()
  .min(3, 'Enter the promo code')
  .max(20)
  .regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/, 'Promo codes are letters, numbers and dashes');

module.exports = {
  checkout: z.strictObject({
    promoCode: promoCode.optional(),
    // A one-hour delivery slot (its start); omitted = as soon as possible (UPDATE-8).
    deliverAt: z.iso.datetime({ offset: true }).optional(),
    addressId: f.uuid,
    deliveryInstructions: z.string().trim().max(300).optional(),
  }),
  quote: z.strictObject({
    addressId: f.uuid,
    promoCode: promoCode.optional(),
    deliverAt: z.iso.datetime({ offset: true }).optional(),
  }),
  deliverySlots: z.object({ addressId: f.uuid }),
  orderParams: z.object({ id: f.uuid }),
  customerList: z.object({ status: orderStatus.optional(), page, limit }),
  customerCancel: z.strictObject({ reason: z.string().trim().max(300).optional() }),
  vendorList: z.object({
    status: z
      .enum(['PENDING', 'ACCEPTED', 'PREPARING', 'READY_FOR_PICKUP', 'PICKED_UP', 'REJECTED', 'CANCELLED'])
      .optional(),
    page,
    limit,
  }),
  vendorReject: z.strictObject({ reason }),
  empty: z.strictObject({}),
  adminList: z.object({
    status: orderStatus.optional(),
    q: z.string().trim().min(2).max(80).optional(),
    countyId: f.countyId.optional(),
    shopId: f.uuid.optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    page,
    limit,
  }),
  adminCancel: z.strictObject({ reason }),
};
