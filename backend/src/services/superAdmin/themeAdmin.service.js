'use strict';

/**
 * Super Admin control over vendor themes (Section 57): view vendor themes, reset
 * or disable one, manage the predefined presets and the platform default, and
 * decide what vendors may customise. Presets must pass the same accessibility
 * (contrast) checks as vendor themes, so no option can make a shop unreadable.
 */

const db = require('../../config/database');
const audit = require('../audit.service');
const theme = require('../theme.service');
const settingsAdmin = require('./settingsAdmin.service');
const AppError = require('../../utils/AppError');
const { normalizeHex } = require('../../utils/color');

const COLS = ['primary_color', 'secondary_color', 'accent_color', 'button_color', 'text_color', 'background_color'];
const colorsOf = (r) => Object.fromEntries(theme.FIELDS.map((f, i) => [f, r[COLS[i]]]));

async function overview() {
  const [presets, policy, vendorThemes] = await Promise.all([
    db.query('SELECT * FROM theme_presets ORDER BY is_default DESC, is_active DESC, name'),
    theme.policy(),
    db.query(
      `SELECT vt.*, s.name::text AS shop_name, s.slug, p.name AS preset_name, u.full_name AS updated_by_name
         FROM vendor_themes vt JOIN shops s ON s.id = vt.shop_id
         LEFT JOIN theme_presets p ON p.id = vt.preset_id
         LEFT JOIN users u ON u.id = vt.updated_by
        ORDER BY vt.is_disabled DESC, vt.updated_at DESC`,
    ),
  ]);
  return {
    policy,
    presets: presets.rows.map((p) => ({
      id: p.id,
      name: p.name,
      isDefault: p.is_default,
      isActive: p.is_active,
      colors: colorsOf(p),
    })),
    vendorThemes: vendorThemes.rows.map((v) => ({
      shopId: v.shop_id,
      shopName: v.shop_name,
      shopSlug: v.slug,
      preset: v.preset_name,
      colors: colorsOf(v),
      passes: v.contrast_report && v.contrast_report.passes !== false,
      isDisabled: v.is_disabled,
      disabledReason: v.disabled_reason,
      updatedAt: v.updated_at,
      updatedBy: v.updated_by_name,
    })),
  };
}

async function auditTheme(c, auth, action, shopId, shopName, extra, ctx) {
  await audit.record(c, {
    actor: await audit.actorFromAuth(c, auth),
    action,
    targetType: 'SHOP_THEME',
    targetId: shopId,
    targetLabel: shopName,
    ...extra,
    ctx,
  });
}

async function shopRow(c, shopId) {
  const { rows } = await c.query(
    `SELECT s.id, s.name::text AS name, vt.is_disabled, vt.disabled_reason
       FROM shops s LEFT JOIN vendor_themes vt ON vt.shop_id = s.id WHERE s.id = $1 FOR UPDATE OF s`,
    [shopId],
  );
  if (!rows.length) throw new AppError('NOT_FOUND', 'Shop not found.');
  return rows[0];
}

/** Back to the platform default; the vendor may choose again. */
async function resetShop(shopId, auth, { reason }, ctx) {
  await db.withTransaction(async (c) => {
    const s = await shopRow(c, shopId);
    await c.query('DELETE FROM vendor_themes WHERE shop_id = $1', [shopId]);
    await auditTheme(c, auth, 'SHOP_THEME_RESET', shopId, s.name, { reason }, ctx);
  });
  return theme.current(shopId);
}

/** The shop shows the platform default and the vendor cannot change it until enabled again. */
async function setDisabled(shopId, disabled, auth, { reason }, ctx) {
  await db.withTransaction(async (c) => {
    const s = await shopRow(c, shopId);
    if (disabled) {
      const preset = await c.query('SELECT * FROM theme_presets WHERE is_default AND is_active LIMIT 1');
      const d = preset.rows[0];
      await c.query(
        `INSERT INTO vendor_themes (shop_id, preset_id, primary_color, secondary_color, accent_color, button_color,
                                    text_color, background_color, is_disabled, disabled_reason, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true, $9, $10)
         ON CONFLICT (shop_id) DO UPDATE SET is_disabled = true, disabled_reason = EXCLUDED.disabled_reason,
                                             updated_by = EXCLUDED.updated_by`,
        [
          shopId,
          d.id,
          d.primary_color,
          d.secondary_color,
          d.accent_color,
          d.button_color,
          d.text_color,
          d.background_color,
          reason,
          auth.userId,
        ],
      );
    } else {
      if (!s.is_disabled) throw new AppError('INVALID_STATE', 'This theme is not disabled.');
      await c.query(
        'UPDATE vendor_themes SET is_disabled = false, disabled_reason = NULL, updated_by = $2 WHERE shop_id = $1',
        [shopId, auth.userId],
      );
    }
    await auditTheme(c, auth, disabled ? 'SHOP_THEME_DISABLED' : 'SHOP_THEME_ENABLED', shopId, s.name, { reason }, ctx);
  });
  return theme.current(shopId);
}

async function checkPresetColors(colors) {
  const clean = Object.fromEntries(theme.FIELDS.map((f) => [f, normalizeHex(colors[f])]));
  const bad = theme.FIELDS.filter((f) => !clean[f]);
  if (bad.length) throw new AppError('VALIDATION_ERROR', `Use hex colours like #0F7B5F for: ${bad.join(', ')}.`);
  const report = theme.evaluate(clean, await theme.policy());
  if (!report.passes)
    throw new AppError('THEME_CONTRAST_TOO_LOW', 'These colours are hard to read together.', { details: report });
  return clean;
}

async function createPreset(auth, { name, colors }, ctx) {
  const clean = await checkPresetColors(colors);
  return db.withTransaction(async (c) => {
    const { rows: dup } = await c.query('SELECT 1 FROM theme_presets WHERE lower(name) = lower($1)', [name]);
    if (dup.length) throw new AppError('CONFLICT', 'A preset with this name already exists.');
    const { rows } = await c.query(
      `INSERT INTO theme_presets (name, ${COLS.join(', ')}, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [name, ...theme.FIELDS.map((f) => clean[f]), auth.userId],
    );
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'THEME_PRESET_CREATED',
      targetType: 'THEME_PRESET',
      targetId: rows[0].id,
      targetLabel: name,
      next: { name, colors: clean },
      ctx,
    });
    return rows[0].id;
  });
}

async function updatePreset(id, auth, { name, colors, isActive, isDefault, reason }, ctx) {
  const clean = colors ? await checkPresetColors(colors) : null;
  await db.withTransaction(async (c) => {
    const { rows } = await c.query('SELECT * FROM theme_presets WHERE id = $1 FOR UPDATE', [id]);
    if (!rows.length) throw new AppError('NOT_FOUND', 'Preset not found.');
    const p = rows[0];
    if (isActive === false && (p.is_default || isDefault)) {
      throw new AppError(
        'INVALID_STATE',
        'The default preset cannot be switched off. Make another preset the default first.',
      );
    }
    if (isDefault === false && p.is_default) {
      throw new AppError('INVALID_STATE', 'Choose another preset as the default instead.');
    }
    if (isDefault && !p.is_default) {
      if (isActive === false || (!p.is_active && isActive !== true)) {
        throw new AppError('INVALID_STATE', 'Only an active preset can be the default.');
      }
      await c.query('UPDATE theme_presets SET is_default = false WHERE is_default');
    }
    await c.query(
      `UPDATE theme_presets SET name = $2, is_active = $3, is_default = $4,
              primary_color = $5, secondary_color = $6, accent_color = $7, button_color = $8, text_color = $9, background_color = $10
        WHERE id = $1`,
      [
        id,
        name ?? p.name,
        isActive ?? p.is_active,
        isDefault ?? p.is_default,
        ...theme.FIELDS.map((f, i) => (clean ? clean[f] : p[COLS[i]])),
      ],
    );
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: isDefault && !p.is_default ? 'THEME_DEFAULT_CHANGED' : 'THEME_PRESET_UPDATED',
      targetType: 'THEME_PRESET',
      targetId: id,
      targetLabel: p.name,
      previous: { name: p.name, isActive: p.is_active, isDefault: p.is_default, colors: colorsOf(p) },
      next: {
        name: name ?? p.name,
        isActive: isActive ?? p.is_active,
        isDefault: isDefault ?? p.is_default,
        colors: clean ?? colorsOf(p),
      },
      reason: reason ?? null,
      ctx,
    });
  });
}

/** What vendors may customise. Stored as the themes.policy setting (versioned and audited). */
function updatePolicy(auth, { policy, reason }, ctx) {
  return settingsAdmin.update('themes.policy', auth, { value: policy, reason }, ctx);
}

module.exports = { overview, resetShop, setDisabled, createPreset, updatePreset, updatePolicy };
