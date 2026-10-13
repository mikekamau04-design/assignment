'use strict';

/** Phase 13 admin endpoints: dashboard, users, audit log, reports, settings (read). */

const { z } = require('zod');
const f = require('./common.validators');

const page = z.coerce.number().int().min(1).max(10_000).default(1);
const limit = z.coerce.number().int().min(1).max(100).default(25);
const date = z.coerce.date({ error: 'Enter a valid date' });
const reason = z.string().trim().min(5, 'Give a reason (at least 5 characters)').max(500);

module.exports = {
  userParams: z.object({ id: f.uuid }),
  userList: z.object({
    q: z.string().trim().min(2).max(100).optional(),
    role: z
      .string()
      .regex(/^[A-Z][A-Z_]{1,40}$/)
      .optional(),
    status: z.enum(['ACTIVE', 'SUSPENDED', 'LOCKED', 'DEACTIVATED']).optional(),
    page,
    limit,
  }),
  userUpdate: z.strictObject({ fullName: f.fullName, reason }),
  suspend: z
    .strictObject({
      scope: z.enum(['CUSTOMER', 'ACCOUNT']),
      reason,
      expiresAt: date.optional(),
    })
    .refine((b) => !b.expiresAt || b.expiresAt > new Date(), {
      message: 'The end date must be in the future',
      path: ['expiresAt'],
    }),
  reactivate: z.strictObject({ scope: z.enum(['CUSTOMER', 'ACCOUNT']), reason }),
  withReason: z.strictObject({ reason }),

  auditList: z.object({
    actorId: f.uuid.optional(),
    action: z
      .string()
      .regex(/^[A-Z][A-Z_]+$/)
      .optional(),
    targetType: z.string().trim().min(2).max(40).optional(),
    targetId: z.string().trim().min(1).max(100).optional(),
    q: z.string().trim().min(2).max(100).optional(),
    from: date.optional(),
    to: date.optional(),
    page,
    limit,
  }),

  reportParams: z.object({ type: z.enum(['orders', 'shop-sales', 'rider-deliveries']) }),
  reportQuery: z.object({
    from: date.optional(),
    to: date.optional(),
    countyId: z.coerce.number().int().min(1).max(99).optional(),
    format: z.enum(['json', 'csv']).default('json'),
  }),

  settingParams: z.object({ key: z.string().regex(/^[a-z_]+(\.[a-z_]+)+$/) }),
};
