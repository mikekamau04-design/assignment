'use strict';

/**
 * Phase 9 routes:
 *   /deliveries/...                  rider app (offers, pickups, hand-over)
 *   /orders/:id/tracking             customer app (live tracking of their own delivery)
 * Admin delivery routes are in admin.routes.js.
 */

const { Router } = require('express');
const dc = require('../controllers/delivery.controller');
const v = require('../validators/delivery.validators');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { requireApp } = require('../middleware/authorize');

const rider = Router();
rider.use(authenticate, requireApp('RIDER'));
rider.get('/offer', dc.offer);
rider.post('/offers/:id/accept', validate({ params: v.offerParams, body: v.empty }), dc.acceptOffer);
rider.post('/offers/:id/decline', validate({ params: v.offerParams, body: v.decline }), dc.declineOffer);
rider.get('/current', dc.current);
rider.get('/history', validate({ query: v.history }), dc.history);
rider.post('/:id/start', validate({ params: v.deliveryParams, body: v.empty }), dc.start);
rider.post('/:id/stops/:stopId/arrived', validate({ params: v.stopParams, body: v.empty }), dc.arrived);
rider.post('/:id/stops/:stopId/picked-up', validate({ params: v.stopParams, body: v.pickedUp }), dc.pickedUp);
rider.post('/:id/depart', validate({ params: v.deliveryParams, body: v.empty }), dc.depart);
rider.post('/:id/complete', validate({ params: v.deliveryParams, body: v.complete }), dc.complete);
rider.post('/:id/fail', validate({ params: v.deliveryParams, body: v.withReason }), dc.fail);
rider.post('/:id/withdraw', validate({ params: v.deliveryParams, body: v.withReason }), dc.withdraw);

// Mounted at /orders.
const customer = Router();
customer.get(
  '/:id/tracking',
  authenticate,
  requireApp('CUSTOMER'),
  validate({ params: v.deliveryParams }),
  dc.tracking,
);

module.exports = { rider, customer };
