'use strict';

/** Rider app: /riders/me/... */

const { Router } = require('express');
const rc = require('../controllers/rider.controller');
const v = require('../validators/rider.validators');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { requireApp } = require('../middleware/authorize');
const { uploadFields } = require('../middleware/upload');
const { rateLimit } = require('express-rate-limit');
const config = require('../config');
const AppError = require('../utils/AppError');

const router = Router();
router.use(authenticate, requireApp('RIDER'));

const docUpload = uploadFields(rc.DOC_FIELDS.map((name) => ({ name, maxCount: 1 })));

// A healthy app sends at most one batch every few seconds; far more means a bug or abuse.
const locationLimiter = rateLimit({
  windowMs: 60_000,
  limit: 30,
  keyGenerator: (req) => `rider-location:${req.auth.userId}`,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip: (req) => config.isTest && req.get('x-test-rate-limit') !== 'on',
  handler: (req, res, next) => next(new AppError('RATE_LIMITED', 'Location updates are being sent too often.')),
});

router.get('/me', rc.me);
router.patch('/me/vehicle', validate({ body: v.updateVehicle }), rc.updateVehicle);
router.post('/me/online', validate({ body: v.goOnline }), rc.goOnline);
router.post('/me/offline', rc.goOffline);
router.post('/me/location', locationLimiter, validate({ body: v.locationBatch }), rc.recordLocations);
router.post('/me/documents', docUpload, rc.addDocuments);

const registrationUpload = uploadFields([...rc.DOC_FIELDS, 'profilePhoto'].map((name) => ({ name, maxCount: 1 })));

module.exports = { router, registrationUpload };
