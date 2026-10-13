'use strict';

/**
 * Categories and subcategories (Section 16). Customers see active ones; admins
 * with `categories.manage` create, edit, disable and - only when nothing uses
 * them - delete them. Commission overrides need `commissions.edit` (Super Admin).
 * Every change is audited.
 */

const db = require('../config/database');
const users = require('../models/user.model');
const audit = require('./audit.service');
const AppError = require('../utils/AppError');
const { publicUrl } = require('../utils/media');

function slugify(name) {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

async function publicTree() {
  const { rows } = await db.query(
    `SELECT c.id, c.name::text AS name, c.slug, c.icon_key,
            coalesce(json_agg(json_build_object('id', s.id, 'name', s.name, 'slug', s.slug) ORDER BY s.sort_order, s.name)
                     FILTER (WHERE s.id IS NOT NULL), '[]') AS subcategories
       FROM categories c
       LEFT JOIN subcategories s ON s.category_id = c.id AND s.is_active
      WHERE c.is_active
      GROUP BY c.id
      ORDER BY c.sort_order, c.name`,
  );
  return rows.map((c) => ({
    id: c.id,
    name: c.name,
    slug: c.slug,
    iconUrl: publicUrl(c.icon_key),
    subcategories: c.subcategories,
  }));
}

async function adminTree() {
  const { rows } = await db.query(
    `SELECT c.id, c.name::text AS name, c.slug, c.description, c.sort_order, c.is_active, c.commission_bps,
            (SELECT count(*) FROM products p WHERE p.category_id = c.id AND p.deleted_at IS NULL) AS product_count,
            (SELECT count(*) FROM shops sh WHERE sh.primary_category_id = c.id) AS shop_count,
            coalesce((SELECT json_agg(json_build_object(
                        'id', s.id, 'name', s.name, 'slug', s.slug, 'isActive', s.is_active, 'sortOrder', s.sort_order,
                        'productCount', (SELECT count(*) FROM products p WHERE p.subcategory_id = s.id AND p.deleted_at IS NULL))
                      ORDER BY s.sort_order, s.name)
                      FROM subcategories s WHERE s.category_id = c.id), '[]') AS subcategories
       FROM categories c
      ORDER BY c.sort_order, c.name`,
  );
  return rows.map((c) => ({
    id: c.id,
    name: c.name,
    slug: c.slug,
    description: c.description,
    sortOrder: c.sort_order,
    isActive: c.is_active,
    commissionBps: c.commission_bps,
    productCount: c.product_count,
    shopCount: c.shop_count,
    subcategories: c.subcategories,
  }));
}

function mapUnique(err, what) {
  if (err && err.code === '23505') throw new AppError('CONFLICT', `A ${what} with this name already exists.`);
  throw err;
}

async function assertCanEditCommission(auth, input) {
  if (input.commissionBps !== undefined && !(await users.hasPermissions(db, auth.userId, ['commissions.edit']))) {
    throw new AppError('FORBIDDEN', 'Changing commission rates needs the commissions.edit permission.');
  }
}

async function createCategory(auth, input, ctx) {
  await assertCanEditCommission(auth, input);
  try {
    return await db.withTransaction(async (c) => {
      const { rows } = await c.query(
        `INSERT INTO categories (name, slug, description, sort_order, commission_bps)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [input.name, slugify(input.name), input.description ?? null, input.sortOrder ?? 0, input.commissionBps ?? null],
      );
      await audit.record(c, {
        actor: await audit.actorFromAuth(c, auth),
        action: 'CATEGORY_CREATED',
        targetType: 'CATEGORY',
        targetId: rows[0].id,
        targetLabel: input.name,
        next: input,
        ctx,
      });
      return rows[0].id;
    });
  } catch (err) {
    return mapUnique(err, 'category');
  }
}

async function updateCategory(auth, id, patch, ctx) {
  await assertCanEditCommission(auth, patch);
  try {
    await db.withTransaction(async (c) => {
      const { rows } = await c.query('SELECT * FROM categories WHERE id = $1 FOR UPDATE', [id]);
      const before = rows[0];
      if (!before) throw new AppError('NOT_FOUND', 'Category not found.');
      const next = {
        name: patch.name ?? before.name,
        description: patch.description !== undefined ? patch.description : before.description,
        sortOrder: patch.sortOrder ?? before.sort_order,
        isActive: patch.isActive ?? before.is_active,
        commissionBps: patch.commissionBps !== undefined ? patch.commissionBps : before.commission_bps,
      };
      await c.query(
        `UPDATE categories SET name = $2, slug = $3, description = $4, sort_order = $5, is_active = $6, commission_bps = $7
          WHERE id = $1`,
        [id, next.name, slugify(next.name), next.description, next.sortOrder, next.isActive, next.commissionBps],
      );
      await audit.record(c, {
        actor: await audit.actorFromAuth(c, auth),
        action: patch.commissionBps !== undefined ? 'CATEGORY_COMMISSION_CHANGED' : 'CATEGORY_UPDATED',
        targetType: 'CATEGORY',
        targetId: id,
        targetLabel: next.name,
        previous: {
          name: before.name,
          description: before.description,
          sortOrder: before.sort_order,
          isActive: before.is_active,
          commissionBps: before.commission_bps,
        },
        next,
        reason: patch.reason ?? null,
        ctx,
      });
    });
  } catch (err) {
    mapUnique(err, 'category');
  }
}

/** Delete only when nothing has ever used it; otherwise it must be disabled (history stays intact). */
async function deleteCategory(auth, id, ctx) {
  await db.withTransaction(async (c) => {
    const { rows } = await c.query('SELECT name FROM categories WHERE id = $1 FOR UPDATE', [id]);
    if (!rows.length) throw new AppError('NOT_FOUND', 'Category not found.');
    const { rows: used } = await c.query(
      `SELECT EXISTS (SELECT 1 FROM products WHERE category_id = $1)
           OR EXISTS (SELECT 1 FROM shops WHERE primary_category_id = $1) AS in_use`,
      [id],
    );
    if (used[0].in_use) throw new AppError('CATEGORY_IN_USE');
    await c.query('DELETE FROM subcategories WHERE category_id = $1', [id]);
    await c.query('DELETE FROM categories WHERE id = $1', [id]);
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'CATEGORY_DELETED',
      targetType: 'CATEGORY',
      targetId: id,
      targetLabel: rows[0].name,
      ctx,
    });
  });
}

async function createSubcategory(auth, categoryId, input, ctx) {
  try {
    return await db.withTransaction(async (c) => {
      const { rows: cat } = await c.query('SELECT name FROM categories WHERE id = $1', [categoryId]);
      if (!cat.length) throw new AppError('NOT_FOUND', 'Category not found.');
      const { rows } = await c.query(
        'INSERT INTO subcategories (category_id, name, slug, sort_order) VALUES ($1, $2, $3, $4) RETURNING id',
        [categoryId, input.name, slugify(input.name), input.sortOrder ?? 0],
      );
      await audit.record(c, {
        actor: await audit.actorFromAuth(c, auth),
        action: 'SUBCATEGORY_CREATED',
        targetType: 'SUBCATEGORY',
        targetId: rows[0].id,
        targetLabel: `${cat[0].name} / ${input.name}`,
        next: input,
        ctx,
      });
      return rows[0].id;
    });
  } catch (err) {
    return mapUnique(err, 'subcategory');
  }
}

async function updateSubcategory(auth, id, patch, ctx) {
  try {
    await db.withTransaction(async (c) => {
      const { rows } = await c.query('SELECT * FROM subcategories WHERE id = $1 FOR UPDATE', [id]);
      const before = rows[0];
      if (!before) throw new AppError('NOT_FOUND', 'Subcategory not found.');
      const next = {
        name: patch.name ?? before.name,
        sortOrder: patch.sortOrder ?? before.sort_order,
        isActive: patch.isActive ?? before.is_active,
      };
      await c.query('UPDATE subcategories SET name = $2, slug = $3, sort_order = $4, is_active = $5 WHERE id = $1', [
        id,
        next.name,
        slugify(next.name),
        next.sortOrder,
        next.isActive,
      ]);
      await audit.record(c, {
        actor: await audit.actorFromAuth(c, auth),
        action: 'SUBCATEGORY_UPDATED',
        targetType: 'SUBCATEGORY',
        targetId: id,
        targetLabel: next.name,
        previous: { name: before.name, sortOrder: before.sort_order, isActive: before.is_active },
        next,
        ctx,
      });
    });
  } catch (err) {
    mapUnique(err, 'subcategory');
  }
}

async function deleteSubcategory(auth, id, ctx) {
  await db.withTransaction(async (c) => {
    const { rows } = await c.query('SELECT name FROM subcategories WHERE id = $1 FOR UPDATE', [id]);
    if (!rows.length) throw new AppError('NOT_FOUND', 'Subcategory not found.');
    const { rows: used } = await c.query('SELECT EXISTS (SELECT 1 FROM products WHERE subcategory_id = $1) AS in_use', [
      id,
    ]);
    if (used[0].in_use) throw new AppError('CATEGORY_IN_USE');
    await c.query('DELETE FROM subcategories WHERE id = $1', [id]);
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'SUBCATEGORY_DELETED',
      targetType: 'SUBCATEGORY',
      targetId: id,
      targetLabel: rows[0].name,
      ctx,
    });
  });
}

module.exports = {
  publicTree,
  adminTree,
  createCategory,
  updateCategory,
  deleteCategory,
  createSubcategory,
  updateSubcategory,
  deleteSubcategory,
  slugify,
};
