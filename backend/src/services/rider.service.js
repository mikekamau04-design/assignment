'use strict';

/**
 * Riders: registration with documents, the GO ONLINE / GO OFFLINE switch, and
 * live location sharing (Sections 9, 10, 19).
 *
 * Location rules:
 *  - Accepted only while ONLINE or ON_DELIVERY. Going offline deletes the stored
 *    position, so an offline rider is never tracked.
 *  - The app sends batches of points; the server keeps only the newest as the
 *    rider's position, and a breadcrumb trail only during an active delivery.
 *  - The server tells the app how often to report (less often when idle) to
 *    save battery and data.
 */

const db = require('../config/database');
const users = require('../models/user.model');
const riders = require('../models/rider.model');
const vendors = require('../models/vendor.model');
const locations = require('../models/location.model');
const realtime = require('../realtime');
const tokens = require('./token.service');
const verification = require('./verification.service');
const locationService = require('./location.service');
const uploads = require('./upload.service');
const notifications = require('./notification.service');
const settings = require('./settings.service');
const { storeFiles, discardFiles } = require('./fileStore.service');
const { publicUser } = require('./auth.service');
const AppError = require('../utils/AppError');
const { hashPassword } = require('../utils/password');
const { encryptField, blindIndex } = require('../utils/crypto');
const { publicUrl } = require('../utils/media');

const TERMS_VERSION = '2026-09';
const MAX_POINT_AGE_MS = 10 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 2 * 60 * 1000;

const DOCUMENT_FIELDS = [
  ['nationalIdFront', 'NATIONAL_ID_FRONT'],
  ['nationalIdBack', 'NATIONAL_ID_BACK'],
  ['drivingLicence', 'DRIVING_LICENCE'],
  ['vehicleLogbook', 'VEHICLE_LOGBOOK'],
  ['insurance', 'INSURANCE'],
];

async function prepareDocuments(files, ctx, userId = null) {
  const prepared = [];
  for (const [field, type] of DOCUMENT_FIELDS) {
    if (!files[field]) continue;
    prepared.push({
      type,
      visibility: 'private',
      folder: 'rider-documents',
      file: await uploads.prepare(files[field], { kind: 'document', ctx, userId }),
    });
  }
  return prepared;
}

async function register(input, files, ctx) {
  const missing = [];
  if (!files.nationalIdFront || !files.nationalIdBack) missing.push('both sides of your National ID');
  if (!files.profilePhoto) missing.push('a clear profile photo of your face');
  if (input.vehicleType !== 'BICYCLE' && !files.drivingLicence) missing.push('your driving licence');
  if (missing.length) throw new AppError('FILE_REQUIRED', `Please upload ${missing.join(', ')}.`);

  const prepared = await prepareDocuments(files, ctx);
  prepared.push({
    type: 'PROFILE_PHOTO',
    visibility: 'public', // shown to customers during their delivery
    folder: 'rider-photos',
    file: await uploads.prepare(files.profilePhoto, { kind: 'image', preset: 'logo', ctx }),
  });
  const passwordHash = await hashPassword(input.password);
  const idHash = blindIndex('national_id', input.nationalId);

  let stored = [];
  let result;
  try {
    result = await db.withTransaction(async (c) => {
      if (await users.findByEmail(c, input.email)) throw new AppError('EMAIL_TAKEN');
      if (await users.findByPhone(c, input.phone)) throw new AppError('PHONE_TAKEN');
      if (await vendors.nationalIdTaken(c, idHash)) throw new AppError('NATIONAL_ID_TAKEN');
      if (input.plateNumber && (await riders.plateTaken(c, input.plateNumber))) throw new AppError('PLATE_TAKEN');
      if (!(await locations.countyExists(c, input.countyId))) throw new AppError('INVALID_LOCATION');
      if (input.subCountyId && !(await locations.subCountyInCounty(c, input.subCountyId, input.countyId))) {
        throw new AppError('INVALID_LOCATION', 'The selected sub-county is not in the selected county.');
      }
      // Riders register from where they work: the phone's position must be in Kenya. It is not stored.
      await locationService.assertInServiceArea(input.lat, input.lng, c);

      stored = await storeFiles(prepared);
      const photo = stored.find((s) => s.type === 'PROFILE_PHOTO');

      const user = await users.create(c, {
        fullName: input.fullName,
        email: input.email,
        phone: input.phone,
        passwordHash,
      });
      await c.query('UPDATE users SET profile_photo_key = $2 WHERE id = $1', [user.id, photo.key]);
      await users.addRole(c, user.id, 'RIDER');
      await users.addConsents(
        c,
        user.id,
        ['TERMS', 'PRIVACY', 'LOCATION'].map((type) => ({ type, version: TERMS_VERSION })),
        ctx.ip,
      );
      c.afterCommit(() => require('./security/detector.service').evaluate({ trigger: 'REGISTERED', ip: ctx.ip }));
      await c.query(
        `INSERT INTO riders (user_id, vehicle_type, plate_number, driving_licence_no, vehicle_make, vehicle_color,
                             national_id_encrypted, national_id_hash, national_id_last4, county_id, sub_county_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          user.id,
          input.vehicleType,
          input.plateNumber ?? null,
          input.drivingLicenceNo ?? null,
          input.vehicleMake ?? null,
          input.vehicleColor ?? null,
          encryptField(input.nationalId),
          idHash,
          input.nationalId.slice(-4),
          input.countyId,
          input.subCountyId ?? null,
        ],
      );
      for (const doc of stored.filter((s) => s.type !== 'PROFILE_PHOTO')) {
        await riders.insertDocument(c, user.id, {
          type: doc.type,
          key: doc.key,
          mime: doc.file.mime,
          size: doc.file.size,
          sha256: doc.file.sha256,
        });
      }
      await c.query(`INSERT INTO wallets (owner_type, owner_id) VALUES ('RIDER', $1)`, [user.id]);
      await notifications.notifyPermissionHolders(c, 'riders.approve', {
        type: 'RIDER_REGISTERED',
        title: 'New rider registration',
        body: `${input.fullName} (${input.vehicleType.toLowerCase()}) is waiting for verification.`,
        data: { riderId: user.id },
      });

      const emailCode = await verification.issue(c, user, 'EMAIL_VERIFY');
      const issued = await tokens.issueTokens(c, { userId: user.id, app: 'RIDER', ctx, deviceId: input.deviceId });
      return { user, emailCode, tokens: issued.tokens };
    });
  } catch (err) {
    await discardFiles(stored);
    if (err && err.code === '23505') {
      if (err.constraint === 'riders_plate_key') throw new AppError('PLATE_TAKEN');
      if (err.constraint === 'riders_national_id_hash_key') throw new AppError('NATIONAL_ID_TAKEN');
      if (err.constraint === 'users_email_key') throw new AppError('EMAIL_TAKEN');
      if (err.constraint === 'users_phone_key') throw new AppError('PHONE_TAKEN');
    }
    throw err;
  }

  const emailSent = await verification.deliver(result.user, 'EMAIL_VERIFY', result.emailCode);
  return {
    user: publicUser(result.user, ['RIDER']),
    tokens: result.tokens,
    rider: await getMe(result.user.id),
    verification: { emailSent },
  };
}

// -----------------------------------------------------------------------------

async function load(q, userId, opts) {
  const r = await riders.findByUserId(q, userId, opts);
  if (!r) throw new AppError('FORBIDDEN', 'This account is not a rider account.');
  return r;
}

async function pingIntervalSeconds(availability, q = db) {
  if (availability === 'ON_DELIVERY') return Number(await settings.get('delivery.location_ping_seconds', q));
  if (availability === 'ONLINE') return Number(await settings.get('delivery.idle_location_ping_seconds', q));
  return null; // offline: do not send location at all
}

async function getMe(userId) {
  const r = await load(db, userId);
  const docs = await riders.listDocuments(db, userId);
  return {
    status: r.account_status,
    availability: r.availability,
    rejectionReason: r.rejection_reason,
    approvedAt: r.approved_at,
    photoUrl: publicUrl(r.profile_photo_key),
    nationalIdLast4: r.national_id_last4,
    vehicle: {
      type: r.vehicle_type,
      plateNumber: r.plate_number,
      make: r.vehicle_make,
      color: r.vehicle_color,
      drivingLicenceNo: r.driving_licence_no,
    },
    county: { id: r.county_id, name: r.county_name },
    subCounty: r.sub_county_id ? { id: r.sub_county_id, name: r.sub_county_name } : null,
    rating: { average: r.rating_avg, count: r.rating_count },
    lastOnlineAt: r.last_online_at,
    locationSharing: {
      active: r.availability !== 'OFFLINE',
      lastReportedAt: r.location_at,
      reportEverySeconds: await pingIntervalSeconds(r.availability),
    },
    documents: docs.map((d) => ({
      id: d.id,
      type: d.type,
      reviewStatus: d.review_status,
      reviewNote: d.review_note,
      uploadedAt: d.created_at,
    })),
  };
}

/** Cosmetic vehicle details. Plate / licence changes need re-verification through support. */
async function updateVehicle(userId, patch) {
  await load(db, userId);
  await db.query(
    `UPDATE riders SET vehicle_make = coalesce($2, vehicle_make), vehicle_color = coalesce($3, vehicle_color)
      WHERE user_id = $1`,
    [userId, patch.vehicleMake ?? null, patch.vehicleColor ?? null],
  );
  return getMe(userId);
}

async function goOnline(userId, { lat, lng, recordedAt }) {
  await db.withTransaction(async (c) => {
    const r = await load(c, userId, { forUpdate: true });
    if (r.account_status !== 'ACTIVE') {
      throw new AppError(
        'RIDER_NOT_ACTIVE',
        r.account_status === 'SUSPENDED' ? 'Your rider account is suspended. Contact support.' : undefined,
      );
    }
    const { rows: suspended } = await c.query(
      `SELECT 1 FROM suspensions WHERE user_id = $1 AND subject_type = 'RIDER' AND status = 'ACTIVE'
         AND (expires_at IS NULL OR expires_at > now())`,
      [userId],
    );
    if (suspended.length) throw new AppError('ROLE_SUSPENDED');
    if (r.availability === 'ON_DELIVERY') return; // already working
    await locationService.assertInServiceArea(lat, lng, c);
    await c.query(`UPDATE riders SET availability = 'ONLINE', last_online_at = now() WHERE user_id = $1`, [userId]);
    // Use the phone's own GPS fix time when given. Otherwise stamp the point slightly in the
    // past, so the phone's next real points always replace it even if its clock is behind ours.
    const fixTime =
      recordedAt && Math.abs(recordedAt.getTime() - Date.now()) <= MAX_CLOCK_SKEW_MS
        ? recordedAt
        : new Date(Date.now() - MAX_CLOCK_SKEW_MS);
    await riders.upsertLocation(c, userId, { lat, lng, recordedAt: fixTime });
  });
  return getMe(userId);
}

async function goOffline(userId) {
  await db.withTransaction(async (c) => {
    const r = await load(c, userId, { forUpdate: true });
    if (r.availability === 'ON_DELIVERY') throw new AppError('RIDER_ON_DELIVERY');
    await c.query(`UPDATE riders SET availability = 'OFFLINE' WHERE user_id = $1`, [userId]);
    // Privacy: an offline rider has no stored live position.
    await riders.deleteLocation(c, userId);
  });
  return getMe(userId);
}

/**
 * Accepts a batch of GPS points. Implausible points (future timestamps, older
 * than 10 minutes, outside Kenya) are dropped rather than failing the batch,
 * because phones occasionally report glitches.
 */
/**
 * During a delivery: sends the rider's latest position to the people watching the
 * order (customer, its shops, admins) and, once each, tells a shop the rider is
 * approaching and the customer the rider is nearby (setting delivery.arriving_alert_meters).
 */
async function shareProgress(c, deliveryId, point) {
  const meters = Number(await settings.get('delivery.arriving_alert_meters', c));
  const here = 'ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography';
  const { rows } = await c.query(
    `SELECT d.order_id, d.status, d.customer_nearby_notified_at, o.customer_id, o.order_number,
            ST_DWithin(o.delivery_location, ${here}, $4) AS near_customer
       FROM deliveries d JOIN orders o ON o.id = d.order_id WHERE d.id = $1`,
    [deliveryId, point.lat, point.lng, meters],
  );
  const d = rows[0];
  if (!d) return;
  realtime.emitAfterCommit(c, [`order:${d.order_id}`, `order:${d.order_id}:shops`], 'rider:location', {
    orderId: d.order_id,
    deliveryId,
    lat: point.lat,
    lng: point.lng,
    recordedAt: point.recordedAt,
  });

  // Shops the rider is about to reach (not yet arrived, not yet told).
  const { rows: stops } = await c.query(
    `UPDATE delivery_stops st SET approach_notified_at = now()
       FROM order_vendors ov JOIN shops s ON s.id = ov.shop_id
      WHERE st.delivery_id = $1 AND st.type = 'PICKUP' AND st.status IN ('PENDING', 'EN_ROUTE')
        AND st.approach_notified_at IS NULL AND ov.id = st.order_vendor_id
        AND ST_DWithin(st.location, ${here}, $4)
      RETURNING s.vendor_id, ov.id AS order_vendor_id`,
    [deliveryId, point.lat, point.lng, meters],
  );
  for (const st of stops) {
    await notifications.notifyUser(c, st.vendor_id, {
      app: 'VENDOR',
      type: 'RIDER_APPROACHING',
      title: 'Rider arriving soon',
      body: `The rider for order ${d.order_number} is almost at your shop. Have the order and your pickup code ready.`,
      data: { orderVendorId: st.order_vendor_id },
    });
  }

  if (d.status === 'OUT_FOR_DELIVERY' && d.near_customer && !d.customer_nearby_notified_at) {
    await c.query('UPDATE deliveries SET customer_nearby_notified_at = now() WHERE id = $1', [deliveryId]);
    await notifications.notifyUser(c, d.customer_id, {
      app: 'CUSTOMER',
      type: 'RIDER_NEARBY',
      title: 'Your rider is nearby',
      body: 'Your order is almost there. Have your delivery PIN ready.',
      data: { orderId: d.order_id },
    });
  }
}

async function recordLocations(userId, points) {
  const now = Date.now();
  const valid = points
    .filter((p) => {
      const t = p.recordedAt.getTime();
      return (
        t <= now + MAX_CLOCK_SKEW_MS && t >= now - MAX_POINT_AGE_MS && locationService.inKenyaBoundingBox(p.lat, p.lng)
      );
    })
    .sort((a, b) => a.recordedAt - b.recordedAt);

  return db.withTransaction(async (c) => {
    const r = await load(c, userId);
    if (r.availability === 'OFFLINE') throw new AppError('RIDER_OFFLINE');

    if (valid.length) {
      await riders.upsertLocation(c, userId, valid[valid.length - 1]);
      const deliveryId = r.availability === 'ON_DELIVERY' ? await riders.activeDeliveryId(c, userId) : null;
      if (deliveryId) {
        for (const p of valid) {
          await c.query(
            `INSERT INTO delivery_location_pings (delivery_id, rider_id, location, recorded_at)
             VALUES ($1, $2, ST_SetSRID(ST_MakePoint($4, $3), 4326)::geography, $5)`,
            [deliveryId, userId, p.lat, p.lng, p.recordedAt],
          );
        }
        await shareProgress(c, deliveryId, valid[valid.length - 1]);
      }
    }
    return {
      accepted: valid.length,
      rejected: points.length - valid.length,
      reportEverySeconds: await pingIntervalSeconds(r.availability, c),
    };
  });
}

async function addDocuments(userId, files, ctx) {
  const prepared = await prepareDocuments(files, ctx, userId);
  if (!prepared.length) throw new AppError('FILE_REQUIRED', 'Attach at least one document.');
  const stored = await storeFiles(prepared);
  try {
    await db.withTransaction(async (c) => {
      const r = await load(c, userId, { forUpdate: true });
      if (r.account_status === 'SUSPENDED') throw new AppError('RIDER_NOT_ACTIVE', 'Your rider account is suspended.');
      for (const doc of stored) {
        await riders.insertDocument(c, userId, {
          type: doc.type,
          key: doc.key,
          mime: doc.file.mime,
          size: doc.file.size,
          sha256: doc.file.sha256,
        });
      }
      // A rejected application (INACTIVE with a reason) goes back for verification.
      if (r.account_status === 'INACTIVE' && r.rejection_reason) {
        await c.query(
          `UPDATE riders SET account_status = 'PENDING_VERIFICATION', rejection_reason = NULL WHERE user_id = $1`,
          [userId],
        );
        await notifications.notifyPermissionHolders(c, 'riders.approve', {
          type: 'RIDER_RESUBMITTED',
          title: 'Rider resubmitted documents',
          body: `${r.full_name} uploaded new documents for verification.`,
          data: { riderId: userId },
        });
      }
    });
  } catch (err) {
    await discardFiles(stored);
    throw err;
  }
  return getMe(userId);
}

module.exports = {
  register,
  getMe,
  updateVehicle,
  goOnline,
  goOffline,
  recordLocations,
  addDocuments,
  pingIntervalSeconds,
};
