'use strict';

/**
 * Changing platform settings (Super Admin: Platform, Commission and Financial
 * settings). Business rule 11-13 / Section 49: values are configurable, every
 * change is versioned (settings_history, written by a database trigger so it
 * cannot be skipped) and audited, and past orders keep the values frozen on them.
 *
 *   commission.*, fees.*, delivery.fee.*   need commissions.edit
 *   everything else                        needs settings.edit
 *
 * The database also enforces each setting's type and min/max; JSON settings are
 * checked here against their exact shape.
 */

const { z } = require('zod');
const db = require('../../config/database');
const audit = require('../audit.service');
const settings = require('../settings.service');
const users = require('../../models/user.model');
const AppError = require('../../utils/AppError');

const MONEY_RULES = /^(commission\.|fees\.|delivery\.fee\.)/;
const permissionFor = (key) =>
  MONEY_RULES.test(key)
    ? 'commissions.edit'
    : key.startsWith('themes.')
      ? 'themes.manage'
      : key.startsWith('security.shield')
        ? 'security.shield'
        : 'settings.edit';

/** Text settings that only accept certain values. */
const STRING_CHOICES = { 'security.shield_mode': ['AUTO', 'NORMAL', 'ELEVATED', 'UNDER_ATTACK'] };

const weight = z.number().min(0).max(1);
const semver = z.string().regex(/^\d+\.\d+\.\d+$/, 'Use a version like 1.4.0');
const JSON_SHAPES = {
  'ranking.vendor_weights': z
    .strictObject({ distance: weight, rating: weight, relevance: weight, availability: weight })
    .refine((w) => Object.values(w).some((v) => v > 0), 'At least one weight must be above 0'),
  'ranking.rider_weights': z
    .strictObject({ distance: weight, rating: weight, acceptance: weight })
    .refine((w) => Object.values(w).some((v) => v > 0), 'At least one weight must be above 0'),
  'app.min_versions': z.strictObject({ customer: semver, vendor: semver, rider: semver }),
  'themes.policy': z.strictObject({
    allowCustomColors: z.boolean(),
    allowBackgroundColor: z.boolean(),
    // WCAG: 4.5 is AA for body text; never allow less than 3.
    minContrastRatio: z.number().min(3).max(21),
  }),
};

function validateValue(s, value) {
  const fail = (message) => {
    throw new AppError('VALIDATION_ERROR', message, { details: [{ field: 'value', message }] });
  };
  switch (s.value_type) {
    case 'BOOLEAN':
      if (typeof value !== 'boolean') fail('Choose on or off.');
      return value;
    case 'STRING':
      if (typeof value !== 'string' || value.length > 500) fail('Enter text (up to 500 characters).');
      if (STRING_CHOICES[s.key] && !STRING_CHOICES[s.key].includes(value))
        fail(`Choose one of: ${STRING_CHOICES[s.key].join(', ')}.`);
      return value;
    case 'INTEGER':
    case 'NUMBER': {
      if (typeof value !== 'number' || !Number.isFinite(value)) fail('Enter a number.');
      if (s.value_type === 'INTEGER' && !Number.isInteger(value)) fail('Enter a whole number.');
      if (s.min_value !== null && value < Number(s.min_value)) fail(`The smallest allowed value is ${s.min_value}.`);
      if (s.max_value !== null && value > Number(s.max_value)) fail(`The largest allowed value is ${s.max_value}.`);
      return value;
    }
    case 'JSON': {
      const shape = JSON_SHAPES[s.key];
      if (!shape) fail('This setting cannot be edited from the dashboard.');
      const r = shape.safeParse(value);
      if (!r.success) fail(r.error.issues.map((i) => `${i.path.join('.') || 'value'}: ${i.message}`).join('; '));
      return r.data;
    }
    default:
      return fail('Unsupported setting type.');
  }
}

async function update(key, auth, { value, reason }, ctx) {
  const needed = permissionFor(key);
  if (!(await users.hasPermissions(db, auth.userId, [needed]))) {
    throw new AppError('FORBIDDEN', `Changing this setting needs the ${needed} permission.`);
  }
  const result = await db.withTransaction(async (c) => {
    const { rows } = await c.query('SELECT * FROM settings WHERE key = $1 FOR UPDATE', [key]);
    if (!rows.length) throw new AppError('NOT_FOUND', 'Setting not found.');
    const s = rows[0];
    if (s.category === 'Retired') {
      throw new AppError(
        'VALIDATION_ERROR',
        'This setting was replaced by Finance > Pricing rules (versioned and effective-dated).',
      );
    }
    const clean = validateValue(s, value);
    if (JSON.stringify(clean) === JSON.stringify(s.value)) return { changed: false };
    // The history trigger reads the reason from this transaction-local variable.
    await c.query(`SELECT set_config('africart.change_reason', $1, true)`, [reason]);
    const { rows: updated } = await c.query(
      'UPDATE settings SET value = $2::jsonb, updated_by = $3 WHERE key = $1 RETURNING version',
      [key, JSON.stringify(clean), auth.userId],
    );
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: MONEY_RULES.test(key) ? 'COMMISSION_SETTING_CHANGED' : 'SETTING_CHANGED',
      targetType: 'SETTING',
      targetId: key,
      targetLabel: s.description,
      previous: { value: s.value, version: s.version },
      next: { value: clean, version: updated[0].version },
      reason,
      ctx,
    });
    return { changed: true };
  });
  // Cached values expire within 30 s on other API servers; this one refreshes now.
  settings.clearCache();
  const all = await settings.listAll();
  return { ...all.find((s) => s.key === key), changed: result.changed };
}

module.exports = { update, permissionFor, JSON_SHAPES };
