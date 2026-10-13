'use strict';

/**
 * The signed-in user's own account: profile, push-notification devices, and the
 * Data Protection Act rights to a copy of their data and to erasure.
 */

const { randomUUID } = require('node:crypto');
const db = require('../config/database');
const users = require('../models/user.model');
const sessions = require('../models/session.model');
const locations = require('../models/location.model');
const addressService = require('./address.service');
const securityEvents = require('./securityEvent.service');
const audit = require('./audit.service');
const AppError = require('../utils/AppError');
const { hashPassword, verifyPassword } = require('../utils/password');

// Orders in these states are finished, so they do not block account deletion.
const FINISHED_ORDER_STATES = ['DELIVERED', 'CANCELLED', 'FAILED', 'REFUNDED'];

async function getProfile(userId) {
  const user = await users.findById(db, userId);
  const roles = await users.getRoles(db, userId);
  const { rows } = await db.query(
    `SELECT c.county_id, co.name AS county_name, c.sub_county_id, sc.name AS sub_county_name, c.default_address_id
       FROM customers c
       LEFT JOIN counties co ON co.id = c.county_id
       LEFT JOIN sub_counties sc ON sc.id = c.sub_county_id
      WHERE c.user_id = $1`,
    [userId],
  );
  const customer = rows[0];
  return {
    id: user.id,
    fullName: user.full_name,
    email: user.email,
    phone: user.phone_e164,
    emailVerified: Boolean(user.email_verified_at),
    phoneVerified: Boolean(user.phone_verified_at),
    roles,
    customer: customer
      ? {
          county: customer.county_id ? { id: customer.county_id, name: customer.county_name } : null,
          subCounty: customer.sub_county_id ? { id: customer.sub_county_id, name: customer.sub_county_name } : null,
          defaultAddressId: customer.default_address_id,
        }
      : null,
    createdAt: user.created_at,
  };
}

/** Name and home county. Email / phone changes need re-verification and have their own flow. */
async function updateProfile(userId, patch) {
  await db.withTransaction(async (c) => {
    if (patch.fullName !== undefined) {
      await c.query('UPDATE users SET full_name = $2 WHERE id = $1', [userId, patch.fullName]);
    }
    if (patch.countyId !== undefined || patch.subCountyId !== undefined) {
      const { rows } = await c.query('SELECT county_id FROM customers WHERE user_id = $1 FOR UPDATE', [userId]);
      if (!rows.length) throw new AppError('FORBIDDEN', 'Only customer accounts have a home county.');
      const countyId = patch.countyId ?? rows[0].county_id;
      const subCountyId = patch.subCountyId ?? null;
      if (!(await locations.countyExists(c, countyId))) throw new AppError('INVALID_LOCATION');
      if (subCountyId !== null && !(await locations.subCountyInCounty(c, subCountyId, countyId))) {
        throw new AppError('INVALID_LOCATION', 'The selected sub-county is not in the selected county.');
      }
      await c.query('UPDATE customers SET county_id = $2, sub_county_id = $3 WHERE user_id = $1', [
        userId,
        countyId,
        subCountyId,
      ]);
    }
  });
  return getProfile(userId);
}

async function registerDevice(auth, { token, platform }) {
  // A phone that changes hands moves its push token to the new account.
  await db.query(
    `INSERT INTO device_tokens (user_id, app, platform, fcm_token)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (fcm_token) DO UPDATE
       SET user_id = EXCLUDED.user_id, app = EXCLUDED.app, platform = EXCLUDED.platform, last_seen_at = now()`,
    [auth.userId, auth.app, platform, token],
  );
}

/** Adds the phone to an account created with Google (once; changing a phone goes through support). */
async function setPhone(auth, phone, ctx) {
  try {
    await db.withTransaction(async (c) => {
      const { rows } = await c.query('SELECT phone_e164 FROM users WHERE id = $1 FOR UPDATE', [auth.userId]);
      if (rows[0].phone_e164) throw new AppError('PHONE_ALREADY_SET');
      if (await users.findByPhone(c, phone)) throw new AppError('PHONE_TAKEN');
      await c.query('UPDATE users SET phone_e164 = $2 WHERE id = $1', [auth.userId, phone]);
      await audit.record(c, {
        actor: await audit.actorFromAuth(c, auth),
        action: 'PHONE_ADDED',
        targetType: 'USER',
        targetId: auth.userId,
        ctx,
      });
    });
  } catch (err) {
    if (err && err.code === '23505' && err.constraint === 'users_phone_key') throw new AppError('PHONE_TAKEN');
    throw err;
  }
  return getProfile(auth.userId);
}

async function unregisterDevice(auth, token) {
  await db.query('DELETE FROM device_tokens WHERE user_id = $1 AND fcm_token = $2', [auth.userId, token]);
}

/** Everything the platform holds about this person, in one machine-readable document. */
async function exportData(userId) {
  const profile = await getProfile(userId);
  const [consents, addresses, sessionsList, orders, ratings, devices] = await Promise.all([
    db.query('SELECT type, version, granted_at, withdrawn_at FROM consents WHERE user_id = $1 ORDER BY granted_at', [
      userId,
    ]),
    addressService.list(userId),
    sessions.listActive(db, userId),
    db.query(
      `SELECT order_number, status, total_cents, currency, delivery_address_text, placed_at, delivered_at
         FROM orders WHERE customer_id = $1 ORDER BY placed_at DESC`,
      [userId],
    ),
    db.query('SELECT order_id, shop_id, rider_id, stars, created_at FROM ratings WHERE customer_id = $1', [userId]),
    db.query('SELECT app, platform, created_at, last_seen_at FROM device_tokens WHERE user_id = $1', [userId]),
  ]);
  return {
    exportedAt: new Date().toISOString(),
    profile,
    consents: consents.rows,
    addresses,
    activeSessions: sessionsList.map((s) => ({
      app: s.app,
      ip: s.ip,
      createdAt: s.created_at,
      lastUsedAt: s.last_used_at,
    })),
    devices: devices.rows,
    orders: orders.rows,
    ratings: ratings.rows,
  };
}

/**
 * Right to erasure. The person is anonymised and signed out everywhere; financial
 * records (orders, payments, ledger) are kept, as the law requires, but no longer
 * identify them. Vendor, rider and admin accounts are closed by an admin instead,
 * because they have payouts and legal obligations to settle first.
 */
async function deleteAccount(auth, { password }, ctx) {
  const user = await users.findById(db, auth.userId);
  // Accounts created with Google have no password; the typed DELETE (validated) confirms instead.
  if (user.password_hash && !(await verifyPassword(user.password_hash, password ?? ''))) {
    throw new AppError('INVALID_CREDENTIALS', 'Your password is incorrect.');
  }
  const roles = await users.getRoles(db, auth.userId);
  if (roles.some((r) => r !== 'CUSTOMER')) {
    throw new AppError('ACCOUNT_DELETION_BLOCKED', 'Vendor, rider and admin accounts are closed through support.');
  }
  const { rows: active } = await db.query(
    'SELECT count(*) AS n FROM orders WHERE customer_id = $1 AND NOT (status = ANY($2::order_status[]))',
    [auth.userId, FINISHED_ORDER_STATES],
  );
  if (active[0].n > 0) {
    throw new AppError('ACCOUNT_DELETION_BLOCKED', 'You have orders in progress. Try again once they are completed.');
  }

  const unusablePassword = await hashPassword(randomUUID());
  await db.withTransaction(async (c) => {
    await c.query(
      `UPDATE users
          SET full_name = 'Deleted user', email = $2, phone_e164 = '+254700000000', password_hash = $3, google_sub = NULL,
              profile_photo_key = NULL, status = 'DEACTIVATED', deleted_at = now()
        WHERE id = $1`,
      [auth.userId, `deleted-${auth.userId}@deleted.africart.invalid`, unusablePassword],
    );
    await c.query('DELETE FROM addresses WHERE customer_id = $1', [auth.userId]);
    await c.query('UPDATE customers SET default_address_id = NULL, sub_county_id = NULL WHERE user_id = $1', [
      auth.userId,
    ]);
    await c.query('DELETE FROM device_tokens WHERE user_id = $1', [auth.userId]);
    await c.query('DELETE FROM verification_codes WHERE user_id = $1', [auth.userId]);
    await c.query('DELETE FROM cart WHERE customer_id = $1', [auth.userId]);
    await c.query('UPDATE consents SET withdrawn_at = now() WHERE user_id = $1 AND withdrawn_at IS NULL', [
      auth.userId,
    ]);
    await sessions.revokeAllForUser(c, auth.userId, 'ACCOUNT_DELETED');
  });

  await securityEvents.record({
    type: 'ACCOUNT_DELETED',
    severity: 'INFO',
    ctx,
    userId: auth.userId,
    description: 'Customer deleted their account; personal data was anonymised.',
  });
}

async function publicSettings() {
  const { rows } = await db.query('SELECT key, value FROM settings WHERE is_public ORDER BY key');
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

module.exports = {
  setPhone,
  getProfile,
  updateProfile,
  registerDevice,
  unregisterDevice,
  exportData,
  deleteAccount,
  publicSettings,
};
