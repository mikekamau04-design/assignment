'use strict';

/**
 * Stock moves for one order line (UPDATE-6). A line is a product, or one option of a
 * product (size, weight, colour...). Option stock lives on the option row; a trigger
 * keeps the product's totals, so the product's status (ACTIVE / OUT_OF_STOCK) and every
 * "in stock" check keep working from the product row.
 *
 * Low-stock alerts: when stock left for sale falls to the product's
 * low_stock_threshold, the vendor is told once; the alert re-arms when restocked above it.
 */

const notifications = require('./notification.service');

/**
 * Changes stock on hand and/or stock held for unpaid orders.
 * @param line { productId, optionId? }
 * @param change { stock = 0, reserved = 0 } amounts to add (negative to remove)
 */
async function move(q, { productId, optionId = null }, { stock = 0, reserved = 0 }) {
  if (optionId) {
    await q.query(
      `UPDATE product_options SET stock_qty = stock_qty + $3, reserved_qty = reserved_qty + $4
        WHERE id = $1 AND product_id = $2`,
      [optionId, productId, stock, reserved],
    );
  } else {
    await q.query('UPDATE products SET stock_qty = stock_qty + $2, reserved_qty = reserved_qty + $3 WHERE id = $1', [
      productId,
      stock,
      reserved,
    ]);
  }
  if (stock !== 0) await syncStatus(q, productId);
}

/** Sold out <-> back in stock, from the product's total stock. Hidden or suspended products are left alone. */
async function syncStatus(q, productId) {
  await q.query(
    `UPDATE products SET status = CASE
         WHEN status = 'ACTIVE' AND stock_qty <= 0 THEN 'OUT_OF_STOCK'::product_status
         WHEN status = 'OUT_OF_STOCK' AND stock_qty > 0 THEN 'ACTIVE'::product_status
         ELSE status END
      WHERE id = $1`,
    [productId],
  );
}

/** Stock left for sale on a line, the product's alert level, and who to tell. */
async function lineLevel(q, { productId, optionId = null }) {
  const { rows } = await q.query(
    `SELECT p.name, p.low_stock_threshold, s.vendor_id, s.id AS shop_id, s.name::text AS shop_name, o.label AS option_label,
            CASE WHEN o.id IS NULL THEN p.stock_qty - p.reserved_qty ELSE o.stock_qty - o.reserved_qty END AS available
       FROM products p
       JOIN shops s ON s.id = p.shop_id
       LEFT JOIN product_options o ON o.id = $2 AND o.product_id = p.id
      WHERE p.id = $1`,
    [productId, optionId],
  );
  return rows[0] || null;
}

/** After a sale: tell the vendor once when a line falls to its low-stock level. */
async function alertIfLow(q, line) {
  const l = await lineLevel(q, line);
  if (!l || l.low_stock_threshold <= 0 || l.available > l.low_stock_threshold) return false;
  const { rows } = await q.query(
    `INSERT INTO low_stock_alerts (product_id, option_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id`,
    [line.productId, line.optionId ?? null],
  );
  if (!rows.length) return false; // already told
  const what = l.option_label ? `${l.name} (${l.option_label})` : l.name;
  await notifications.notifyUser(q, l.vendor_id, {
    app: 'VENDOR',
    type: 'LOW_STOCK',
    title: l.available <= 0 ? 'Sold out' : 'Running low',
    body:
      l.available <= 0
        ? `${what} at ${l.shop_name} is sold out. Add stock so customers can order it again.`
        : `${what} at ${l.shop_name}: only ${l.available} left.`,
    data: { productId: line.productId, optionId: line.optionId ?? null, shopId: l.shop_id },
  });
  return true;
}

/** After restocking: alerts for lines above their level again are cleared (so the next drop is reported). */
async function rearmAlerts(q, productId) {
  await q.query(
    `DELETE FROM low_stock_alerts a
      USING products p
      WHERE a.product_id = $1 AND p.id = a.product_id
        AND (CASE WHEN a.option_id IS NULL THEN p.stock_qty - p.reserved_qty
                  ELSE (SELECT o.stock_qty - o.reserved_qty FROM product_options o WHERE o.id = a.option_id) END)
            > p.low_stock_threshold`,
    [productId],
  );
}

module.exports = { move, syncStatus, alertIfLow, rearmAlerts };
