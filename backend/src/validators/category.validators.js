'use strict';

const { z } = require('zod');

const name = z.string().trim().min(2).max(60);
const sortOrder = z.number().int().min(0).max(10_000);
const commissionBps = z.number().int().min(0).max(10_000).nullable();
const id = z.coerce.number().int().positive();

module.exports = {
  params: z.object({ id }),
  createCategory: z.strictObject({
    name,
    description: z.string().trim().max(500).nullable().optional(),
    sortOrder: sortOrder.optional(),
    commissionBps: commissionBps.optional(),
  }),
  updateCategory: z
    .strictObject({
      name: name.optional(),
      description: z.string().trim().max(500).nullable().optional(),
      sortOrder: sortOrder.optional(),
      isActive: z.boolean().optional(),
      commissionBps: commissionBps.optional(),
      reason: z.string().trim().max(500).optional(),
    })
    .refine((b) => Object.keys(b).filter((k) => k !== 'reason').length > 0, { message: 'Nothing to update' }),
  createSubcategory: z.strictObject({ name, sortOrder: sortOrder.optional() }),
  updateSubcategory: z
    .strictObject({ name: name.optional(), sortOrder: sortOrder.optional(), isActive: z.boolean().optional() })
    .refine((b) => Object.keys(b).length > 0, { message: 'Nothing to update' }),
};
