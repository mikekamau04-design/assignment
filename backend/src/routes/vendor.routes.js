'use strict';

/**
 * Vendor self-service: /vendors/shop-name-availability and /vendors/me/...
 * Mounted BEFORE the customer shop-discovery routes (/vendors/nearby, /vendors/:slug).
 * Guards are per route, so customer requests fall through to discovery untouched.
 */

const { Router } = require('express');
const vc = require('../controllers/vendor.controller');
const v = require('../validators/vendor.validators');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { requireApp } = require('../middleware/authorize');
const { vendorBranch } = require('../middleware/branch');
const { uploadFields } = require('../middleware/upload');
const { authLimiters } = require('../middleware/rateLimiter');

const router = Router();
const vendorOnly = [authenticate, requireApp('VENDOR'), vendorBranch]; // X-Shop-Id: which branch
const docFields = [
  { name: 'nationalIdFront', maxCount: 1 },
  { name: 'nationalIdBack', maxCount: 1 },
  { name: 'businessPermit', maxCount: 1 },
];

router.get(
  '/shop-name-availability',
  authLimiters.refresh,
  validate({ query: v.shopNameQuery }),
  vc.shopNameAvailability,
);

router.get('/me', vendorOnly, vc.me);
// Branches: one vendor, several shops (choose one with the X-Shop-Id header)
router.get('/me/branches', vendorOnly, vc.listBranches);
router.post('/me/branches', vendorOnly, validate({ body: v.requestBranch }), vc.requestBranch);
router.patch('/me/shop', vendorOnly, validate({ body: v.updateShop }), vc.updateShop);
router.post('/me/shop/status', vendorOnly, validate({ body: v.setOpen }), vc.setOpen);
router.put('/me/shop/hours', vendorOnly, validate({ body: v.setHours }), vc.setHours);
router.post('/me/shop/logo', vendorOnly, uploadFields([{ name: 'logo', maxCount: 1 }]), vc.uploadLogo);
router.post('/me/shop/banner', vendorOnly, uploadFields([{ name: 'banner', maxCount: 1 }]), vc.uploadBanner);
router.post(
  '/me/shop/location-change-requests',
  vendorOnly,
  validate({ body: v.locationChange }),
  vc.requestLocationChange,
);
router.post('/me/documents', vendorOnly, uploadFields(docFields), vc.addDocuments);
router.get('/me/theme', vendorOnly, vc.getTheme);
router.post('/me/theme/preview', vendorOnly, validate({ body: v.theme }), vc.previewTheme);
router.put('/me/theme', vendorOnly, validate({ body: v.theme }), vc.saveTheme);
router.delete('/me/theme', vendorOnly, vc.resetTheme);

const registrationUpload = uploadFields([...docFields, { name: 'logo', maxCount: 1 }]);

module.exports = { router, registrationUpload };
