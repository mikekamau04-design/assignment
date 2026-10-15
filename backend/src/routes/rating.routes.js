'use strict';

/**
 * Phase 11 routes:
 *   /orders/:id/ratings              customer app: what can be rated; rate shops and the rider
 *   /vendors/:slug/reviews           customer app: a shop's rating summary and visible reviews
 *   /products/:id/reviews            customer app: a product's rating summary and visible reviews
 *   /vendors/me/reviews...           vendor app: ratings received; report a review
 *   /riders/me/ratings...            rider app: ratings received; report a review
 * Admin moderation routes are in admin.routes.js.
 */

const { Router } = require('express');
const rc = require('../controllers/rating.controller');
const v = require('../validators/rating.validators');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { requireApp, requireNotSuspended } = require('../middleware/authorize');
const { vendorBranch } = require('../middleware/branch');

// Mounted at /orders.
const customer = Router();
customer.get('/:id/ratings', authenticate, requireApp('CUSTOMER'), validate({ params: v.orderParams }), rc.forOrder);
customer.post(
  '/:id/ratings',
  authenticate,
  requireApp('CUSTOMER'),
  requireNotSuspended('CUSTOMER'),
  validate({ params: v.orderParams, body: v.submit }),
  rc.submit,
);

// Mounted at /vendors. /me/... must be mounted before /:slug/reviews.
const vendorMe = Router();
const vendorOnly = [authenticate, requireApp('VENDOR'), vendorBranch]; // X-Shop-Id: which branch
vendorMe.get('/me/reviews', vendorOnly, validate({ query: v.list }), rc.vendorReviews);
vendorMe.post('/me/reviews/:id/flag', vendorOnly, validate({ params: v.reviewParams, body: v.flag }), rc.flag);

const shops = Router();
shops.get(
  '/:slug/reviews',
  authenticate,
  requireApp('CUSTOMER'),
  validate({ params: v.shopParams, query: v.list }),
  rc.shopReviews,
);

// Mounted at /riders.
const rider = Router();
const riderOnly = [authenticate, requireApp('RIDER')];
rider.get('/me/ratings', riderOnly, validate({ query: v.list }), rc.riderRatings);
rider.post('/me/reviews/:id/flag', riderOnly, validate({ params: v.reviewParams, body: v.flag }), rc.flag);

// Mounted at /products (UPDATE-10): a product's rating summary and visible reviews.
const products = Router();
products.get(
  '/:id/reviews',
  authenticate,
  requireApp('CUSTOMER'),
  validate({ params: v.productParams, query: v.list }),
  rc.productReviews,
);

module.exports = { customer, vendorMe, shops, rider, products };
