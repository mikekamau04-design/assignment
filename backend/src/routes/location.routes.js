'use strict';

const { Router } = require('express');
const { z } = require('zod');
const locations = require('../controllers/location.controller');
const customer = require('../controllers/customer.controller');
const { resolveLocation } = require('../validators/customer.validators');
const { validate } = require('../middleware/validate');
const { authLimiters } = require('../middleware/rateLimiter');
const { countyId } = require('../validators/common.validators');

const router = Router();

router.get('/counties', locations.listCounties);
router.get('/counties/:countyId/sub-counties', validate({ params: z.object({ countyId }) }), locations.listSubCounties);
// Public (the app checks service availability before sign-up). Coordinates are not stored.
router.post('/resolve', authLimiters.refresh, validate({ body: resolveLocation }), customer.resolveLocation);

module.exports = router;
