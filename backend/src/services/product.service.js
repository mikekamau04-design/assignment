'use strict';

/**
 * Vendors managing their products (Section 17).
 *
 * Status rules:
 *  - New products are PENDING_APPROVAL when `products.require_approval` is on,
 *    otherwise ACTIVE (or OUT_OF_STOCK with no stock).
 *  - Changing what customers see (name, description, category, photos) sends an
 *    approved product back to PENDING_APPROVAL. Price and stock changes do not.
 *  - Stock reaching 0 makes an ACTIVE product OUT_OF_STOCK; restocking makes it ACTIVE again.
 *  - Vendors may switch ACTIVE <-> INACTIVE (their availability toggle), but never
 *    lift a SUSPENDED status or activate an unapproved product.
 *  - Deleting is a soft delete: past orders still refer to the product.
 */

const db = require('../config/database');
const products = require('../models/product.model');
const vendorService = require('./vendor.service');
const settings = require('./settings.service');
const uploads = require('./upload.service');
const { storeFiles, discardFiles } = require('./fileStore.service');
const AppError = require('../utils/AppError');

const CONTENT_FIELDS = ['name', 'description', 'categoryId', 'subcategoryId'];

async function shopFor(q, userId) {
  const v = await vendorService.load(q, userId);
  if (['SUSPENDED', 'REJECTED', 'INACTIVE'].includes(v.account_status)) {
    throw new AppError('VENDOR_NOT_ACTIVE', 'Your shop cannot manage products in its current state.');
  }
  return v;
}

async function requiresApproval(q) {
  return (await settings.get('products.require_approval', q)) === true;
}

function stockStatus(stock) {
  return stock > 0 ? 'ACTIVE' : 'OUT_OF_STOCK';
}

async function list(userId, { status, q, page, limit }) {
  const v = await vendorService.load(db, userId);
  const like = q ? `%${q.replace(/[\\%_]/g, '\\$&')}%` : null;
  const { rows } = await db.query(
    `SELECT ${products.PRODUCT_SELECT}, count(*) OVER () AS total ${products.PRODUCT_FROM}
      WHERE p.shop_id = $1 AND p.deleted_at IS NULL
        AND ($2::product_status IS NULL OR p.status = $2)
        AND ($3::text IS NULL OR p.name ILIKE $3 OR p.sku ILIKE $3)
      ORDER BY p.updated_at DESC LIMIT $4 OFFSET $5`,
    [v.shop_id, status ?? null, like, limit, (page - 1) * limit],
  );
  return {
    items: rows.map((r) => products.toApi(r, { forVendor: true })),
    meta: { page, limit, total: rows[0] ? rows[0].total : 0 },
  };
}

async function get(userId, productId) {
  const v = await vendorService.load(db, userId);
  const p = await products.findOwned(db, v.shop_id, productId);
  if (!p) throw new AppError('NOT_FOUND', 'Product not found.');
  return products.toApi(p, { forVendor: true });
}

async function create(userId, input) {
  const id = await db.withTransaction(async (c) => {
    const v = await shopFor(c, userId);
    if (!(await products.categoryPairValid(c, input.categoryId, input.subcategoryId))) {
      throw new AppError('INVALID_CATEGORY', 'Choose an active category and one of its subcategories.');
    }
    const status = (await requiresApproval(c)) ? 'PENDING_APPROVAL' : stockStatus(input.stockQuantity);
    const { rows } = await c.query(
      `INSERT INTO products (shop_id, category_id, subcategory_id, name, description, unit_price_cents, stock_qty, sku,
                             status, approved_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::text::product_status,
               CASE WHEN $9::text = 'PENDING_APPROVAL' THEN NULL ELSE now() END)
       RETURNING id`,
      [
        v.shop_id,
        input.categoryId,
        input.subcategoryId,
        input.name,
        input.description ?? null,
        input.priceCents,
        input.stockQuantity,
        input.sku ?? null,
        status,
      ],
    );
    return rows[0].id;
  });
  return get(userId, id);
}

async function update(userId, productId, patch) {
  await db.withTransaction(async (c) => {
    const v = await shopFor(c, userId);
    const p = await products.findOwned(c, v.shop_id, productId, { forUpdate: true });
    if (!p) throw new AppError('NOT_FOUND', 'Product not found.');

    const next = {
      name: patch.name ?? p.name,
      description: patch.description !== undefined ? patch.description : p.description,
      categoryId: patch.categoryId ?? p.category_id,
      subcategoryId: patch.subcategoryId ?? p.subcategory_id,
      priceCents: patch.priceCents ?? p.unit_price_cents,
      stock: patch.stockQuantity ?? p.stock_qty,
      sku: patch.sku !== undefined ? patch.sku : p.sku,
    };
    if (next.stock < p.reserved_qty) {
      throw new AppError(
        'STOCK_BELOW_RESERVED',
        `${p.reserved_qty} are held for unpaid orders; stock cannot go below that.`,
      );
    }
    if (
      (patch.categoryId !== undefined || patch.subcategoryId !== undefined) &&
      !(await products.categoryPairValid(c, next.categoryId, next.subcategoryId))
    ) {
      throw new AppError('INVALID_CATEGORY', 'Choose an active category and one of its subcategories.');
    }

    const contentChanged = CONTENT_FIELDS.some((f) => {
      const current = {
        name: p.name,
        description: p.description,
        categoryId: p.category_id,
        subcategoryId: p.subcategory_id,
      }[f];
      return patch[f] !== undefined && patch[f] !== current;
    });
    const needsApproval = await requiresApproval(c);

    let status = p.status;
    let approved = Boolean(p.approved_at);
    if (contentChanged && needsApproval && status !== 'SUSPENDED') {
      status = 'PENDING_APPROVAL';
      approved = false;
    }
    if (patch.status !== undefined) {
      if (p.status === 'SUSPENDED')
        throw new AppError('PRODUCT_UNAVAILABLE', 'This product was suspended by AfriCart.');
      if (patch.status === 'ACTIVE' && needsApproval && !approved) {
        throw new AppError('INVALID_STATE', 'This product is waiting for approval and cannot be activated yet.');
      }
      if (status !== 'PENDING_APPROVAL') status = patch.status === 'ACTIVE' ? stockStatus(next.stock) : 'INACTIVE';
    } else if (status === 'ACTIVE' || status === 'OUT_OF_STOCK') {
      status = stockStatus(next.stock); // automatic out-of-stock / back-in-stock
    }

    await c.query(
      `UPDATE products SET name = $2, description = $3, category_id = $4, subcategory_id = $5, unit_price_cents = $6,
              stock_qty = $7, sku = $8, status = $9::text::product_status,
              approved_at = CASE WHEN $10 THEN approved_at ELSE NULL END,
              moderation_reason = CASE WHEN $9::text = 'PENDING_APPROVAL' THEN NULL ELSE moderation_reason END
        WHERE id = $1`,
      [
        p.id,
        next.name,
        next.description,
        next.categoryId,
        next.subcategoryId,
        next.priceCents,
        next.stock,
        next.sku,
        status,
        approved,
      ],
    );
  });
  return get(userId, productId);
}

async function remove(userId, productId) {
  await db.withTransaction(async (c) => {
    const v = await vendorService.load(c, userId);
    const p = await products.findOwned(c, v.shop_id, productId, { forUpdate: true });
    if (!p) throw new AppError('NOT_FOUND', 'Product not found.');
    if (p.reserved_qty > 0) throw new AppError('INVALID_STATE', 'This product is in unpaid orders. Try again shortly.');
    await c.query(`UPDATE products SET deleted_at = now(), status = 'INACTIVE' WHERE id = $1`, [p.id]);
    await c.query('DELETE FROM cart_items WHERE product_id = $1', [p.id]);
  });
}

// ---- Images ------------------------------------------------------------------

async function addImages(userId, productId, files, ctx) {
  if (!files.length) throw new AppError('FILE_REQUIRED', 'Attach at least one photo in the "images" field.');
  const v = await shopFor(db, userId);
  const max = Number(await settings.get('products.max_images'));
  const existing = await products.findOwned(db, v.shop_id, productId);
  if (!existing) throw new AppError('NOT_FOUND', 'Product not found.');
  if ((await products.imageCount(db, productId)) + files.length > max) {
    throw new AppError('IMAGE_LIMIT_REACHED', `A product can have at most ${max} photos.`);
  }

  const prepared = [];
  for (const f of files) {
    prepared.push({
      visibility: 'public',
      folder: 'product-images',
      file: await uploads.prepare(f, { kind: 'image', preset: 'product', ctx, userId }),
    });
  }
  const stored = await storeFiles(prepared);
  try {
    await db.withTransaction(async (c) => {
      const p = await products.findOwned(c, v.shop_id, productId, { forUpdate: true });
      if (!p) throw new AppError('NOT_FOUND', 'Product not found.');
      if ((await products.imageCount(c, productId)) + stored.length > max) {
        throw new AppError('IMAGE_LIMIT_REACHED', `A product can have at most ${max} photos.`);
      }
      const { rows } = await c.query(
        'SELECT coalesce(max(sort_order), -1) AS last FROM product_images WHERE product_id = $1',
        [productId],
      );
      let order = rows[0].last;
      for (const s of stored) {
        order += 1;
        await c.query(
          'INSERT INTO product_images (product_id, storage_key, sort_order, width, height) VALUES ($1, $2, $3, $4, $5)',
          [productId, s.key, order, s.file.width, s.file.height],
        );
      }
      // New photos are new content: an approved product is checked again.
      if ((await requiresApproval(c)) && ['ACTIVE', 'OUT_OF_STOCK', 'INACTIVE'].includes(p.status)) {
        await c.query(`UPDATE products SET status = 'PENDING_APPROVAL', approved_at = NULL WHERE id = $1`, [productId]);
      }
    });
  } catch (err) {
    await discardFiles(stored);
    throw err;
  }
  return get(userId, productId);
}

async function removeImage(userId, productId, imageId) {
  const key = await db.withTransaction(async (c) => {
    const v = await vendorService.load(c, userId);
    const p = await products.findOwned(c, v.shop_id, productId, { forUpdate: true });
    if (!p) throw new AppError('NOT_FOUND', 'Product not found.');
    const { rows } = await c.query(
      'DELETE FROM product_images WHERE id = $1 AND product_id = $2 RETURNING storage_key',
      [imageId, productId],
    );
    if (!rows.length) throw new AppError('NOT_FOUND', 'Photo not found.');
    return rows[0].storage_key;
  });
  await discardFiles([{ visibility: 'public', key }]);
  return get(userId, productId);
}

/** Sets the display order; the first photo is the one shown on product cards. */
async function reorderImages(userId, productId, imageIds) {
  await db.withTransaction(async (c) => {
    const v = await vendorService.load(c, userId);
    const p = await products.findOwned(c, v.shop_id, productId, { forUpdate: true });
    if (!p) throw new AppError('NOT_FOUND', 'Product not found.');
    const current = p.images.map((i) => i.id).sort();
    if (JSON.stringify([...imageIds].sort()) !== JSON.stringify(current)) {
      throw new AppError('VALIDATION_ERROR', 'Send every photo id of this product exactly once.');
    }
    for (const [i, id] of imageIds.entries()) {
      await c.query('UPDATE product_images SET sort_order = $3 WHERE id = $1 AND product_id = $2', [id, productId, i]);
    }
  });
  return get(userId, productId);
}

module.exports = { list, get, create, update, remove, addImages, removeImage, reorderImages };
