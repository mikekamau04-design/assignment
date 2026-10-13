'use strict';

/** Phase 14: Super Admin controls and Data & Intelligence. */

const db = require('../config/database');
const admins = require('../services/superAdmin/adminAccounts.service');
const roles = require('../services/superAdmin/roles.service');
const settingsAdmin = require('../services/superAdmin/settingsAdmin.service');
const locations = require('../services/superAdmin/locationsAdmin.service');
const themes = require('../services/superAdmin/themeAdmin.service');
const systemAudit = require('../services/superAdmin/systemAudit.service');
const analytics = require('../warehouse/analytics.service');
const etl = require('../warehouse/etl');
const audit = require('../services/audit.service');
const AppError = require('../utils/AppError');
const { toCsv } = require('../utils/csv');
const { sendSuccess } = require('../utils/response');
const { requestContext } = require('../utils/requestContext');

const ctx = requestContext;

// ---- Admin Management --------------------------------------------------------------------------
const listAdmins = async (req, res) => sendSuccess(res, await admins.list());
async function createAdmin(req, res) {
  const a = await admins.create(req.auth, req.valid.body, ctx(req));
  return sendSuccess(res, a, {
    statusCode: 201,
    message: `Account created. ${a.email} has been sent a code to set their password.`,
  });
}
const updateAdmin = async (req, res) =>
  sendSuccess(res, await admins.update(req.valid.params.id, req.auth, req.valid.body, ctx(req)), { message: 'Saved.' });
const deactivateAdmin = async (req, res) =>
  sendSuccess(res, await admins.setActive(req.valid.params.id, false, req.auth, req.valid.body, ctx(req)), {
    message: 'Deactivated and signed out everywhere.',
  });
const reactivateAdmin = async (req, res) =>
  sendSuccess(res, await admins.setActive(req.valid.params.id, true, req.auth, req.valid.body, ctx(req)), {
    message: 'Reactivated.',
  });
const resendInvite = async (req, res) =>
  sendSuccess(res, await admins.resendInvite(req.valid.params.id, req.auth, ctx(req)), {
    message: 'A new code has been emailed.',
  });

// ---- Roles & Permissions ---------------------------------------------------------------------------
const listRoles = async (req, res) => sendSuccess(res, await roles.list());
const listPermissions = async (req, res) => sendSuccess(res, await roles.permissionsCatalogue());
const createRole = async (req, res) =>
  sendSuccess(res, await roles.create(req.auth, req.valid.body, ctx(req)), {
    statusCode: 201,
    message: 'Role created.',
  });
const updateRole = async (req, res) =>
  sendSuccess(res, await roles.update(req.valid.params.code, req.auth, req.valid.body, ctx(req)), {
    message: 'Saved. It applies to everyone with this role straight away.',
  });
async function deleteRole(req, res) {
  await roles.remove(req.valid.params.code, req.auth, ctx(req));
  return sendSuccess(res, null, { message: 'Role deleted.' });
}

// ---- Settings ------------------------------------------------------------------------------------------
async function updateSetting(req, res) {
  const s = await settingsAdmin.update(req.valid.params.key, req.auth, req.valid.body, ctx(req));
  return sendSuccess(res, s, {
    message: s.changed ? 'Saved. New orders use the new value; past orders keep theirs.' : 'No change.',
  });
}

// ---- Kenya locations -------------------------------------------------------------------------------------
const listLocations = async (req, res) => sendSuccess(res, await locations.list());
const updateCounty = async (req, res) =>
  sendSuccess(res, await locations.updateCounty(req.valid.params.id, req.auth, req.valid.body, ctx(req)), {
    message: 'Saved.',
  });
const createSubCounty = async (req, res) =>
  sendSuccess(res, await locations.createSubCounty(req.valid.params.id, req.auth, req.valid.body, ctx(req)), {
    statusCode: 201,
    message: 'Sub-county added.',
  });
const updateSubCounty = async (req, res) =>
  sendSuccess(res, await locations.updateSubCounty(req.valid.params.id, req.auth, req.valid.body, ctx(req)), {
    message: 'Saved.',
  });

// ---- Themes -------------------------------------------------------------------------------------------------
const themeOverview = async (req, res) => sendSuccess(res, await themes.overview());
const resetTheme = async (req, res) =>
  sendSuccess(res, await themes.resetShop(req.valid.params.shopId, req.auth, req.valid.body, ctx(req)), {
    message: 'Theme reset.',
  });
const disableTheme = async (req, res) =>
  sendSuccess(res, await themes.setDisabled(req.valid.params.shopId, true, req.auth, req.valid.body, ctx(req)), {
    message: 'Theme disabled: the shop shows the platform default.',
  });
const enableTheme = async (req, res) =>
  sendSuccess(res, await themes.setDisabled(req.valid.params.shopId, false, req.auth, req.valid.body, ctx(req)), {
    message: 'Theme enabled again.',
  });
async function createPreset(req, res) {
  await themes.createPreset(req.auth, req.valid.body, ctx(req));
  return sendSuccess(res, await themes.overview(), { statusCode: 201, message: 'Preset created.' });
}
async function updatePreset(req, res) {
  await themes.updatePreset(req.valid.params.id, req.auth, req.valid.body, ctx(req));
  return sendSuccess(res, await themes.overview(), { message: 'Preset saved.' });
}
async function updatePolicy(req, res) {
  await themes.updatePolicy(req.auth, req.valid.body, ctx(req));
  return sendSuccess(res, await themes.overview(), { message: 'Theme rules saved.' });
}

// ---- System audit -------------------------------------------------------------------------------------------
const auditQuestions = async (req, res) => sendSuccess(res, systemAudit.QUESTIONS);
async function auditAnswer(req, res) {
  const { items, meta, ...rest } = await systemAudit.answer(req.valid.params.question, req.valid.query);
  return sendSuccess(res, { ...rest, items }, { meta });
}

// ---- Data & Intelligence ---------------------------------------------------------------------------------------
const analyticsOptions = async (req, res) => sendSuccess(res, await analytics.filterOptions());
const analyticsProducts = async (req, res) => sendSuccess(res, await analytics.findProducts(req.valid.query.q));
const analyticsSection = async (req, res) =>
  sendSuccess(res, await analytics.section(req.valid.params.section, req.valid.query));

/** One dataset as CSV. Aggregated data only; the export is audited. */
async function analyticsExport(req, res) {
  const { section } = req.valid.params;
  const { dataset, ...filters } = req.valid.query;
  const result = await analytics.section(section, filters);
  const ds = dataset && result.datasets[dataset];
  if (!ds) throw new AppError('VALIDATION_ERROR', `Choose a dataset: ${Object.keys(result.datasets).join(', ')}.`);
  const list = Array.isArray(ds.data) ? ds.data : [ds.data];
  const header = list.length ? Object.keys(list[0]) : ['no_data'];
  const csv = toCsv(
    [...header, 'data_class'],
    list.map((r) => [
      ...header.map((h) => (r[h] !== null && typeof r[h] === 'object' ? JSON.stringify(r[h]) : r[h])),
      ds.class,
    ]),
  );
  await db.withTransaction(async (c) =>
    audit.record(c, {
      actor: await audit.actorFromAuth(c, req.auth),
      action: 'ANALYTICS_EXPORTED',
      targetType: 'ANALYTICS',
      targetId: `${section}.${dataset}`,
      targetLabel: `${list.length} rows`,
      next: { filters: result.filters, rows: list.length },
      ctx: ctx(req),
    }),
  );
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set(
    'Content-Disposition',
    `attachment; filename="africart-${section}-${dataset}-${result.filters.from}-to-${result.filters.to}.csv"`,
  );
  res.set('Cache-Control', 'no-store');
  return res.status(200).send(csv);
}

const warehouseStatus = async (req, res) => sendSuccess(res, await analytics.warehouseStatus());

async function runWarehouse(req, res) {
  const full = Boolean(req.valid.body.full);
  await db.withTransaction(async (c) =>
    audit.record(c, {
      actor: await audit.actorFromAuth(c, req.auth),
      action: full ? 'WAREHOUSE_FULL_RELOAD_STARTED' : 'WAREHOUSE_LOAD_STARTED',
      targetType: 'WAREHOUSE',
      ctx: ctx(req),
    }),
  );
  const result = await etl.run({ trigger: full ? 'FULL_RELOAD' : 'MANUAL', triggeredBy: req.auth.userId });
  if (result.status === 'FAILED')
    throw new AppError('SERVICE_UNAVAILABLE', `The warehouse load failed: ${result.error}`);
  return sendSuccess(
    res,
    { ...result, status: result.status, warehouse: await analytics.warehouseStatus() },
    {
      message: result.status === 'SKIPPED' ? result.skipped : 'Warehouse updated.',
    },
  );
}

module.exports = {
  listAdmins,
  createAdmin,
  updateAdmin,
  deactivateAdmin,
  reactivateAdmin,
  resendInvite,
  listRoles,
  listPermissions,
  createRole,
  updateRole,
  deleteRole,
  updateSetting,
  listLocations,
  updateCounty,
  createSubCounty,
  updateSubCounty,
  themeOverview,
  resetTheme,
  disableTheme,
  enableTheme,
  createPreset,
  updatePreset,
  updatePolicy,
  auditQuestions,
  auditAnswer,
  analyticsOptions,
  analyticsProducts,
  analyticsSection,
  analyticsExport,
  warehouseStatus,
  runWarehouse,
};
