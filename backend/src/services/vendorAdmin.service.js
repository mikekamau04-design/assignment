'use strict';

/**
 * Admin work on vendors: review, approve, reject, suspend, reactivate, and
 * shop relocation requests. Every change is audited in the same transaction
 * (Section 27), naming exactly which administrator did it.
 */

const db = require('../config/database');
const vendors = require('../models/vendor.model');
const audit = require('./audit.service');
const notifications = require('./notification.service');
const emailProvider = require('../providers/email');
const storage = require('../providers/storage');
const messages = require('./messages');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const { decryptField } = require('../utils/crypto');
const { publicUrl } = require('../utils/media');

async function list({ status, q, countyId, page, limit }) {
  const params = [
    status ?? null,
    q ? `%${q.replace(/[\\%_]/g, '\\$&')}%` : null,
    countyId ?? null,
    limit,
    (page - 1) * limit,
  ];
  // One row per vendor (its first shop); search and county filters also match any branch.
  const where = `WHERE ($1::vendor_status IS NULL OR v.account_status = $1)
                   AND s.id = (SELECT x.id FROM shops x WHERE x.vendor_id = v.user_id AND x.deleted_at IS NULL
                                ORDER BY (x.approval_status = 'APPROVED') DESC, x.created_at LIMIT 1)
                   AND ($2::text IS NULL OR u.full_name ILIKE $2 OR u.email ILIKE $2
                        OR EXISTS (SELECT 1 FROM shops b WHERE b.vendor_id = v.user_id AND b.name ILIKE $2))
                   AND ($3::smallint IS NULL
                        OR EXISTS (SELECT 1 FROM shops b WHERE b.vendor_id = v.user_id AND b.county_id = $3))`;
  const { rows } = await db.query(
    `SELECT ${vendors.VENDOR_SELECT}, count(*) OVER () AS total,
            (SELECT count(*)::int FROM shops b WHERE b.vendor_id = v.user_id AND b.deleted_at IS NULL) AS branches,
            (SELECT count(*)::int FROM shops b WHERE b.vendor_id = v.user_id AND b.approval_status = 'PENDING'
                AND b.deleted_at IS NULL) AS branches_pending
       ${vendors.VENDOR_FROM} ${where}
      ORDER BY v.created_at DESC LIMIT $4 OFFSET $5`,
    params,
  );
  return {
    items: rows.map((r) => ({
      id: r.vendor_id,
      status: r.account_status,
      owner: {
        fullName: r.full_name,
        email: r.email,
        phone: r.phone_e164,
        emailVerified: Boolean(r.email_verified_at),
      },
      shop: { id: r.shop_id, name: r.shop_name, slug: r.slug, category: r.category_name, county: r.county_name },
      branches: { total: r.branches, pending: r.branches_pending },
      registeredAt: r.vendor_created_at,
    })),
    meta: { page, limit, total: rows[0] ? rows[0].total : 0 },
  };
}

async function loadForUpdate(c, vendorId) {
  const v = await vendors.findByUserId(c, vendorId, { forUpdate: true });
  if (!v) throw new AppError('NOT_FOUND', 'Vendor not found.');
  return v;
}

/**
 * Full application for review. Includes the decrypted National ID number, so
 * each viewing is itself audited (who looked at whose ID, and when).
 */
async function detail(vendorId, auth, ctx) {
  return db.withTransaction(async (c) => {
    const v = await vendors.findByUserId(c, vendorId);
    if (!v) throw new AppError('NOT_FOUND', 'Vendor not found.');
    const { rows } = await c.query('SELECT national_id_encrypted FROM vendors WHERE user_id = $1', [vendorId]);
    const docs = await vendors.listDocuments(c, vendorId);
    const actor = await audit.actorFromAuth(c, auth);
    await audit.record(c, {
      actor,
      action: 'VENDOR_ID_VIEWED',
      targetType: 'VENDOR',
      targetId: vendorId,
      targetLabel: v.shop_name,
      ctx,
    });
    return {
      id: v.vendor_id,
      status: v.account_status,
      rejectionReason: v.rejection_reason,
      approvedAt: v.approved_at,
      owner: {
        fullName: v.full_name,
        email: v.email,
        phone: v.phone_e164,
        emailVerified: Boolean(v.email_verified_at),
        phoneVerified: Boolean(v.phone_verified_at),
        nationalId: decryptField(rows[0].national_id_encrypted),
        kraPin: v.kra_pin,
        businessRegNo: v.business_reg_no,
      },
      shop: {
        id: v.shop_id,
        name: v.shop_name,
        slug: v.slug,
        description: v.description,
        category: v.category_name,
        location: { lat: v.lat, lng: v.lng },
        county: v.county_name,
        subCounty: v.sub_county_name,
        address: v.address_text,
        logoUrl: publicUrl(v.logo_key),
      },
      branches: (await vendors.listShops(c, vendorId)).map(require('./vendor.service').branchView),
      documents: docs.map((d) => ({
        id: d.id,
        type: d.type,
        mimeType: d.mime_type,
        sizeBytes: d.size_bytes,
        reviewStatus: d.review_status,
        uploadedAt: d.created_at,
      })),
    };
  });
}

/** Streams a private document to an authorised admin, and audits the viewing. */
async function documentFile(vendorId, docId, auth, ctx) {
  const doc = await db.withTransaction(async (c) => {
    const { rows } = await c.query(
      'SELECT id, type, storage_key, mime_type FROM vendor_documents WHERE id = $1 AND vendor_id = $2',
      [docId, vendorId],
    );
    if (!rows.length) throw new AppError('NOT_FOUND', 'Document not found.');
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'VENDOR_DOCUMENT_VIEWED',
      targetType: 'VENDOR_DOCUMENT',
      targetId: docId,
      targetLabel: rows[0].type,
      ctx,
    });
    return rows[0];
  });
  return { body: await storage.get('private', doc.storage_key), mime: doc.mime_type, type: doc.type };
}

async function sendEmail(to, message) {
  try {
    await emailProvider.send({ to, ...message });
  } catch (err) {
    logger.error({ err }, 'Failed to send vendor decision email');
  }
}

async function approve(vendorId, auth, { note }, ctx) {
  const v = await db.withTransaction(async (c) => {
    const vendor = await loadForUpdate(c, vendorId);
    if (vendor.account_status !== 'PENDING_APPROVAL') {
      throw new AppError(
        'INVALID_STATE',
        `Only pending applications can be approved (this one is ${vendor.account_status}).`,
      );
    }
    await c.query(
      `UPDATE vendors SET account_status = 'ACTIVE', approved_by = $2, approved_at = now(), rejection_reason = NULL
        WHERE user_id = $1`,
      [vendorId, auth.userId],
    );
    // The registered location is now the shop's official location (Section 8).
    await c.query('UPDATE shops SET location_locked_at = now() WHERE id = $1', [vendor.shop_id]);
    await c.query(
      `UPDATE vendor_documents SET review_status = 'APPROVED', reviewed_by = $2, reviewed_at = now()
        WHERE vendor_id = $1 AND review_status = 'PENDING'`,
      [vendorId, auth.userId],
    );
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'VENDOR_APPROVED',
      targetType: 'VENDOR',
      targetId: vendorId,
      targetLabel: vendor.shop_name,
      previous: { status: vendor.account_status },
      next: { status: 'ACTIVE' },
      reason: note ?? null,
      ctx,
    });
    await notifications.notifyUser(c, vendorId, {
      app: 'VENDOR',
      type: 'VENDOR_APPROVED',
      title: 'Your shop is approved',
      body: `${vendor.shop_name} can now go live. Add products and open your shop.`,
      data: { shopId: vendor.shop_id },
    });
    return vendor;
  });
  await sendEmail(v.email, messages.vendorApprovedEmail({ fullName: v.full_name, shopName: v.shop_name }));
}

async function reject(vendorId, auth, { reason }, ctx) {
  const v = await db.withTransaction(async (c) => {
    const vendor = await loadForUpdate(c, vendorId);
    if (vendor.account_status !== 'PENDING_APPROVAL') {
      throw new AppError(
        'INVALID_STATE',
        `Only pending applications can be rejected (this one is ${vendor.account_status}).`,
      );
    }
    await c.query(`UPDATE vendors SET account_status = 'REJECTED', rejection_reason = $2 WHERE user_id = $1`, [
      vendorId,
      reason,
    ]);
    await c.query(
      `UPDATE vendor_documents SET review_status = 'REJECTED', reviewed_by = $2, reviewed_at = now(), review_note = $3
        WHERE vendor_id = $1 AND review_status = 'PENDING'`,
      [vendorId, auth.userId, reason],
    );
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'VENDOR_REJECTED',
      targetType: 'VENDOR',
      targetId: vendorId,
      targetLabel: vendor.shop_name,
      previous: { status: vendor.account_status },
      next: { status: 'REJECTED' },
      reason,
      ctx,
    });
    await notifications.notifyUser(c, vendorId, {
      app: 'VENDOR',
      type: 'VENDOR_REJECTED',
      title: 'Your application needs changes',
      body: reason,
      data: { shopId: vendor.shop_id },
    });
    return vendor;
  });
  await sendEmail(v.email, messages.vendorRejectedEmail({ fullName: v.full_name, shopName: v.shop_name, reason }));
}

/**
 * Suspension (Section 28): the shop disappears from customers and cannot take
 * orders. Existing orders continue. The vendor may still sign in to see why.
 */
async function suspend(vendorId, auth, { reason, expiresAt }, ctx) {
  await db.withTransaction(async (c) => {
    const vendor = await loadForUpdate(c, vendorId);
    if (vendor.account_status !== 'ACTIVE') {
      throw new AppError(
        'INVALID_STATE',
        `Only active vendors can be suspended (this one is ${vendor.account_status}).`,
      );
    }
    await c.query(`UPDATE vendors SET account_status = 'SUSPENDED' WHERE user_id = $1`, [vendorId]);
    await c.query('UPDATE shops SET is_open = false WHERE id = $1', [vendor.shop_id]);
    await c.query(
      `INSERT INTO suspensions (user_id, subject_type, reason, suspended_by, expires_at)
       VALUES ($1, 'VENDOR', $2, $3, $4)`,
      [vendorId, reason, auth.userId, expiresAt ?? null],
    );
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'VENDOR_SUSPENDED',
      targetType: 'VENDOR',
      targetId: vendorId,
      targetLabel: vendor.shop_name,
      previous: { status: 'ACTIVE', isOpen: vendor.is_open },
      next: { status: 'SUSPENDED', isOpen: false, expiresAt: expiresAt ?? null },
      reason,
      ctx,
    });
    await notifications.notifyUser(c, vendorId, {
      app: 'VENDOR',
      type: 'VENDOR_SUSPENDED',
      title: 'Your shop has been suspended',
      body: reason,
      data: { expiresAt: expiresAt ?? null },
    });
  });
}

async function reactivate(vendorId, auth, { reason }, ctx) {
  await db.withTransaction(async (c) => {
    const vendor = await loadForUpdate(c, vendorId);
    if (vendor.account_status !== 'SUSPENDED') {
      throw new AppError(
        'INVALID_STATE',
        `Only suspended vendors can be reactivated (this one is ${vendor.account_status}).`,
      );
    }
    await c.query(`UPDATE vendors SET account_status = 'ACTIVE' WHERE user_id = $1`, [vendorId]);
    await c.query(
      `UPDATE suspensions SET status = 'LIFTED', lifted_by = $2, lifted_at = now(), lift_reason = $3
        WHERE user_id = $1 AND subject_type = 'VENDOR' AND status = 'ACTIVE'`,
      [vendorId, auth.userId, reason],
    );
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'VENDOR_REACTIVATED',
      targetType: 'VENDOR',
      targetId: vendorId,
      targetLabel: vendor.shop_name,
      previous: { status: 'SUSPENDED' },
      next: { status: 'ACTIVE' },
      reason,
      ctx,
    });
    await notifications.notifyUser(c, vendorId, {
      app: 'VENDOR',
      type: 'VENDOR_REACTIVATED',
      title: 'Your shop is active again',
      body: 'Switch your shop to OPEN when you are ready to take orders.',
    });
  });
}

// ---- Shop relocation requests ----------------------------------------------
async function listLocationRequests({ status }) {
  const { rows } = await db.query(
    `SELECT r.id, r.status, r.reason, r.new_address_text, r.created_at, r.review_note,
            ST_Y(r.new_location::geometry) AS new_lat, ST_X(r.new_location::geometry) AS new_lng,
            nc.name AS new_county, s.id AS shop_id, s.name::text AS shop_name, s.address_text AS current_address,
            ST_Y(s.location::geometry) AS current_lat, ST_X(s.location::geometry) AS current_lng,
            round(ST_Distance(s.location, r.new_location)::numeric / 1000, 1) AS move_km
       FROM shop_location_change_requests r
       JOIN shops s ON s.id = r.shop_id
       JOIN counties nc ON nc.id = r.new_county_id
      WHERE r.status = $1
      ORDER BY r.created_at
      LIMIT 200`,
    [status],
  );
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    shop: { id: r.shop_id, name: r.shop_name },
    reason: r.reason,
    current: { address: r.current_address, location: { lat: r.current_lat, lng: r.current_lng } },
    requested: { address: r.new_address_text, county: r.new_county, location: { lat: r.new_lat, lng: r.new_lng } },
    moveKm: r.move_km,
    requestedAt: r.created_at,
    reviewNote: r.review_note,
  }));
}

async function decideLocationRequest(requestId, auth, { approve: ok, note }, ctx) {
  await db.withTransaction(async (c) => {
    const { rows } = await c.query(
      `SELECT r.*, s.name::text AS shop_name, s.vendor_id, s.address_text AS old_address,
              ST_Y(s.location::geometry) AS old_lat, ST_X(s.location::geometry) AS old_lng, s.county_id AS old_county_id,
              ST_Y(r.new_location::geometry) AS new_lat, ST_X(r.new_location::geometry) AS new_lng
         FROM shop_location_change_requests r JOIN shops s ON s.id = r.shop_id
        WHERE r.id = $1 FOR UPDATE OF r, s`,
      [requestId],
    );
    const r = rows[0];
    if (!r) throw new AppError('NOT_FOUND', 'Request not found.');
    if (r.status !== 'PENDING') throw new AppError('INVALID_STATE', 'This request has already been decided.');

    await c.query(
      `UPDATE shop_location_change_requests SET status = $2, reviewed_by = $3, reviewed_at = now(), review_note = $4
        WHERE id = $1`,
      [requestId, ok ? 'APPROVED' : 'REJECTED', auth.userId, note ?? null],
    );
    if (ok) {
      await c.query(
        `UPDATE shops SET location = $2, county_id = $3, sub_county_id = $4, address_text = $5, location_locked_at = now()
          WHERE id = $1`,
        [r.shop_id, r.new_location, r.new_county_id, r.new_sub_county_id, r.new_address_text],
      );
    }
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: ok ? 'SHOP_LOCATION_CHANGE_APPROVED' : 'SHOP_LOCATION_CHANGE_REJECTED',
      targetType: 'SHOP',
      targetId: r.shop_id,
      targetLabel: r.shop_name,
      previous: { address: r.old_address, lat: r.old_lat, lng: r.old_lng, countyId: r.old_county_id },
      next: ok ? { address: r.new_address_text, lat: r.new_lat, lng: r.new_lng, countyId: r.new_county_id } : null,
      reason: note ?? r.reason,
      ctx,
    });
    await notifications.notifyUser(c, r.vendor_id, {
      app: 'VENDOR',
      type: ok ? 'SHOP_LOCATION_CHANGE_APPROVED' : 'SHOP_LOCATION_CHANGE_REJECTED',
      title: ok ? 'Shop location updated' : 'Location change not approved',
      body: ok ? `Your shop now shows at: ${r.new_address_text}` : note || 'Contact support for details.',
    });
  });
}

/** Approves or rejects a branch a vendor asked for. Approved branches become visible to customers. */
async function decideBranch(shopId, auth, { decision, note }, ctx) {
  return db.withTransaction(async (c) => {
    const { rows } = await c.query(
      `SELECT s.id, s.name::text AS name, s.vendor_id, s.approval_status, v.account_status
         FROM shops s JOIN vendors v ON v.user_id = s.vendor_id WHERE s.id = $1 AND s.deleted_at IS NULL FOR UPDATE OF s`,
      [shopId],
    );
    const s = rows[0];
    if (!s) throw new AppError('NOT_FOUND', 'Branch not found.');
    if (s.approval_status !== 'PENDING')
      throw new AppError('INVALID_STATE', 'Only a branch waiting for approval can be decided.');
    const approved = decision === 'APPROVE';
    await c.query(
      `UPDATE shops SET approval_status = $2, approval_note = $3, approved_by = $4, approved_at = CASE WHEN $5 THEN now() END,
                        location_locked_at = CASE WHEN $5 THEN now() ELSE location_locked_at END
        WHERE id = $1`,
      [shopId, approved ? 'APPROVED' : 'REJECTED', note ?? null, auth.userId, approved],
    );
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: approved ? 'BRANCH_APPROVED' : 'BRANCH_REJECTED',
      targetType: 'SHOP',
      targetId: shopId,
      targetLabel: s.name,
      previous: { approvalStatus: 'PENDING' },
      next: { approvalStatus: approved ? 'APPROVED' : 'REJECTED' },
      reason: note ?? null,
      ctx,
    });
    await notifications.notifyUser(c, s.vendor_id, {
      app: 'VENDOR',
      type: approved ? 'BRANCH_APPROVED' : 'BRANCH_REJECTED',
      title: approved ? 'Branch approved' : 'Branch not approved',
      body: approved
        ? `${s.name} is approved. Add products and open it for orders.`
        : `${s.name} was not approved: ${note}`,
      data: { shopId },
    });
    return { id: shopId, approvalStatus: approved ? 'APPROVED' : 'REJECTED' };
  });
}

/** Every shop (each branch) as a map pin, with its state. Shops are public businesses. */
async function mapShops({ countyId }) {
  const { rows } = await db.query(
    `SELECT s.id, s.name::text AS name, s.slug, s.vendor_id, s.approval_status, s.is_open, v.account_status,
            cat.name::text AS category, co.name AS county, s.address_text,
            ST_Y(s.location::geometry) AS lat, ST_X(s.location::geometry) AS lng,
            shop_is_accepting_orders(s.id) AS open_now
       FROM shops s JOIN vendors v ON v.user_id = s.vendor_id
       JOIN categories cat ON cat.id = s.primary_category_id JOIN counties co ON co.id = s.county_id
      WHERE s.deleted_at IS NULL AND ($1::smallint IS NULL OR s.county_id = $1)
      ORDER BY s.name LIMIT 5000`,
    [countyId ?? null],
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    slug: r.slug,
    vendorId: r.vendor_id,
    category: r.category,
    county: r.county,
    address: r.address_text,
    location: { lat: r.lat, lng: r.lng },
    // LIVE (taking orders) | CLOSED | PENDING (account or branch waiting) | SUSPENDED
    state:
      r.account_status !== 'ACTIVE'
        ? r.account_status === 'SUSPENDED'
          ? 'SUSPENDED'
          : 'PENDING'
        : r.approval_status !== 'APPROVED'
          ? 'PENDING'
          : r.open_now
            ? 'LIVE'
            : 'CLOSED',
  }));
}

module.exports = {
  mapShops,
  decideBranch,
  list,
  detail,
  documentFile,
  approve,
  reject,
  suspend,
  reactivate,
  listLocationRequests,
  decideLocationRequest,
};
