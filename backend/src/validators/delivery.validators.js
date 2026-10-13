'use strict';

const { z } = require('zod');
const f = require('./common.validators');

const code = z
  .string()
  .trim()
  .regex(/^\d{4}$/, 'Enter the 4-digit code');
const reason = z.string().trim().min(5, 'Give a reason (at least 5 characters)').max(300);

module.exports = {
  offerParams: z.object({ id: f.uuid }),
  deliveryParams: z.object({ id: f.uuid }),
  stopParams: z.object({ id: f.uuid, stopId: f.uuid }),
  decline: z.strictObject({ reason: z.string().trim().max(300).optional() }),
  pickedUp: z.strictObject({ pickupCode: code }),
  complete: z.strictObject({ pin: code }),
  withReason: z.strictObject({ reason }),
  empty: z.strictObject({}),
  history: z.object({
    page: z.coerce.number().int().min(1).max(1000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  }),
  adminList: z.object({
    status: z
      .enum([
        'PENDING_ASSIGNMENT',
        'OFFERED',
        'ASSIGNED',
        'EN_ROUTE_TO_PICKUP',
        'PICKING_UP',
        'ALL_COLLECTED',
        'OUT_FOR_DELIVERY',
        'DELIVERED',
        'FAILED',
        'CANCELLED',
      ])
      .optional(),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  }),
  candidates: z.object({
    radiusKm: z.coerce.number().min(0.5).max(100).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(10),
  }),
  assign: z.strictObject({ riderId: f.uuid, reason }),
};
