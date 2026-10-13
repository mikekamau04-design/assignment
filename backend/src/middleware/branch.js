'use strict';

/**
 * Branches: a vendor can run several shops. The seller app says which one it is
 * working on with the `X-Shop-Id` header; without it, the vendor's first
 * (approved) shop is used, so older app versions keep working.
 *
 * The branch is checked against the signed-in vendor (a vendor can never act on
 * another vendor's shop) and kept for the rest of the request, where
 * vendor.model.findByUserId picks it up.
 */

const { AsyncLocalStorage } = require('node:async_hooks');
const db = require('../config/database');
const AppError = require('../utils/AppError');
const { annotate } = require('../docs/annotate');

const store = new AsyncLocalStorage();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const vendorBranch = annotate(
  async (req, res, next) => {
    const id = req.get('x-shop-id');
    if (!id || !req.auth || req.auth.app !== 'VENDOR') return store.run({ shopId: null }, next);
    if (!UUID.test(id)) throw new AppError('VALIDATION_ERROR', 'X-Shop-Id must be a shop id.');
    const { rows } = await db.query('SELECT 1 FROM shops WHERE id = $1 AND vendor_id = $2 AND deleted_at IS NULL', [
      id,
      req.auth.userId,
    ]);
    if (!rows.length) throw new AppError('FORBIDDEN', 'That branch does not belong to this account.');
    return store.run({ shopId: id }, next);
  },
  { errors: ['FORBIDDEN'] },
);

/** The branch chosen for this request (null = the vendor's first approved shop). */
const currentShopId = () => (store.getStore() ? store.getStore().shopId : null);

module.exports = { vendorBranch, currentShopId };
