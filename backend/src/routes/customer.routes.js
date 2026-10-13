'use strict';

/**
 * Phase 4 routes:
 *   /customers/me/addresses   saved delivery addresses          (customer app)
 *   /vendors/nearby, /:slug   shops within the shopping radius  (customer app)
 *   /users/me/...             own profile, devices, export, deletion (any app)
 *   /settings/public          business rules the apps display   (public)
 */

const { Router } = require('express');
const c = require('../controllers/customer.controller');
const v = require('../validators/customer.validators');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { requireApp } = require('../middleware/authorize');
const { authLimiters } = require('../middleware/rateLimiter');

const customers = Router();
customers.use(authenticate, requireApp('CUSTOMER'));
customers.get('/me/addresses', c.listAddresses);
customers.post('/me/addresses', validate({ body: v.createAddress }), c.createAddress);
customers.get('/me/addresses/:id', validate({ params: v.addressParams }), c.getAddress);
customers.patch('/me/addresses/:id', validate({ params: v.addressParams, body: v.updateAddress }), c.updateAddress);
customers.delete('/me/addresses/:id', validate({ params: v.addressParams }), c.deleteAddress);

const vendors = Router();
vendors.get('/nearby', authenticate, requireApp('CUSTOMER'), validate({ query: v.nearbyQuery }), c.nearbyShops);
vendors.get(
  '/:slug',
  authenticate,
  requireApp('CUSTOMER'),
  validate({ params: v.shopParams, query: v.shopQuery }),
  c.shopDetail,
);

const users = Router();
users.use(authenticate);
users.get('/me', c.getProfile);
users.patch('/me', validate({ body: v.updateProfile }), c.updateProfile);
users.post('/me/phone', validate({ body: v.setPhone }), c.setPhone);
users.post('/me/device-tokens', validate({ body: v.deviceToken }), c.registerDevice);
users.delete('/me/device-tokens', validate({ body: v.deviceTokenRemove }), c.unregisterDevice);
users.get('/me/export', c.exportData);
users.delete('/me', authLimiters.codes, validate({ body: v.deleteAccount }), c.deleteAccount);

const settings = Router();
settings.get('/public', c.publicSettings);

module.exports = { customers, vendors, users, settings };
