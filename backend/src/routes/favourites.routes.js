'use strict';

/**
 * Favourites and order again (UPDATE-9), customer app only.
 *   GET    /customers/me/favourites?addressId        saved products and shops (newest first)
 *   GET    /customers/me/favourites/ids              just the ids (for the hearts)
 *   PUT    /customers/me/favourites/products/:id     save (again is fine)
 *   DELETE /customers/me/favourites/products/:id
 *   PUT    /customers/me/favourites/shops/:id
 *   DELETE /customers/me/favourites/shops/:id
 *   POST   /orders/:id/reorder { addressId? }        a past order's items back into the cart
 */

const { Router } = require('express');
const { z } = require('zod');
const favourites = require('../services/favourites.service');
const addressService = require('../services/address.service');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { requireApp } = require('../middleware/authorize');
const { sendSuccess } = require('../utils/response');
const f = require('../validators/common.validators');

const params = z.object({ id: f.uuid });
const where = z.object({ addressId: f.uuid.optional() });
const origin = (req, addressId) => (addressId ? addressService.originFor(req.auth.userId, addressId) : null);

const router = Router();
router.use(authenticate, requireApp('CUSTOMER'));
router.get('/', validate({ query: where }), async (req, res) =>
  sendSuccess(res, await favourites.list(req.auth.userId, await origin(req, req.valid.query.addressId))),
);
router.get('/ids', async (req, res) => sendSuccess(res, await favourites.ids(req.auth.userId)));
router.put('/products/:id', validate({ params }), async (req, res) => {
  await favourites.addProduct(req.auth.userId, req.valid.params.id);
  return sendSuccess(res, await favourites.ids(req.auth.userId), { message: 'Saved to your favourites.' });
});
router.delete('/products/:id', validate({ params }), async (req, res) => {
  await favourites.removeProduct(req.auth.userId, req.valid.params.id);
  return sendSuccess(res, await favourites.ids(req.auth.userId), { message: 'Removed from your favourites.' });
});
router.put('/shops/:id', validate({ params }), async (req, res) => {
  await favourites.addShop(req.auth.userId, req.valid.params.id);
  return sendSuccess(res, await favourites.ids(req.auth.userId), { message: 'Saved to your favourites.' });
});
router.delete('/shops/:id', validate({ params }), async (req, res) => {
  await favourites.removeShop(req.auth.userId, req.valid.params.id);
  return sendSuccess(res, await favourites.ids(req.auth.userId), { message: 'Removed from your favourites.' });
});

/** Mounted on the customer orders router: POST /orders/:id/reorder. */
async function reorder(req, res) {
  const result = await favourites.reorder(
    req.auth.userId,
    req.valid.params.id,
    await origin(req, req.valid.body.addressId),
  );
  const message = !result.added.length
    ? 'None of these items can be ordered now.'
    : result.skipped.length
      ? 'Added to your cart. Some items could not be added.'
      : 'Added to your cart.';
  return sendSuccess(res, result, { message });
}

module.exports = { router, reorder, reorderBody: z.strictObject({ addressId: f.uuid.optional() }), params };
