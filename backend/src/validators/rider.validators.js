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
    .transform((v) => (v === '' ? undefined : v))
    .optional();

/** "kmfb123a" / "KMFB  123A" -> "KMFB 123A" (Kenyan plates: letters, then digits, optional letter). */
const plateNumber = z
  .string()
  .transform((v) => v.toUpperCase().replace(/\s+/g, ''))
  .refine((v) => /^[A-Z]{2,4}\d{3,4}[A-Z]?$/.test(v), 'Enter the number plate, e.g. KMFB 123A')
  .transform((v) => v.replace(/^([A-Z]+)(\d)/, '$1 $2'));

const vehicleType = z.enum(['MOTORBIKE', 'BICYCLE', 'CAR', 'VAN', 'TUK_TUK'], {
  error: 'vehicleType must be MOTORBIKE, BICYCLE, CAR, VAN or TUK_TUK',
});

const registerRider = z
  .strictObject({
    fullName: f.fullName,
    email: f.email,
    phone: f.kenyanPhone,
    password: f.newPassword,
    nationalId: z
      .string()
      .trim()
      .regex(/^\d{6,9}$/, 'Enter your National ID number (digits only)'),
    vehicleType,
    plateNumber: plateNumber.optional().or(z.literal('').transform(() => undefined)),
    drivingLicenceNo: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{5,15}$/, 'Enter your driving licence number')
      .optional()
      .or(z.literal('').transform(() => undefined)),
    vehicleMake: optionalText(40),
    vehicleColor: optionalText(30),
    countyId: f.countyId,
    subCountyId: f.subCountyId.optional(),
    lat,
    lng,
    acceptTerms: z.stringbool().refine((v) => v === true, 'You must accept the Terms and Privacy Policy'),
    locationConsent: z
      .stringbool()
      .refine((v) => v === true, 'Riders must allow location sharing while online to receive deliveries'),
    deviceId: optionalText(128),
  })
  .refine((b) => b.vehicleType === 'BICYCLE' || (b.plateNumber && b.drivingLicenceNo), {
    message: 'Motorbikes, cars, vans and tuk-tuks need a number plate and driving licence number',
    path: ['plateNumber'],
  });

const updateVehicle = z
  .strictObject({
    vehicleMake: z.string().trim().min(1).max(40).optional(),
    vehicleColor: z.string().trim().min(1).max(30).optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { message: 'Nothing to update' });

const goOnline = z.strictObject({ lat, lng, recordedAt: z.coerce.date().optional() });

const locationBatch = z.strictObject({
  points: z
    .array(
      z.strictObject({
        lat,
        lng,
        recordedAt: z.coerce.date(),
        heading: z.number().min(0).lt(360).optional(),
        speed: z.number().min(0).max(80).optional(), // m/s; 80 m/s = 288 km/h
        accuracy: z.number().min(0).max(10_000).optional(),
      }),
    )
    .min(1)
    .max(20),
});

// ---- Admin -------------------------------------------------------------------
const adminList = z.object({
  status: z.enum(['PENDING_VERIFICATION', 'ACTIVE', 'INACTIVE', 'SUSPENDED']).optional(),
  availability: z.enum(['OFFLINE', 'ONLINE', 'ON_DELIVERY']).optional(),
  q: z.string().trim().min(2).max(80).optional(),
  countyId: f.countyId.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
const mapQuery = z.object({ countyId: f.countyId.optional() });
const nearestQuery = z.object({
  lat,
  lng,
  radiusKm: z.coerce.number().min(0.5).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

module.exports = {
  registerRider,
  updateVehicle,
  goOnline,
  locationBatch,
  adminList,
  mapQuery,
  nearestQuery,
  plateNumber,
};
