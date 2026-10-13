'use strict';

const { z } = require('zod');
const f = require('./common.validators');

const reason = z.string().trim().min(5, 'Give a reason (at least 5 characters)').max(500);
const roleCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z_]{1,40}$/, 'Use capital letters and underscores, e.g. FINANCE_ADMIN');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const hex = z.string().regex(/^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, 'Use a hex colour like #0F7B5F');
const colors = z.strictObject({
  primaryColor: hex,
  secondaryColor: hex,
  accentColor: hex,
  buttonColor: hex,
  textColor: hex,
  backgroundColor: hex,
});
const page = z.coerce.number().int().min(1).max(10_000).default(1);
const limit = z.coerce.number().int().min(1).max(100).default(25);

module.exports = {
  idParam: z.object({ id: f.uuid }),
  intIdParam: z.object({ id: z.coerce.number().int().positive() }),
  codeParam: z.object({ code: roleCode }),
  keyParam: z.object({ key: z.string().regex(/^[a-z_]+(\.[a-z_]+)+$/) }),
  shopParam: z.object({ shopId: f.uuid }),
  withReason: z.strictObject({ reason }),

  createAdmin: z.strictObject({
    fullName: f.fullName,
    email: f.email,
    phone: f.kenyanPhone,
    roles: z.array(roleCode).min(1).max(10),
  }),
  updateAdmin: z
    .strictObject({
      fullName: f.fullName.optional(),
      roles: z.array(roleCode).min(1).max(10).optional(),
      reason: reason.optional(),
    })
    .refine((b) => b.fullName || b.roles, { message: 'Nothing to update' }),

  createRole: z.strictObject({
    code: roleCode,
    name: z.string().trim().min(2).max(60),
    description: z.string().trim().max(300).optional(),
    permissions: z.array(z.string().max(60)).max(100),
  }),
  updateRole: z
    .strictObject({
      name: z.string().trim().min(2).max(60).optional(),
      description: z.string().trim().max(300).nullable().optional(),
      permissions: z.array(z.string().max(60)).max(100).optional(),
      reason: reason.optional(),
    })
    .refine((b) => Object.keys(b).some((k) => k !== 'reason'), { message: 'Nothing to update' }),

  updateSetting: z.strictObject({ value: z.unknown().refine((v) => v !== undefined, 'Give a value'), reason }),

  updateCounty: z
    .strictObject({ name: z.string().trim().min(2).max(60).optional(), isActive: z.boolean().optional(), reason })
    .refine((b) => b.name !== undefined || b.isActive !== undefined, { message: 'Nothing to update' }),
  createSubCounty: z.strictObject({ name: z.string().trim().min(2).max(80), reason: reason.optional() }),
  updateSubCounty: z
    .strictObject({
      name: z.string().trim().min(2).max(80).optional(),
      isActive: z.boolean().optional(),
      reason: reason.optional(),
    })
    .refine((b) => b.name !== undefined || b.isActive !== undefined, { message: 'Nothing to update' }),

  createPreset: z.strictObject({ name: z.string().trim().min(2).max(40), colors }),
  updatePreset: z
    .strictObject({
      name: z.string().trim().min(2).max(40).optional(),
      colors: colors.optional(),
      isActive: z.boolean().optional(),
      isDefault: z.boolean().optional(),
      reason: reason.optional(),
    })
    .refine((b) => Object.keys(b).some((k) => k !== 'reason'), { message: 'Nothing to update' }),
  updatePolicy: z.strictObject({
    policy: z.strictObject({
      allowCustomColors: z.boolean(),
      allowBackgroundColor: z.boolean(),
      minContrastRatio: z.number().min(3).max(21),
    }),
    reason,
  }),

  systemAuditParams: z.object({
    question: z.enum([
      'logins',
      'failedLogins',
      'permissions',
      'commissions',
      'suspensions',
      'advertisements',
      'settings',
      'security',
      'ip',
      'exports',
      'sensitive',
    ]),
  }),
  systemAuditQuery: z.object({
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    app: z.enum(['CUSTOMER', 'VENDOR', 'RIDER', 'ADMIN']).optional(),
    page,
    limit,
  }),

  analyticsParams: z.object({
    section: z.enum([
      'overview',
      'customers',
      'vendors',
      'riders',
      'orders',
      'products',
      'categories',
      'revenue',
      'delivery',
      'geography',
      'advertisements',
      'mining',
    ]),
  }),
  analyticsQuery: z.object({
    from: isoDate.optional(),
    to: isoDate.optional(),
    countyId: z.coerce.number().int().min(1).max(99).optional(),
    subCountyId: z.coerce.number().int().positive().optional(),
    categoryId: z.coerce.number().int().positive().optional(),
    shopId: f.uuid.optional(),
    riderId: f.uuid.optional(),
    productId: f.uuid.optional(),
    status: z
      .enum([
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
      ])
      .optional(),
    granularity: z.enum(['day', 'week', 'month']).optional(),
    minOrders: z.coerce.number().int().min(2).max(1000).optional(),
    dataset: z
      .string()
      .regex(/^[a-zA-Z]+$/)
      .optional(),
  }),
  productSearch: z.object({ q: z.string().trim().min(2).max(60) }),
  runWarehouse: z.strictObject({ full: z.boolean().optional() }),
};
