'use strict';

/**
 * Advertisement create/edit arrive as multipart/form-data (they carry the image),
 * so every field is a string and is coerced here.
 */

const { z } = require('zod');
const f = require('./common.validators');

const page = z.coerce.number().int().min(1).max(1000).default(1);
const limit = z.coerce.number().int().min(1).max(100).default(20);
const date = z.coerce.date({ error: 'Enter a valid date and time' });
const reason = z.string().trim().min(3).max(500);

const placement = z.enum(['SPLASH', 'IN_APP']);
const slot = z.enum(['HOME', 'FEED', 'CATEGORY']);
const actionType = z.enum(['NONE', 'URL', 'SHOP', 'PRODUCT', 'CATEGORY']);

// "47,1" or ["47","1"] or "[47,1]" -> [47, 1]
const idList = (max, of) =>
  z.preprocess((v) => {
    if (v === undefined || v === null) return undefined;
    if (Array.isArray(v)) return v;
    const s = String(v).trim();
    if (s === '') return [];
    if (s.startsWith('[')) {
      try {
        return JSON.parse(s);
      } catch {
        return s;
      }
    }
    return s.split(',');
  }, z.array(of).max(max));
const subCountyIds = idList(100, z.coerce.number().int().min(1));
const countyIds = z.preprocess(
  (v) => {
    if (v === undefined || v === null) return undefined;
    if (Array.isArray(v)) return v;
    const s = String(v).trim();
    if (s === '') return [];
    if (s.startsWith('[')) {
      try {
        return JSON.parse(s);
      } catch {
        return s;
      }
    }
    return s.split(',');
  },
  z.array(z.coerce.number().int().min(1).max(99)).max(47),
);

const fields = {
  title: z.string().trim().min(2).max(80),
  description: z.string().trim().max(300).optional(),
  placement,
  inAppSlot: slot.optional(),
  targeting: z.enum(['NATIONWIDE', 'COUNTY', 'SUB_COUNTY']).default('NATIONWIDE'),
  countyIds: countyIds.optional(),
  subCountyIds: subCountyIds.optional(),
  actionType: actionType.optional(),
  actionValue: z.string().trim().min(1).max(500).optional(),
  startsAt: date,
  endsAt: date,
  displaySeconds: z.coerce.number().int().min(1).max(30).optional(),
  isDismissible: z.stringbool().optional(),
  priority: z.coerce.number().int().min(-100).max(100).optional(),
};

const actionPairs = (b) => !b.actionType || b.actionType === 'NONE' || b.actionValue !== undefined;

module.exports = {
  create: z
    .strictObject(fields)
    .refine(actionPairs, { message: 'Give the link or target for the action', path: ['actionValue'] }),
  update: z.strictObject({
    ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.optional()])),
    targeting: z.enum(['NATIONWIDE', 'COUNTY', 'SUB_COUNTY']).optional(),
    reason: reason.optional(),
  }),
  params: z.object({ id: f.uuid }),
  status: z.strictObject({ reason: reason.optional() }),
  list: z.object({
    status: z.enum(['DRAFT', 'ACTIVE', 'INACTIVE', 'ARCHIVED']).optional(),
    state: z.enum(['LIVE', 'SCHEDULED', 'EXPIRED']).optional(),
    placement: placement.optional(),
    countyId: z.coerce.number().int().min(1).max(99).optional(),
    q: z.string().trim().min(1).max(80).optional(),
    page,
    limit,
  }),
  stats: z.object({ from: date.optional(), to: date.optional() }),

  // Customer app
  serve: z
    .object({
      placement,
      slot: slot.optional(),
      lat: z.coerce.number().min(-90).max(90).optional(),
      lng: z.coerce.number().min(-180).max(180).optional(),
      addressId: f.uuid.optional(),
      countyId: z.coerce.number().int().min(1).max(99).optional(),
      subCountyId: z.coerce.number().int().min(1).optional(),
    })
    .refine((q) => (q.lat === undefined) === (q.lng === undefined), { message: 'Send both lat and lng', path: ['lat'] })
    .refine((q) => q.placement !== 'IN_APP' || q.slot, { message: 'In-app ads need a slot', path: ['slot'] }),
  event: z.strictObject({
    event: z.enum(['IMPRESSION', 'CLICK', 'DISMISS']),
    countyId: z.number().int().min(1).max(99).nullable().optional(),
    subCountyId: z.number().int().min(1).nullable().optional(),
  }),
};
