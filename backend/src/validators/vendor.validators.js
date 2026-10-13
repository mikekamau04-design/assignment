'use strict';

const { z } = require('zod');
const f = require('./common.validators');

// Multipart forms send every field as text, so numbers and booleans are coerced.
const lat = z.coerce.number().min(-90).max(90);
const lng = z.coerce.number().min(-180).max(180);
const shopName = z
  .string()
  .trim()
  .min(2, 'Shop name must be at least 2 characters')
  .max(80, 'Shop name must be at most 80 characters')
  .regex(/^[\p{L}\p{M}\p{N} &'.,()-]+$/u, "Shop name can only contain letters, numbers, spaces and & ' . , ( ) -");
const optionalText = (max) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? undefined : v))
    .optional();

// Kenyan National ID numbers are 6-9 digits (older cards are shorter).
const nationalId = z
  .string()
  .trim()
  .regex(/^\d{6,9}$/, 'Enter your National ID number (digits only)');
const kraPin = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[AP]\d{9}[A-Z]$/, 'KRA PIN looks like A123456789B')
  .optional()
  .or(z.literal('').transform(() => undefined));

const registerVendor = z.strictObject({
  fullName: f.fullName,
  email: f.email,
  phone: f.kenyanPhone,
  password: f.newPassword,
  nationalId,
  kraPin,
  businessRegNo: optionalText(40),
  shopName,
  shopDescription: optionalText(1000),
  shopPhone: f.kenyanPhone.optional(),
  categoryId: z.coerce.number().int().positive(),
  lat,
  lng,
  countyId: f.countyId.optional(),
  subCountyId: f.subCountyId.optional(),
  addressText: z.string().trim().min(3, 'Describe where the shop is (street, building, landmark)').max(200),
  acceptTerms: z.stringbool().refine((v) => v === true, 'You must accept the Terms and Privacy Policy'),
  deviceId: optionalText(128),
});

const shopNameQuery = z.object({ name: shopName });

const requestBranch = z.strictObject({
  name: shopName,
  description: optionalText(1000),
  phone: f.kenyanPhone.optional(),
  categoryId: z.coerce.number().int().positive(),
  lat,
  lng,
  countyId: f.countyId.optional(),
  subCountyId: f.subCountyId.optional(),
  addressText: z.string().trim().min(3, 'Describe where the branch is (street, building, landmark)').max(200),
});

const updateShop = z
  .strictObject({
    name: shopName.optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    phone: f.kenyanPhone.optional(),
    categoryId: z.coerce.number().int().positive().optional(),
    lat: lat.optional(),
    lng: lng.optional(),
    countyId: f.countyId.optional(),
    subCountyId: f.subCountyId.optional(),
    addressText: z.string().trim().min(3).max(200).optional(),
  })
  .refine((b) => (b.lat === undefined) === (b.lng === undefined), {
    message: 'Send lat and lng together',
    path: ['lat'],
  })
  .refine((b) => Object.keys(b).length > 0, { message: 'Nothing to update' });

const setOpen = z.strictObject({ isOpen: z.boolean() });

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour HH:MM, e.g. 08:30');
const setHours = z.strictObject({
  hours: z
    .array(
      z
        .strictObject({
          dayOfWeek: z.number().int().min(0).max(6),
          opens: time,
          closes: time,
          closed: z.boolean().default(false),
        })
        .refine((h) => h.closed || h.opens !== h.closes, {
          message: 'Opening and closing times must differ',
          path: ['closes'],
        }),
    )
    .max(7)
    .refine((list) => new Set(list.map((h) => h.dayOfWeek)).size === list.length, 'Each day can appear only once'),
});

const locationChange = z.strictObject({
  lat,
  lng,
  countyId: f.countyId.optional(),
  subCountyId: f.subCountyId.optional(),
  addressText: z.string().trim().min(3).max(200),
  reason: z.string().trim().min(5, 'Explain why the shop is moving').max(500),
});

const color = z
  .string()
  .trim()
  .regex(/^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, 'Use a hex colour like #0F7B5F');
const theme = z
  .strictObject({
    presetId: z.number().int().positive().optional(),
    primaryColor: color.optional(),
    secondaryColor: color.optional(),
    accentColor: color.optional(),
    buttonColor: color.optional(),
    textColor: color.optional(),
    backgroundColor: color.optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { message: 'Choose a preset or at least one colour' });

// ---- Admin -------------------------------------------------------------------
const adminList = z.object({
  status: z.enum(['PENDING_APPROVAL', 'ACTIVE', 'REJECTED', 'SUSPENDED', 'INACTIVE']).optional(),
  q: z.string().trim().min(2).max(80).optional(),
  countyId: f.countyId.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
const vendorParams = z.object({ id: f.uuid });
const documentParams = z.object({ id: f.uuid, docId: f.uuid });
const reason = z.string().trim().min(5, 'Give a reason (at least 5 characters)').max(500);
const approve = z.strictObject({ note: z.string().trim().max(500).optional() });
const reject = z.strictObject({ reason });
const shopParams = z.object({ shopId: f.uuid });
const branchDecision = z
  .strictObject({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(500).optional() })
  .refine((b) => b.decision === 'APPROVE' || (b.note && b.note.length >= 5), {
    message: 'Say why the branch is not approved',
    path: ['note'],
  });
const suspend = z.strictObject({ reason, expiresAt: z.coerce.date().optional() });
const reactivate = z.strictObject({ reason });
const locationRequestList = z.object({ status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).default('PENDING') });
const locationDecision = z.strictObject({ approve: z.boolean(), note: z.string().trim().max(500).optional() });

module.exports = {
  shopParams,
  branchDecision,
  requestBranch,
  registerVendor,
  shopNameQuery,
  updateShop,
  setOpen,
  setHours,
  locationChange,
  theme,
  adminList,
  vendorParams,
  documentParams,
  approve,
  reject,
  suspend,
  reactivate,
  locationRequestList,
  locationDecision,
};
