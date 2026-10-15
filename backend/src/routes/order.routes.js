'use strict';

/**
 * Phase 8 routes:
 *   /orders/...                 customer app (checkout, history, cancel)
 *   /vendors/me/orders/...      vendor app (accept, preparing, ready, reject)
 * Admin order routes are in admin.routes.js.
 */

const { Router } = require('express');
const oc = require('../controllers/order.controller');
const v = require('../validators/order.validators');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { requireApp, requireVerifiedEmail, requireNotSuspended } = require('../middleware/authorize');
const { vendorBranch } = require('../middleware/branch');
const { idempotent } = require('../middleware/idempotency');

const favouriteRoutes = require('./favourites.routes');
const customer = Router();
customer.use(authenticate, requireApp('CUSTOMER'));
customer.post('/quote', validate({ body: v.quote }), oc.quote);
customer.get('/delivery-slots', validate({ query: v.deliverySlots }), oc.deliverySlots);
customer.post(
  '/checkout',
  requireVerifiedEmail,
  requireNotSuspended('CUSTOMER'),
  validate({ body: v.checkout }),
  idempotent('orders.checkout'),
  oc.checkout,
);
customer.get('/', validate({ query: v.customerList }), oc.list);
customer.get('/:id', validate({ params: v.orderParams }), oc.get);
customer.post('/:id/cancel', validate({ params: v.orderParams, body: v.customerCancel }), oc.cancel);
// Order again (UPDATE-9): the past order's items back into the cart.
customer.post(
  '/:id/reorder',
  validate({ params: v.orderParams, body: favouriteRoutes.reorderBody }),
  favouriteRoutes.reorder,
);

// Mounted at /vendors, before /vendors/:slug.
const vendor = Router();
const vendorOnly = [authenticate, requireApp('VENDOR'), vendorBranch]; // X-Shop-Id: which branch
vendor.get('/me/orders', vendorOnly, validate({ query: v.vendorList }), oc.vendorList);
vendor.get('/me/orders/:id', vendorOnly, validate({ params: v.orderParams }), oc.vendorGet);
vendor.post('/me/orders/:id/accept', vendorOnly, validate({ params: v.orderParams, body: v.empty }), oc.vendorAccept);
vendor.post(
  '/me/orders/:id/preparing',
  vendorOnly,
  validate({ params: v.orderParams, body: v.empty }),
  oc.vendorPreparing,
);
vendor.post('/me/orders/:id/ready', vendorOnly, validate({ params: v.orderParams, body: v.empty }), oc.vendorReady);
vendor.post(
  '/me/orders/:id/reject',
  vendorOnly,
  validate({ params: v.orderParams, body: v.vendorReject }),
  oc.vendorReject,
);

module.exports = { customer, vendor };
