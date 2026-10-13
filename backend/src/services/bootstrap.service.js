'use strict';

/**
 * Creates the first Super Admin. Used by `npm run seed:super-admin`.
 * There is deliberately no default admin account or password anywhere in the code.
 */

const db = require('../config/database');
const users = require('../models/user.model');
const audit = require('./audit.service');
const AppError = require('../utils/AppError');
const { hashPassword } = require('../utils/password');

async function createSuperAdmin({ fullName, email, phone, password }) {
  const passwordHash = await hashPassword(password);
  return db.withTransaction(async (c) => {
    if (await users.findByEmail(c, email)) throw new AppError('EMAIL_TAKEN');
    if (await users.findByPhone(c, phone)) throw new AppError('PHONE_TAKEN');

    // Created by the operator at the console, so the email is trusted as verified.
    const user = await users.create(c, { fullName, email, phone, passwordHash, emailVerified: true });
    await users.addRole(c, user.id, 'SUPER_ADMIN');
    await audit.record(c, {
      actor: { ...audit.SYSTEM_ACTOR, name: 'System (setup command)' },
      action: 'SUPER_ADMIN_CREATED',
      targetType: 'USER',
      targetId: user.id,
      targetLabel: email,
      next: { fullName, email, roles: ['SUPER_ADMIN'] },
    });
    return user;
  });
}

async function countSuperAdmins() {
  const { rows } = await db.query(
    `SELECT count(*) AS n FROM user_roles ur JOIN roles r ON r.id = ur.role_id
      JOIN users u ON u.id = ur.user_id
     WHERE r.code = 'SUPER_ADMIN' AND u.deleted_at IS NULL`,
  );
  return rows[0].n;
}

module.exports = { createSuperAdmin, countSuperAdmins };
