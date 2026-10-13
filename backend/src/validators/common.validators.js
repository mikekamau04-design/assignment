'use strict';

/** Reusable field rules shared by every validator. */

const { z } = require('zod');
const { normalizeKenyanPhone } = require('../utils/phone');

// A short deny-list of passwords that top every breach list, including Kenya-specific
// favourites. The length + letters + digits rules do the rest.
const COMMON_PASSWORDS = new Set([
  'password1',
  'password123',
  'qwerty123',
  'iloveyou1',
  'abc12345',
  'admin123',
  'welcome1',
  'letmein1',
  'kenya123',
  'kenya2026',
  'nairobi1',
  'nairobi123',
  'mpesa123',
  'safaricom1',
  'africart1',
  'africart123',
]);

const fullName = z
  .string()
  .trim()
  .min(2, 'Enter your full name')
  .max(120, 'Name is too long')
  .regex(/^[\p{L}\p{M}' .-]+$/u, 'Name can only contain letters, spaces, apostrophes, dots and hyphens');

const email = z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address'));

const kenyanPhone = z.string().transform((value, ctx) => {
  const phone = normalizeKenyanPhone(value);
  if (!phone) {
    ctx.addIssue({ code: 'custom', message: 'Enter a valid Kenyan mobile number, e.g. 0712 345 678' });
    return z.NEVER;
  }
  return phone;
});

const newPassword = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters')
  .refine((p) => /\p{L}/u.test(p) && /\d/.test(p), 'Password must contain both letters and numbers')
  .refine((p) => !COMMON_PASSWORDS.has(p.toLowerCase()), 'This password is too common. Choose another.');

// For sign-in we never reveal the password policy - only reject absurd input.
const anyPassword = z.string().min(1, 'Enter your password').max(128);

const sixDigitCode = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'Enter the 6-digit code');

const countyId = z.coerce.number().int().min(1).max(99);
const subCountyId = z.coerce.number().int().positive();

const uuid = z.uuid('Invalid id');

module.exports = { fullName, email, kenyanPhone, newPassword, anyPassword, sixDigitCode, countyId, subCountyId, uuid };
