'use strict';

const { z } = require('zod');
const f = require('./common.validators');

const appClient = z.enum(['CUSTOMER', 'VENDOR', 'RIDER', 'ADMIN'], {
  error: 'app must be CUSTOMER, VENDOR, RIDER or ADMIN',
});
const deviceId = z.string().trim().max(128).optional();

// strictObject: unknown fields are rejected rather than silently ignored.
const registerCustomer = z.strictObject({
  fullName: f.fullName,
  email: f.email,
  phone: f.kenyanPhone,
  password: f.newPassword,
  countyId: f.countyId,
  subCountyId: f.subCountyId.optional(),
  acceptTerms: z.literal(true, { error: 'You must accept the Terms and Privacy Policy' }),
  locationConsent: z.boolean().default(false),
  marketingConsent: z.boolean().default(false),
  deviceId,
});

const login = z.strictObject({
  identifier: z.string().trim().min(3, 'Enter your email or phone number').max(254),
  password: f.anyPassword,
  app: appClient,
  deviceId,
});

/** Sign in with Google: the ID token from the Google SDK. acceptTerms is needed when it creates an account. */
const google = z.strictObject({
  idToken: z.string().trim().min(100).max(4096),
  app: z.literal('CUSTOMER', { error: 'Sign in with Google is for the customer app' }),
  acceptTerms: z.boolean().optional(),
  deviceId,
});

const refresh = z.strictObject({
  // Optional only for the admin dashboard, which sends its token in an httpOnly cookie.
  refreshToken: z.string().min(20).max(200).optional(),
});

const verifyCode = z.strictObject({ code: f.sixDigitCode });

const forgotPassword = z.strictObject({ email: f.email });

const resetPassword = z.strictObject({
  email: f.email,
  code: f.sixDigitCode,
  newPassword: f.newPassword,
});

const changePassword = z.strictObject({
  currentPassword: f.anyPassword,
  newPassword: f.newPassword,
});

const sessionParams = z.object({ id: f.uuid });

const reauthenticate = z.strictObject({ password: f.anyPassword });

module.exports = {
  reauthenticate,
  google,
  registerCustomer,
  login,
  refresh,
  verifyCode,
  forgotPassword,
  resetPassword,
  changePassword,
  sessionParams,
};
