'use strict';

/**
 * Phase 12 routes:
 *   GET  /advertisements?placement=SPLASH|IN_APP&slot=&lat&lng|addressId|subCountyId|countyId
 *        customer app (sign-in optional: the splash shows before sign-in)
 *   POST /advertisements/:id/events     anonymous impression / click / dismissal
 * Admin management routes are in admin.routes.js (/admin/advertisements).
 */

const { Router } = require('express');
const { rateLimit } = require('express-rate-limit');
const ac = require('../controllers/advertisement.controller');
const v = require('../validators/advertisement.validators');
const { validate } = require('../middleware/validate');
const { optionalAuthenticate } = require('../middleware/authenticate');
const config = require('../config');
const AppError = require('../utils/AppError');

// Ad statistics are only useful if they are hard to inflate.
const eventLimiter = rateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip: (req) => config.isTest && req.get('x-test-rate-limit') !== 'on',
  handler: (req, res, next) => next(new AppError('RATE_LIMITED')),
});

// Riders, vendors and admins never receive ads (rider screens must never be interrupted).
const customerOrAnonymous = (req, res, next) => {
  if (req.auth && req.auth.app !== 'CUSTOMER')
    throw new AppError('FORBIDDEN', 'Advertisements are for the customer app.');
  next();
};

const router = Router();
router.get('/', optionalAuthenticate, customerOrAnonymous, validate({ query: v.serve }), ac.serve);
router.post(
  '/:id/events',
  eventLimiter,
  optionalAuthenticate,
  customerOrAnonymous,
  validate({ params: v.params, body: v.event }),
  ac.event,
);

module.exports = router;
