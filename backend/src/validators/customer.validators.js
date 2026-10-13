'use strict';

const { z } = require('zod');
const f = require('./common.validators');

const lat = z.coerce.number().min(-90).max(90);
const lng = z.coerce.number().min(-180).max(180);
const optionalText = (max) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

const addressFields = {
  label: z.string().trim().min(1).max(40),
  lat,
  lng,
  countyId: f.countyId.optional(),
  subCountyId: f.subCountyId.nullable().optional(),
  addressLine: z.string().trim().min(3, 'Describe the address (street, building, estate)').max(200),
  landmark: optionalText(120),
  deliveryInstructions: optionalText(300),
  isDefault: z.boolean().optional(),
};

const createAddress = z.strictObject({ ...addressFields, label: addressFields.label.default('Home') });

const updateAddress = z
  .strictObject({
    label: addressFields.label.optional(),
    lat: lat.optional(),
    lng: lng.optional(),
    countyId: addressFields.countyId,
    subCountyId: addressFields.subCountyId,
    addressLine: addressFields.addressLine.optional(),
    landmark: addressFields.landmark,
    deliveryInstructions: addressFields.deliveryInstructions,
    isDefault: addressFields.isDefault,
  })
  .refine((b) => (b.lat === undefined) === (b.lng === undefined), {
    message: 'Send lat and lng together',
    path: ['lat'],
  })
  .refine((b) => Object.keys(b).length > 0, { message: 'Nothing to update' });

const addressParams = z.object({ id: f.uuid });

const resolveLocation = z.strictObject({ lat, lng });

/** Where to search from: a saved address, or the phone's current GPS position. */
const nearbyQuery = z
  .object({
    addressId: f.uuid.optional(),
    lat: lat.optional(),
    lng: lng.optional(),
    q: z.string().trim().min(2).max(80).optional(),
    categoryId: z.coerce.number().int().positive().optional(),
    openNow: z.stringbool().optional(),
    page: z.coerce.number().int().min(1).max(50).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .refine((v) => v.addressId !== undefined || (v.lat !== undefined && v.lng !== undefined), {
    message: 'Provide addressId, or lat and lng',
    path: ['addressId'],
  });

const shopQuery = z
  .object({ addressId: f.uuid.optional(), lat: lat.optional(), lng: lng.optional() })
  .refine((v) => v.addressId !== undefined || (v.lat !== undefined && v.lng !== undefined), {
    message: 'Provide addressId, or lat and lng',
    path: ['addressId'],
  });

const shopParams = z.object({
  slug: z
    .string()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    .max(100),
});

const updateProfile = z
  .strictObject({
    fullName: f.fullName.optional(),
    countyId: f.countyId.optional(),
    subCountyId: f.subCountyId.nullable().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { message: 'Nothing to update' });

/** Adds the phone to an account that has none yet (created with Google). */
const setPhone = z.strictObject({ phone: f.kenyanPhone });

const deviceToken = z.strictObject({
  token: z.string().trim().min(20).max(4096),
  platform: z.enum(['ANDROID', 'IOS', 'WEB']),
});
const deviceTokenRemove = z.strictObject({ token: z.string().trim().min(20).max(4096) });

const deleteAccount = z.strictObject({
  // Accounts created with Google have no password: typing DELETE (while signed in) is enough for them.
  password: f.anyPassword.optional(),
  confirm: z.literal('DELETE', { error: 'Type DELETE to confirm' }),
});

module.exports = {
  setPhone,
  createAddress,
  updateAddress,
  addressParams,
  resolveLocation,
  nearbyQuery,
  shopQuery,
  shopParams,
  updateProfile,
  deviceToken,
  deviceTokenRemove,
  deleteAccount,
};
