'use strict';

/**
 * Product moderation (Section 25): approve, reject, suspend, reinstate and edit.
 * Every decision is audited with the admin's identity and a reason, and the
 * vendor is notified.
 */

const db = require('../config/database');
const products = require('../models/product.model');
const audit = require('./audit.service');
const notifications = require('./notification.service');
const AppError = require('../utils/AppError');

async function list({ status, q, shopId, page, limit }) {
  const like = q ? `%${q.replace(/[\\%_]/g, '\\$&')}%` : null;
  const { rows } = await db.query(
    `SELECT ${products.PRODUCT_SELECT}, s.name::text AS shop_name, s.slug AS shop_slug, count(*) OVER () AS total
       ${products.PRODUCT_FROM}
       JOIN shops s ON s.id = p.shop_id
      WHERE p.deleted_at IS NULL
        AND ($1::product_status IS NULL OR p.status = $1)
        AND ($2::text IS NULL OR p.name ILIKE $2 OR s.name ILIKE $2)
        AND ($3::uuid IS NULL OR p.shop_id = $3)
      ORDER BY p.updated_at ASC
      LIMIT $4 OFFSET $5`,
    [status ?? null, like, shopId ?? null, limit, (page - 1) * limit],
  );
  return {
    items: rows.map((r) => ({
      ...products.toApi(r, { forVendor: true }),
      shop: { id: r.shop_id, name: r.shop_name, slug: r.shop_slug },
    })),
    meta: { page, limit, total: rows[0] ? rows[0].total : 0 },
  };
}

async function loadForUpdate(c, id) {
  const p = await products.findById(c, id, { forUpdate: true });
  if (!p || p.deleted_at) throw new AppError('NOT_FOUND', 'Product not found.');
  const { rows } = await c.query('SELECT vendor_id FROM shops WHERE id = $1', [p.shop_id]);
  return { ...p, vendor_id: rows[0].vendor_id };
}

const liveStatus = (p) => (p.stock_qty > p.reserved_qty ? 'ACTIVE' : 'OUT_OF_STOCK');

async function decide(id, auth, ctx, { allowedFrom, action, reason, apply, notice }) {
  await db.withTransaction(async (c) => {
    const p = await loadForUpdate(c, id);
    if (!allowedFrom.includes(p.status)) {
      throw new AppError('INVALID_STATE', `This product is ${p.status}; that action is not possible.`);
    }
    const next = await apply(c, p);
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action,
      targetType: 'PRODUCT',
      targetId: id,
      targetLabel: p.name,
      previous: { status: p.status },
      next: { status: next },
      reason: reason ?? null,
      ctx,
    });
    await notifications.notifyUser(c, p.vendor_id, {
      app: 'VENDOR',
      type: action,
      title: notice.title,
      body: notice.body(p),
      data: { productId: id },
    });
  });
}

function approve(id, auth, { note }, ctx) {
  return decide(id, auth, ctx, {
    allowedFrom: ['PENDING_APPROVAL'],
    action: 'PRODUCT_APPROVED',
    reason: note,
    notice: { title: 'Product approved', body: (p) => `"${p.name}" is now visible to customers.` },
    apply: async (c, p) => {
      const status = liveStatus(p);
      await c.query(
        `UPDATE products SET status = $2, approved_at = now(), approved_by = $3, moderation_reason = NULL WHERE id = $1`,
        [id, status, auth.userId],
      );
      return status;
    },
  });
}

/** Rejected products become INACTIVE with the reason; editing them resubmits for review. */
function reject(id, auth, { reason }, ctx) {
  return decide(id, auth, ctx, {
    allowedFrom: ['PENDING_APPROVAL'],
    action: 'PRODUCT_REJECTED',
    reason,
    notice: { title: 'Product needs changes', body: (p) => `"${p.name}": ${reason}` },
    apply: async (c) => {
      await c.query(
        `UPDATE products SET status = 'INACTIVE', approved_at = NULL, moderation_reason = $2 WHERE id = $1`,
        [id, reason],
      );
      return 'INACTIVE';
    },
  });
}

function suspend(id, auth, { reason }, ctx) {
  return decide(id, auth, ctx, {
    allowedFrom: ['PENDING_APPROVAL', 'ACTIVE', 'INACTIVE', 'OUT_OF_STOCK'],
    action: 'PRODUCT_SUSPENDED',
    reason,
    notice: { title: 'Product suspended', body: (p) => `"${p.name}" was hidden by AfriCart: ${reason}` },
    apply: async (c) => {
      await c.query(`UPDATE products SET status = 'SUSPENDED', moderation_reason = $2 WHERE id = $1`, [id, reason]);
      await c.query('DELETE FROM cart_items WHERE product_id = $1', [id]);
      return 'SUSPENDED';
    },
  });
}

function reinstate(id, auth, { reason }, ctx) {
  return decide(id, auth, ctx, {
    allowedFrom: ['SUSPENDED'],
    action: 'PRODUCT_REINSTATED',
    reason,
    notice: { title: 'Product reinstated', body: (p) => `"${p.name}" is visible to customers again.` },
    apply: async (c, p) => {
      const status = liveStatus(p);
      await c.query(
        `UPDATE products SET status = $2, approved_at = now(), approved_by = $3, moderation_reason = NULL WHERE id = $1`,
        [id, status, auth.userId],
      );
      return status;
    },
  });
}

/** Admin corrections (e.g. a misleading name). Keeps the current status. */
async function edit(id, auth, patch, ctx) {
  await db.withTransaction(async (c) => {
    const p = await loadForUpdate(c, id);
    const next = {
      name: patch.name ?? p.name,
      description: patch.description !== undefined ? patch.description : p.description,
      categoryId: patch.categoryId ?? p.category_id,
      subcategoryId: patch.subcategoryId ?? p.subcategory_id,
    };
    if (!(await products.categoryPairValid(c, next.categoryId, next.subcategoryId))) {
      throw new AppError('INVALID_CATEGORY', 'Choose an active category and one of its subcategories.');
    }
    await c.query(
      'UPDATE products SET name = $2, description = $3, category_id = $4, subcategory_id = $5 WHERE id = $1',
      [id, next.name, next.description, next.categoryId, next.subcategoryId],
    );
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'PRODUCT_EDITED_BY_ADMIN',
      targetType: 'PRODUCT',
      targetId: id,
      targetLabel: p.name,
      previous: {
        name: p.name,
        description: p.description,
        categoryId: p.category_id,
        subcategoryId: p.subcategory_id,
      },
      next,
      reason: patch.reason,
      ctx,
    });
    await notifications.notifyUser(c, p.vendor_id, {
      app: 'VENDOR',
      type: 'PRODUCT_EDITED_BY_ADMIN',
      title: 'AfriCart edited one of your products',
      body: `"${next.name}": ${patch.reason}`,
      data: { productId: id },
    });
  });
}

module.exports = { list, approve, reject, suspend, reinstate, edit };
