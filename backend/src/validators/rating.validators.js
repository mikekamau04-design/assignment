'use strict';

const { z } = require('zod');
const f = require('./common.validators');

const page = z.coerce.number().int().min(1).max(1000).default(1);
const limit = z.coerce.number().int().min(1).max(50).default(20);
const stars = z.number().int('Stars must be a whole number').min(1, 'At least 1 star').max(5, 'At most 5 stars');
const review = z.string().max(1000, 'Keep the review under 1000 characters').optional();
const reason = z.string().trim().min(5, 'Give a reason (at least 5 characters)').max(500);

module.exports = {
  orderParams: z.object({ id: f.uuid }),
  submit: z.strictObject({
    shops: z
      .array(z.strictObject({ shopId: f.uuid, stars, review }))
      .max(10)
      .default([])
      .refine((a) => new Set(a.map((s) => s.shopId)).size === a.length, 'Each shop can be rated once'),
    // Products received in the order (UPDATE-10).
    products: z
      .array(z.strictObject({ productId: f.uuid, stars, review }))
      .max(50)
      .default([])
      .refine((a) => new Set(a.map((p) => p.productId)).size === a.length, 'Each product can be reviewed once'),
    rider: z.strictObject({ stars, review }).optional(),
  }),
  shopParams: z.object({
    slug: z
      .string()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      .max(100),
  }),
  list: z.object({ stars: z.coerce.number().int().min(1).max(5).optional(), page, limit }),
  reviewParams: z.object({ id: f.uuid }),
  productParams: z.object({ id: f.uuid }),
  flag: z.strictObject({ reason }),

  // Admin
  adminList: z.object({
    status: z.enum(['VISIBLE', 'HIDDEN', 'FLAGGED']).optional(),
    target: z.enum(['SHOP', 'RIDER', 'PRODUCT']).optional(),
    stars: z.coerce.number().int().min(1).max(5).optional(),
    shopId: f.uuid.optional(),
    riderId: f.uuid.optional(),
    withReview: z.stringbool().optional(),
    page,
    limit: z.coerce.number().int().min(1).max(100).default(20),
  }),
  moderate: z.strictObject({ reason }),
};
