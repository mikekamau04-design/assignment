'use strict';

/**
 * Roles & Permissions (Sections 26, 41). Code checks PERMISSIONS, never role
 * names, so a Super Admin can build roles such as "Finance Admin" or "Support".
 *
 *   SUPER_ADMIN                 always holds every permission (cannot be edited)
 *   CUSTOMER / VENDOR / RIDER   app roles: they use app-level rules, not permissions
 *   ADMIN and custom roles      editable; changes apply on the holder's next request
 *
 * Nobody can grant a permission they do not hold themselves (no privilege
 * escalation through role editing). Every change is audited.
 */

const db = require('../../config/database');
const audit = require('../audit.service');
const users = require('../../models/user.model');
const { isStaffRole } = require('../../utils/roles');
const AppError = require('../../utils/AppError');

const LOCKED = ['SUPER_ADMIN', 'CUSTOMER', 'VENDOR', 'RIDER'];

async function permissionsCatalogue() {
  const { rows } = await db.query('SELECT code, area, description FROM permissions ORDER BY area, code');
  return rows;
}

async function list() {
  const { rows } = await db.query(
    `SELECT r.id, r.code, r.name, r.description, r.is_system,
            coalesce((SELECT array_agg(p.code ORDER BY p.code) FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
                       WHERE rp.role_id = r.id), '{}') AS permissions,
            (SELECT count(*)::int FROM user_roles ur JOIN users u ON u.id = ur.user_id
              WHERE ur.role_id = r.id AND u.deleted_at IS NULL) AS holders
       FROM roles r ORDER BY r.is_system DESC, r.code`,
  );
  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    description: r.description,
    isSystem: r.is_system,
    isStaff: isStaffRole(r.code),
    editable: !LOCKED.includes(r.code),
    deletable: !r.is_system && r.holders === 0,
    permissions: r.permissions,
    holders: r.holders,
  }));
}

async function loadRole(q, code) {
  const { rows } = await q.query(
    `SELECT r.*, coalesce((SELECT array_agg(p.code ORDER BY p.code) FROM role_permissions rp
              JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = r.id), '{}') AS permissions
       FROM roles r WHERE r.code = $1 FOR UPDATE OF r`,
    [code],
  );
  if (!rows.length) throw new AppError('NOT_FOUND', 'Role not found.');
  return rows[0];
}

// Money controls stay with the Super Admin role: they can never be given to another role.
const SUPER_ADMIN_ONLY = ['commissions.edit', 'finance.view', 'finance.correct', 'finance.approve', 'finance.audit'];

/** Permissions must exist, and the actor must hold each one they grant. */
async function checkGrantable(q, auth, permissions) {
  const { rows } = await q.query('SELECT code FROM permissions WHERE code = ANY($1::text[])', [permissions]);
  const known = new Set(rows.map((r) => r.code));
  const unknown = permissions.filter((p) => !known.has(p));
  if (unknown.length) throw new AppError('VALIDATION_ERROR', `Unknown permission: ${unknown.join(', ')}.`);
  const reserved = permissions.filter((p) => SUPER_ADMIN_ONLY.includes(p));
  if (reserved.length) {
    throw new AppError('FORBIDDEN', `Only the Super Admin role can hold: ${reserved.join(', ')}.`);
  }
  if (auth.roles.includes('SUPER_ADMIN')) return;
  const own = new Set(await users.getPermissions(q, auth.userId));
  const notHeld = permissions.filter((p) => !own.has(p));
  if (notHeld.length) {
    throw new AppError('FORBIDDEN', `You cannot grant permissions you do not have: ${notHeld.join(', ')}.`);
  }
}

async function setPermissions(q, roleId, permissions) {
  await q.query('DELETE FROM role_permissions WHERE role_id = $1', [roleId]);
  if (permissions.length) {
    await q.query(
      `INSERT INTO role_permissions (role_id, permission_id)
       SELECT $1, id FROM permissions WHERE code = ANY($2::text[])`,
      [roleId, permissions],
    );
  }
}

async function create(auth, { code, name, description, permissions }, ctx) {
  await db.withTransaction(async (c) => {
    if (!isStaffRole(code)) throw new AppError('VALIDATION_ERROR', 'That code is reserved for an app role.');
    const { rows: exists } = await c.query('SELECT 1 FROM roles WHERE code = $1', [code]);
    if (exists.length) throw new AppError('CONFLICT', 'A role with this code already exists.');
    await checkGrantable(c, auth, permissions);
    const { rows } = await c.query(
      'INSERT INTO roles (code, name, description, is_system) VALUES ($1, $2, $3, false) RETURNING id',
      [code, name, description ?? null],
    );
    await setPermissions(c, rows[0].id, permissions);
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'ROLE_CREATED',
      targetType: 'ROLE',
      targetId: code,
      targetLabel: name,
      next: { code, name, description: description ?? null, permissions: [...permissions].sort() },
      ctx,
    });
  });
  return (await list()).find((r) => r.code === code);
}

async function update(code, auth, { name, description, permissions, reason }, ctx) {
  await db.withTransaction(async (c) => {
    const role = await loadRole(c, code);
    if (LOCKED.includes(code)) {
      throw new AppError(
        'INVALID_STATE',
        code === 'SUPER_ADMIN'
          ? 'The Super Admin role always has every permission.'
          : 'App roles have no dashboard permissions.',
      );
    }
    const before = { name: role.name, description: role.description, permissions: role.permissions };
    if (permissions) {
      await checkGrantable(
        c,
        auth,
        permissions.filter((p) => !role.permissions.includes(p)),
      );
      await setPermissions(c, role.id, permissions);
    }
    if (name !== undefined || description !== undefined) {
      await c.query('UPDATE roles SET name = $2, description = $3 WHERE id = $1', [
        role.id,
        name ?? role.name,
        description !== undefined ? description : role.description,
      ]);
    }
    const after = {
      name: name ?? role.name,
      description: description !== undefined ? description : role.description,
      permissions: permissions ? [...permissions].sort() : role.permissions,
    };
    const added = after.permissions.filter((p) => !before.permissions.includes(p));
    const removed = before.permissions.filter((p) => !after.permissions.includes(p));
    if (!added.length && !removed.length && after.name === before.name && after.description === before.description)
      return;
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: added.length || removed.length ? 'ROLE_PERMISSIONS_CHANGED' : 'ROLE_UPDATED',
      targetType: 'ROLE',
      targetId: code,
      targetLabel: after.name,
      previous: { ...before, removed },
      next: { ...after, added },
      reason: reason ?? null,
      ctx,
    });
  });
  return (await list()).find((r) => r.code === code);
}

async function remove(code, auth, ctx) {
  await db.withTransaction(async (c) => {
    const role = await loadRole(c, code);
    if (role.is_system) throw new AppError('INVALID_STATE', 'Built-in roles cannot be deleted.');
    const { rows } = await c.query('SELECT count(*)::int AS n FROM user_roles WHERE role_id = $1', [role.id]);
    if (rows[0].n)
      throw new AppError('INVALID_STATE', `${rows[0].n} account(s) still have this role. Remove it from them first.`);
    await c.query('DELETE FROM role_permissions WHERE role_id = $1', [role.id]);
    await c.query('DELETE FROM roles WHERE id = $1', [role.id]);
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'ROLE_DELETED',
      targetType: 'ROLE',
      targetId: code,
      targetLabel: role.name,
      previous: { name: role.name, permissions: role.permissions },
      ctx,
    });
  });
}

module.exports = { permissionsCatalogue, list, create, update, remove };
