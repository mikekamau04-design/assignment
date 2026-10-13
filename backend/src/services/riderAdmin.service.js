'use strict';

/**
 * Admin work on riders: verification, suspension, live map and rider search.
 * Every change is audited in the same transaction (Section 27).
 */

const db = require('../config/database');
const riders = require('../models/rider.model');
const audit = require('./audit.service');
const notifications = require('./notification.service');
const settings = require('./settings.service');
const matching = require('./riderMatching.service');
const storage = require('../providers/storage');
const AppError = require('../utils/AppError');
const { decryptField } = require('../utils/crypto');
const { publicUrl } = require('../utils/media');

function card(r) {
  return {
    id: r.rider_id,
    fullName: r.full_name,
    phone: r.phone_e164,
    photoUrl: publicUrl(r.profile_photo_key),
    status: r.account_status,
    availability: r.availability,
    vehicle: { type: r.vehicle_type, plateNumber: r.plate_number, make: r.vehicle_make, color: r.vehicle_color },
    county: r.county_name,
    rating: { average: r.rating_avg, count: r.rating_count },
    registeredAt: r.rider_created_at,
  };
}

async function list({ status, availability, q, countyId, page, limit }) {
  const like = q ? `%${q.replace(/[\\%_]/g, '\\$&')}%` : null;
  const { rows } = await db.query(
    `SELECT ${riders.RIDER_SELECT}, count(*) OVER () AS total ${riders.RIDER_FROM}
      WHERE ($1::rider_account_status IS NULL OR r.account_status = $1)
        AND ($2::rider_availability IS NULL OR r.availability = $2)
        AND ($3::text IS NULL OR u.full_name ILIKE $3 OR u.email ILIKE $3 OR r.plate_number ILIKE $3 OR u.phone_e164 ILIKE $3)
        AND ($4::smallint IS NULL OR r.county_id = $4)
      ORDER BY r.created_at DESC LIMIT $5 OFFSET $6`,
    [status ?? null, availability ?? null, like, countyId ?? null, limit, (page - 1) * limit],
  );
  return { items: rows.map(card), meta: { page, limit, total: rows[0] ? rows[0].total : 0 } };
}

async function detail(riderId, auth, ctx) {
  return db.withTransaction(async (c) => {
    const r = await riders.findByUserId(c, riderId);
    if (!r) throw new AppError('NOT_FOUND', 'Rider not found.');
    const { rows } = await c.query('SELECT national_id_encrypted FROM riders WHERE user_id = $1', [riderId]);
    const docs = await riders.listDocuments(c, riderId);
    const { rows: history } = await c.query(
      `SELECT count(*) FILTER (WHERE status = 'COMPLETED') AS completed,
              count(*) FILTER (WHERE status = 'CANCELLED_BY_RIDER') AS cancelled,
              count(*) FILTER (WHERE status IN ('DECLINED', 'EXPIRED')) AS declined
         FROM rider_assignments WHERE rider_id = $1`,
      [riderId],
    );
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'RIDER_ID_VIEWED',
      targetType: 'RIDER',
      targetId: riderId,
      targetLabel: r.full_name,
      ctx,
    });
    return {
      ...card(r),
      email: r.email,
      emailVerified: Boolean(r.email_verified_at),
      phoneVerified: Boolean(r.phone_verified_at),
      nationalId: decryptField(rows[0].national_id_encrypted),
      drivingLicenceNo: r.driving_licence_no,
      rejectionReason: r.rejection_reason,
      approvedAt: r.approved_at,
      lastOnlineAt: r.last_online_at,
      location: r.lat !== null ? { lat: r.lat, lng: r.lng, recordedAt: r.location_at } : null,
      deliveries: history[0],
      documents: docs.map((d) => ({
        id: d.id,
        type: d.type,
        mimeType: d.mime_type,
        reviewStatus: d.review_status,
        uploadedAt: d.created_at,
      })),
    };
  });
}

async function documentFile(riderId, docId, auth, ctx) {
  const doc = await db.withTransaction(async (c) => {
    const { rows } = await c.query(
      'SELECT id, type, storage_key, mime_type FROM rider_documents WHERE id = $1 AND rider_id = $2',
      [docId, riderId],
    );
    if (!rows.length) throw new AppError('NOT_FOUND', 'Document not found.');
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'RIDER_DOCUMENT_VIEWED',
      targetType: 'RIDER_DOCUMENT',
      targetId: docId,
      targetLabel: rows[0].type,
      ctx,
    });
    return rows[0];
  });
  return { body: await storage.get('private', doc.storage_key), mime: doc.mime_type, type: doc.type };
}

async function loadForUpdate(c, riderId) {
  const r = await riders.findByUserId(c, riderId, { forUpdate: true });
  if (!r) throw new AppError('NOT_FOUND', 'Rider not found.');
  return r;
}

async function approve(riderId, auth, { note }, ctx) {
  await db.withTransaction(async (c) => {
    const r = await loadForUpdate(c, riderId);
    if (r.account_status !== 'PENDING_VERIFICATION') {
      throw new AppError(
        'INVALID_STATE',
        `Only riders awaiting verification can be approved (this one is ${r.account_status}).`,
      );
    }
    await c.query(
      `UPDATE riders SET account_status = 'ACTIVE', approved_by = $2, approved_at = now(), rejection_reason = NULL
        WHERE user_id = $1`,
      [riderId, auth.userId],
    );
    await c.query(
      `UPDATE rider_documents SET review_status = 'APPROVED', reviewed_by = $2, reviewed_at = now()
        WHERE rider_id = $1 AND review_status = 'PENDING'`,
      [riderId, auth.userId],
    );
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'RIDER_APPROVED',
      targetType: 'RIDER',
      targetId: riderId,
      targetLabel: r.full_name,
      previous: { status: r.account_status },
      next: { status: 'ACTIVE' },
      reason: note ?? null,
      ctx,
    });
    await notifications.notifyUser(c, riderId, {
      app: 'RIDER',
      type: 'RIDER_APPROVED',
      title: 'You are verified',
      body: 'Tap GO ONLINE to start receiving deliveries.',
    });
  });
}

async function reject(riderId, auth, { reason }, ctx) {
  await db.withTransaction(async (c) => {
    const r = await loadForUpdate(c, riderId);
    if (r.account_status !== 'PENDING_VERIFICATION') {
      throw new AppError(
        'INVALID_STATE',
        `Only riders awaiting verification can be rejected (this one is ${r.account_status}).`,
      );
    }
    await c.query(`UPDATE riders SET account_status = 'INACTIVE', rejection_reason = $2 WHERE user_id = $1`, [
      riderId,
      reason,
    ]);
    await c.query(
      `UPDATE rider_documents SET review_status = 'REJECTED', reviewed_by = $2, reviewed_at = now(), review_note = $3
        WHERE rider_id = $1 AND review_status = 'PENDING'`,
      [riderId, auth.userId, reason],
    );
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'RIDER_REJECTED',
      targetType: 'RIDER',
      targetId: riderId,
      targetLabel: r.full_name,
      previous: { status: r.account_status },
      next: { status: 'INACTIVE' },
      reason,
      ctx,
    });
    await notifications.notifyUser(c, riderId, {
      app: 'RIDER',
      type: 'RIDER_REJECTED',
      title: 'Verification needs changes',
      body: reason,
    });
  });
}

async function suspend(riderId, auth, { reason, expiresAt }, ctx) {
  await db.withTransaction(async (c) => {
    const r = await loadForUpdate(c, riderId);
    if (r.account_status !== 'ACTIVE') {
      throw new AppError('INVALID_STATE', `Only active riders can be suspended (this one is ${r.account_status}).`);
    }
    if (r.availability === 'ON_DELIVERY') {
      throw new AppError('RIDER_ON_DELIVERY', 'This rider is carrying a delivery. Reassign it before suspending.');
    }
    await c.query(`UPDATE riders SET account_status = 'SUSPENDED', availability = 'OFFLINE' WHERE user_id = $1`, [
      riderId,
    ]);
    await riders.deleteLocation(c, riderId);
    await c.query(
      `INSERT INTO suspensions (user_id, subject_type, reason, suspended_by, expires_at) VALUES ($1, 'RIDER', $2, $3, $4)`,
      [riderId, reason, auth.userId, expiresAt ?? null],
    );
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'RIDER_SUSPENDED',
      targetType: 'RIDER',
      targetId: riderId,
      targetLabel: r.full_name,
      previous: { status: 'ACTIVE', availability: r.availability },
      next: { status: 'SUSPENDED', availability: 'OFFLINE', expiresAt: expiresAt ?? null },
      reason,
      ctx,
    });
    await notifications.notifyUser(c, riderId, {
      app: 'RIDER',
      type: 'RIDER_SUSPENDED',
      title: 'Your rider account is suspended',
      body: reason,
    });
  });
}

async function reactivate(riderId, auth, { reason }, ctx) {
  await db.withTransaction(async (c) => {
    const r = await loadForUpdate(c, riderId);
    if (r.account_status !== 'SUSPENDED') {
      throw new AppError(
        'INVALID_STATE',
        `Only suspended riders can be reactivated (this one is ${r.account_status}).`,
      );
    }
    await c.query(`UPDATE riders SET account_status = 'ACTIVE' WHERE user_id = $1`, [riderId]);
    await c.query(
      `UPDATE suspensions SET status = 'LIFTED', lifted_by = $2, lifted_at = now(), lift_reason = $3
        WHERE user_id = $1 AND subject_type = 'RIDER' AND status = 'ACTIVE'`,
      [riderId, auth.userId, reason],
    );
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'RIDER_REACTIVATED',
      targetType: 'RIDER',
      targetId: riderId,
      targetLabel: r.full_name,
      previous: { status: 'SUSPENDED' },
      next: { status: 'ACTIVE' },
      reason,
      ctx,
    });
    await notifications.notifyUser(c, riderId, {
      app: 'RIDER',
      type: 'RIDER_REACTIVATED',
      title: 'Your rider account is active again',
      body: 'Go online when you are ready.',
    });
  });
}

/** Live map: riders currently sharing location (never offline riders), optionally in one county. */
async function liveMap({ countyId }) {
  const staleSeconds = Number(await settings.get('delivery.rider_location_stale_seconds'));
  const { rows } = await db.query(
    `SELECT ${riders.RIDER_SELECT},
            (l.recorded_at < now() - make_interval(secs => $2::float8)) AS stale
       ${riders.RIDER_FROM}
      WHERE r.availability IN ('ONLINE', 'ON_DELIVERY') AND l.rider_id IS NOT NULL
        AND ($1::smallint IS NULL OR r.county_id = $1)
      ORDER BY l.recorded_at DESC
      LIMIT 2000`,
    [countyId ?? null, staleSeconds],
  );
  return rows.map((r) => ({
    ...card(r),
    location: { lat: r.lat, lng: r.lng, recordedAt: r.location_at },
    stale: r.stale,
  }));
}

/** Best available riders near a point (for manual assignment and checking coverage). */
async function nearest({ lat, lng, radiusKm, limit }) {
  const rows = await matching.rankAvailableRiders(db, { lat, lng }, { radiusKm, limit });
  return rows.map((r) => ({
    id: r.user_id,
    fullName: r.full_name,
    photoUrl: publicUrl(r.profile_photo_key),
    vehicle: { type: r.vehicle_type, plateNumber: r.plate_number, make: r.vehicle_make, color: r.vehicle_color },
    rating: { average: r.rating_avg, count: r.rating_count },
    distanceKm: Math.round(r.distance_m / 100) / 10,
    acceptanceRate: Math.round(r.acceptance * 100) / 100,
    location: { lat: r.lat, lng: r.lng, recordedAt: r.recorded_at },
    score: Math.round(r.score * 1000) / 1000,
  }));
}

module.exports = { list, detail, documentFile, approve, reject, suspend, reactivate, liveMap, nearest };
