'use strict';

/**
 * Scheduled delivery (UPDATE-8): one-hour slots ("deliver tomorrow 10:00–11:00").
 * A slot is offered only when every shop in the order is open for that whole hour by
 * its weekly opening hours (database function shop_open_for_slot). Shops without
 * opening hours can only take orders for now.
 */

const settings = require('./settings.service');
const AppError = require('../utils/AppError');

const HOUR_MS = 60 * 60 * 1000;
const nairobiDay = (d) => new Date(d.getTime() + 3 * HOUR_MS).toISOString().slice(0, 10);

async function limits(q) {
  return {
    maxDays: Number(await settings.get('delivery.schedule_max_days', q)),
    minLeadMinutes: Number(await settings.get('delivery.schedule_min_lead_minutes', q)),
    dispatchLeadMinutes: Number(await settings.get('delivery.scheduled_dispatch_lead_minutes', q)),
  };
}

/** Shops in the order that have not set opening hours (they cannot take scheduled orders). */
async function shopsWithoutHours(q, shopIds) {
  const { rows } = await q.query(
    `SELECT s.id, s.name::text AS name FROM shops s
      WHERE s.id = ANY($1::uuid[]) AND NOT EXISTS (SELECT 1 FROM shop_operating_hours h WHERE h.shop_id = s.id AND NOT h.is_closed)`,
    [shopIds],
  );
  return rows;
}

/** The slot starts every shop can serve, from the earliest allowed to the furthest ahead. */
async function availableSlots(q, shopIds) {
  const l = await limits(q);
  if (!shopIds.length) return { ...l, slots: [], shopsWithoutHours: [] };
  const missing = await shopsWithoutHours(q, shopIds);
  if (missing.length) return { ...l, slots: [], shopsWithoutHours: missing };
  const { rows } = await q.query(
    `SELECT g AS start
       FROM generate_series(date_trunc('hour', now() + make_interval(mins => $2) + interval '59 minutes'),
                            now() + make_interval(days => $3), interval '1 hour') g
      WHERE NOT EXISTS (SELECT 1 FROM unnest($1::uuid[]) AS sid WHERE NOT shop_open_for_slot(sid, g))
      ORDER BY g`,
    [shopIds, l.minLeadMinutes, l.maxDays],
  );
  return { ...l, slots: rows.map((r) => new Date(r.start)), shopsWithoutHours: [] };
}

/** The API view: slots grouped by Nairobi day. */
function slotsView(found) {
  const days = new Map();
  for (const start of found.slots) {
    const day = nairobiDay(start);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push({ start: start.toISOString(), end: new Date(start.getTime() + HOUR_MS).toISOString() });
  }
  return {
    maxDays: found.maxDays,
    minLeadMinutes: found.minLeadMinutes,
    days: [...days.entries()].map(([date, slots]) => ({ date, slots })),
    // Why there may be no slots at all.
    shopsWithoutHours: found.shopsWithoutHours.map((s) => ({ shopId: s.id, name: s.name })),
  };
}

/** Checks a chosen slot (at checkout, inside its transaction). Returns the slot start. */
async function checkSlot(q, shopIds, deliverAt) {
  const start = new Date(deliverAt);
  if (start.getUTCMinutes() !== 0 || start.getUTCSeconds() !== 0 || start.getUTCMilliseconds() !== 0) {
    throw new AppError('SLOT_UNAVAILABLE', 'Delivery slots start on the hour.');
  }
  const found = await availableSlots(q, shopIds);
  if (found.shopsWithoutHours.length) {
    throw new AppError(
      'SLOT_UNAVAILABLE',
      `${found.shopsWithoutHours.map((s) => s.name).join(', ')} only take${found.shopsWithoutHours.length === 1 ? 's' : ''} orders for now (no opening hours set).`,
    );
  }
  if (!found.slots.some((s) => s.getTime() === start.getTime())) {
    throw new AppError('SLOT_UNAVAILABLE', 'That delivery time is no longer available. Choose another.');
  }
  return start;
}

module.exports = { limits, availableSlots, slotsView, checkSlot, HOUR_MS };
