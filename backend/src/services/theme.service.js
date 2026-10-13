'use strict';

/**
 * Vendor shop themes (Sections 56-57).
 *
 * A theme is six validated #RRGGBB colours - nothing else. Vendors cannot supply
 * CSS, HTML, scripts or URLs, so a theme cannot inject code or break the app.
 *
 * Readability rules (WCAG 2.1):
 *   text on background        >= policy.minContrastRatio (default 4.5, AA body text)
 *   text on secondary surface >= policy.minContrastRatio (cards use the secondary colour)
 *   button label on button    >= 4.5 (label colour is chosen automatically: black or white)
 *   primary on background     >= 3.0 (non-text UI such as icons and borders, WCAG 1.4.11)
 *   accent on background      >= 3.0 is recommended (warning only - accents are decorative)
 */

const db = require('../config/database');
const settings = require('./settings.service');
const AppError = require('../utils/AppError');
const { normalizeHex, contrastRatio, bestTextOn, adjustForContrast } = require('../utils/color');

const FIELDS = ['primaryColor', 'secondaryColor', 'accentColor', 'buttonColor', 'textColor', 'backgroundColor'];
const COLUMN = {
  primaryColor: 'primary_color',
  secondaryColor: 'secondary_color',
  accentColor: 'accent_color',
  buttonColor: 'button_color',
  textColor: 'text_color',
  backgroundColor: 'background_color',
};

function fromRow(row) {
  return Object.fromEntries(FIELDS.map((f) => [f, row[COLUMN[f]]]));
}

async function policy(q = db) {
  const p = await settings.get('themes.policy', q);
  return {
    allowCustomColors: p.allowCustomColors !== false,
    allowBackgroundColor: p.allowBackgroundColor !== false,
    minContrastRatio: Math.max(3, Number(p.minContrastRatio) || 4.5),
  };
}

async function defaultPreset(q = db) {
  const { rows } = await q.query('SELECT * FROM theme_presets WHERE is_default AND is_active LIMIT 1');
  return rows[0];
}

async function listPresets(q = db) {
  const { rows } = await q.query('SELECT * FROM theme_presets WHERE is_active ORDER BY is_default DESC, name');
  return rows.map((r) => ({ id: r.id, name: r.name, isDefault: r.is_default, colors: fromRow(r) }));
}

/** Contrast report for a full set of colours. */
function evaluate(colors, { minContrastRatio }) {
  const buttonTextColor = bestTextOn(colors.buttonColor);
  const round = (n) => Math.round(n * 100) / 100;
  const checks = [
    { pair: 'textColor on backgroundColor', fg: 'textColor', bg: 'backgroundColor', required: minContrastRatio },
    { pair: 'textColor on secondaryColor', fg: 'textColor', bg: 'secondaryColor', required: minContrastRatio },
    { pair: 'button label on buttonColor', fg: null, bg: 'buttonColor', required: 4.5 },
    { pair: 'primaryColor on backgroundColor', fg: 'primaryColor', bg: 'backgroundColor', required: 3 },
    { pair: 'accentColor on backgroundColor', fg: 'accentColor', bg: 'backgroundColor', required: 3, advisory: true },
  ].map((c) => {
    const ratio = contrastRatio(c.fg ? colors[c.fg] : buttonTextColor, colors[c.bg]);
    return {
      pair: c.pair,
      ratio: round(ratio),
      required: c.required,
      pass: ratio >= c.required,
      advisory: Boolean(c.advisory),
      fg: c.fg,
      bg: c.bg,
    };
  });

  const suggestions = {};
  for (const c of checks.filter((x) => !x.pass && x.fg)) {
    suggestions[c.fg] = adjustForContrast(suggestions[c.fg] || colors[c.fg], colors[c.bg], c.required);
  }
  const failedButton = checks.find((c) => !c.pass && c.bg === 'buttonColor');
  if (failedButton)
    suggestions.buttonColor = adjustForContrast(colors.buttonColor, bestTextOn(colors.buttonColor), 4.5);

  return {
    passes: checks.every((c) => c.pass || c.advisory),
    checks: checks.map((c) => ({
      pair: c.pair,
      ratio: c.ratio,
      required: c.required,
      pass: c.pass,
      advisory: c.advisory,
    })),
    warnings: checks
      .filter((c) => !c.pass && c.advisory)
      .map((c) => `${c.pair} is only ${c.ratio}:1 (${c.required}:1 recommended)`),
    suggestions,
    buttonTextColor,
  };
}

/**
 * Builds the full colour set from a preset and/or individual colours, applying
 * the platform policy. Throws THEME_NOT_ALLOWED if the policy forbids the input.
 */
async function compose(input, q = db) {
  const pol = await policy(q);
  let base;
  if (input.presetId !== undefined) {
    const { rows } = await q.query('SELECT * FROM theme_presets WHERE id = $1 AND is_active', [input.presetId]);
    if (!rows.length) throw new AppError('NOT_FOUND', 'Theme preset not found.');
    base = rows[0];
  } else {
    base = await defaultPreset(q);
  }

  const custom = FIELDS.filter((f) => input[f] !== undefined);
  if (custom.length && !pol.allowCustomColors) {
    throw new AppError('THEME_NOT_ALLOWED', 'Custom colours are currently disabled. Choose one of the preset themes.');
  }
  if (input.backgroundColor !== undefined && !pol.allowBackgroundColor) {
    throw new AppError('THEME_NOT_ALLOWED', 'Changing the background colour is currently disabled.');
  }

  const colors = fromRow(base);
  for (const f of custom) colors[f] = normalizeHex(input[f]);
  return { colors, presetId: base.id, policy: pol };
}

async function preview(input) {
  const { colors, presetId, policy: pol } = await compose(input);
  return { presetId, colors, policy: pol, report: evaluate(colors, pol) };
}

/** The theme a shop currently shows (its own, or the platform default). */
async function current(shopId, q = db) {
  const { rows } = await q.query('SELECT * FROM vendor_themes WHERE shop_id = $1', [shopId]);
  const own = rows[0];
  if (own && !own.is_disabled) {
    const colors = fromRow(own);
    return { source: 'CUSTOM', presetId: own.preset_id, colors, buttonTextColor: bestTextOn(colors.buttonColor) };
  }
  const preset = await defaultPreset(q);
  const colors = fromRow(preset);
  return {
    source: own && own.is_disabled ? 'DISABLED_BY_ADMIN' : 'PLATFORM_DEFAULT',
    disabledReason: own && own.is_disabled ? own.disabled_reason : undefined,
    presetId: preset.id,
    colors,
    buttonTextColor: bestTextOn(colors.buttonColor),
  };
}

async function save(shopId, userId, input) {
  return db.withTransaction(async (c) => {
    const { rows: existing } = await c.query('SELECT is_disabled FROM vendor_themes WHERE shop_id = $1 FOR UPDATE', [
      shopId,
    ]);
    if (existing[0] && existing[0].is_disabled) {
      throw new AppError('THEME_NOT_ALLOWED', 'Your theme was disabled by AfriCart. Contact support to change it.');
    }
    const { colors, presetId, policy: pol } = await compose(input, c);
    const report = evaluate(colors, pol);
    if (!report.passes) throw new AppError('THEME_CONTRAST_TOO_LOW', undefined, { details: report });

    await c.query(
      `INSERT INTO vendor_themes (shop_id, preset_id, primary_color, secondary_color, accent_color, button_color,
                                  text_color, background_color, contrast_report, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (shop_id) DO UPDATE SET
         preset_id = EXCLUDED.preset_id, primary_color = EXCLUDED.primary_color,
         secondary_color = EXCLUDED.secondary_color, accent_color = EXCLUDED.accent_color,
         button_color = EXCLUDED.button_color, text_color = EXCLUDED.text_color,
         background_color = EXCLUDED.background_color, contrast_report = EXCLUDED.contrast_report,
         updated_by = EXCLUDED.updated_by`,
      [
        shopId,
        presetId,
        colors.primaryColor,
        colors.secondaryColor,
        colors.accentColor,
        colors.buttonColor,
        colors.textColor,
        colors.backgroundColor,
        report,
        userId,
      ],
    );
    return { ...(await current(shopId, c)), report };
  });
}

async function reset(shopId) {
  await db.query('DELETE FROM vendor_themes WHERE shop_id = $1 AND NOT is_disabled', [shopId]);
  return current(shopId);
}

module.exports = { FIELDS, policy, listPresets, evaluate, compose, preview, current, save, reset };
