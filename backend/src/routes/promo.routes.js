'use strict';

/**
 * Promo codes (UPDATE-7).
 *   Dashboard, mounted at /admin/promotions (permission promotions.manage):
 *     GET   /admin/promotions?fundedBy&shopId&q&active&page&limit   AfriCart codes and every shop's codes
 *     POST  /admin/promotions                                       a new AfriCart code (AfriCart pays)
 *     PATCH /admin/promotions/:id                                   stop/restart, end date, limit, description
 *   Seller app, mounted at /vendors/me/promo-codes (the current branch, X-Shop-Id):
 *     GET   /vendors/me/promo-codes
 *     POST  /vendors/me/promo-codes                                 a new code for this shop (the shop pays)
 *     PATCH /vendors/me/promo-codes/:id
 * Customers type a code at checkout: POST /orders/quote and /orders/checkout take `promoCode`.
 */

const { Router } = require('express');
const { z } = require('zod');
const db = require('../config/database');
const promos = require('../services/promo.service');
const vendorService = require('../services/vendor.service');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { requireApp, requirePermission } = require('../middleware/authorize');
const { vendorBranch } = require('../middleware/branch');
const { sendSuccess } = require('../utils/response');
const { requestContext } = require('../utils/requestContext');
const f = require('../validators/common.validators');

const wholeShillings = z
  .number()
  .int()
  .positive()
  .max(100_000_000)
  .refine((v) => v % 100 === 0, 'Whole shillings only (e.g. 10000 for KES 100)');
const when = z.iso.datetime({ offset: true });

const create = z
  .strictObject({
    code: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9][A-Za-z0-9-]{2,19}$/, '3 to 20 letters, numbers or dashes, e.g. WELCOME100'),
    // Either a percentage off (with an optional cap) or a fixed amount off.
    percent: z.number().min(1).max(90).multipleOf(0.01).optional(),
    amountCents: wholeShillings.optional(),
    maxDiscountCents: wholeShillings.optional(),
    minOrderCents: wholeShillings.optional(),
    startsAt: when.optional(),
    endsAt: when.optional(),
    maxUses: z.number().int().min(1).max(10_000_000).optional(),
    maxUsesPerCustomer: z.number().int().min(1).max(100).default(1),
    firstOrderOnly: z.boolean().default(false),
    description: z.string().trim().max(200).optional(),
  })
  .refine((b) => (b.percent === undefined) !== (b.amountCents === undefined), {
    message: 'Give either a percentage or an amount off',
    path: ['percent'],
  })
  .refine((b) => b.maxDiscountCents === undefined || b.percent !== undefined, {
    message: 'A maximum discount is only for percentage codes',
    path: ['maxDiscountCents'],
  })
  .refine((b) => !b.endsAt || new Date(b.endsAt) > new Date(b.startsAt || Date.now()), {
    message: 'The end must be after the start',
    path: ['endsAt'],
  });
const update = z
  .strictObject({
    isActive: z.boolean().optional(),
    endsAt: when.nullable().optional(),
    maxUses: z.number().int().min(1).max(10_000_000).nullable().optional(),
    description: z.string().trim().max(200).nullable().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { message: 'Nothing to change' });
const params = z.object({ id: f.uuid });
const list = z.object({
  fundedBy: z.enum(['AFRICART', 'SHOP']).optional(),
  shopId: f.uuid.optional(),
  q: z.string().trim().min(1).max(40).optional(),
  active: z.stringbool().optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// ---- Dashboard ------------------------------------------------------------------------
const admin = Router();
admin.use(requirePermission('promotions.manage'));
admin.get('/', validate({ query: list }), async (req, res) => {
  const { items, meta } = await promos.adminList(
    req.valid.query.q ? { ...req.valid.query, search: req.valid.query.q } : req.valid.query,
  );
  return sendSuccess(res, items, { meta });
});
admin.post('/', validate({ body: create }), async (req, res) =>
  sendSuccess(res, await promos.adminCreate(req.auth, req.valid.body, requestContext(req)), {
    statusCode: 201,
    message: 'Promo code created. AfriCart pays its discounts.',
  }),
);
admin.patch('/:id', validate({ params, body: update }), async (req, res) =>
  sendSuccess(res, await promos.adminUpdate(req.auth, req.valid.params.id, req.valid.body, requestContext(req))),
);

// ---- Seller app (this branch's codes; the shop pays) ----------------------------------
const vendor = Router();
vendor.use(authenticate, requireApp('VENDOR'), vendorBranch);
const shopOf = async (req) => (await vendorService.load(db, req.auth.userId)).shop_id;
// Apps get at most 50 items a page, like every list the apps use.
const vendorList = z.object({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(50),
});
vendor.get('/', validate({ query: vendorList }), async (req, res) => {
  const { items, meta } = await promos.list(db, { shopId: await shopOf(req), ...req.valid.query });
  return sendSuccess(res, items, { meta });
});
vendor.post('/', validate({ body: create }), async (req, res) => {
  const shopId = await shopOf(req);
  const p = await promos.create(db, req.valid.body, { fundedBy: 'SHOP', shopId, actorId: req.auth.userId });
  return sendSuccess(res, promos.view(p), {
    statusCode: 201,
    message: 'Promo code created. Its discounts come off this shop’s earnings.',
  });
});
vendor.patch('/:id', validate({ params, body: update }), async (req, res) => {
  const p = await promos.update(db, req.valid.params.id, req.valid.body, { shopId: await shopOf(req) });
  return sendSuccess(res, promos.view(p));
});

module.exports = { admin, vendor };
