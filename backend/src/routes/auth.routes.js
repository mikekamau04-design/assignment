'use strict';

const { Router } = require('express');
const auth = require('../controllers/auth.controller');
const vendorController = require('../controllers/vendor.controller');
const vendorValidators = require('../validators/vendor.validators');
const { registrationUpload } = require('./vendor.routes');
const riderController = require('../controllers/rider.controller');
const riderValidators = require('../validators/rider.validators');
const riderRegistrationUpload = require('./rider.routes').registrationUpload;
const v = require('../validators/auth.validators');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { authLimiters } = require('../middleware/rateLimiter');

const router = Router();

// Public
router.post('/register/customer', authLimiters.register, validate({ body: v.registerCustomer }), auth.registerCustomer);
router.post(
  '/register/vendor',
  authLimiters.register,
  registrationUpload,
  validate({ body: vendorValidators.registerVendor }),
  vendorController.register,
);
router.post(
  '/register/rider',
  authLimiters.register,
  riderRegistrationUpload,
  validate({ body: riderValidators.registerRider }),
  riderController.register,
);
router.post('/login', authLimiters.login, validate({ body: v.login }), auth.login);
router.post('/google', authLimiters.login, validate({ body: v.google }), auth.google);
router.post('/refresh', authLimiters.refresh, validate({ body: v.refresh }), auth.refresh);
router.post('/password/forgot', authLimiters.codes, validate({ body: v.forgotPassword }), auth.forgotPassword);
router.post('/password/reset', authLimiters.codes, validate({ body: v.resetPassword }), auth.resetPassword);

// Signed in (any app)
router.get('/me', authenticate, auth.me);
// Confirms the password again before sensitive actions (money corrections); counts towards lockout.
router.post(
  '/reauthenticate',
  authenticate,
  authLimiters.login,
  validate({ body: v.reauthenticate }),
  auth.reauthenticate,
);
router.post('/logout', authenticate, auth.logout);
router.post('/logout-all', authenticate, auth.logoutAll);
router.get('/sessions', authenticate, auth.listSessions);
router.delete('/sessions/:id', authenticate, validate({ params: v.sessionParams }), auth.revokeSession);
router.post('/email/send-code', authenticate, authLimiters.codes, auth.sendEmailCode);
router.post('/email/verify', authenticate, authLimiters.codes, validate({ body: v.verifyCode }), auth.verifyEmail);
router.post('/phone/send-code', authenticate, authLimiters.codes, auth.sendPhoneCode);
router.post('/phone/verify', authenticate, authLimiters.codes, validate({ body: v.verifyCode }), auth.verifyPhone);
router.post(
  '/password/change',
  authenticate,
  authLimiters.codes,
  validate({ body: v.changePassword }),
  auth.changePassword,
);

module.exports = router;
