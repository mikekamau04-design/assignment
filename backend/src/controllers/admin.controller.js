'use strict';

/** Phase 13: dashboard home, users, audit log, reports and (read-only) settings. */

const dashboard = require('../services/adminDashboard.service');
const users = require('../services/adminUsers.service');
const auditLog = require('../services/auditLog.service');
const reports = require('../services/reports.service');
const settings = require('../services/settings.service');
const { sendSuccess } = require('../utils/response');
const { requestContext } = require('../utils/requestContext');

function sendCsv(res, filename, csv) {
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  res.set('Cache-Control', 'no-store');
  return res.status(200).send(csv);
}
const stamp = () => new Date().toISOString().slice(0, 10);

// ---- Dashboard ------------------------------------------------------------------------
async function overview(req, res) {
  return sendSuccess(res, await dashboard.overview());
}

// ---- Users ----------------------------------------------------------------------------------
async function listUsers(req, res) {
  const { items, meta } = await users.list(req.valid.query);
  return sendSuccess(res, items, { meta });
}

async function getUser(req, res) {
  return sendSuccess(res, await users.detail(req.valid.params.id));
}

async function updateUser(req, res) {
  const user = await users.update(req.valid.params.id, req.auth, req.valid.body, requestContext(req));
  return sendSuccess(res, user, { message: 'Saved.' });
}

async function suspendUser(req, res) {
  const user = await users.suspend(req.valid.params.id, req.auth, req.valid.body, requestContext(req));
  return sendSuccess(res, user, { message: 'Suspended.' });
}

async function reactivateUser(req, res) {
  const user = await users.reactivate(req.valid.params.id, req.auth, req.valid.body, requestContext(req));
  return sendSuccess(res, user, { message: 'Reactivated.' });
}

async function signOutUser(req, res) {
  const result = await users.signOutEverywhere(req.valid.params.id, req.auth, req.valid.body, requestContext(req));
  return sendSuccess(res, result, { message: 'Signed out on every device.' });
}

// ---- Audit log --------------------------------------------------------------------------------
async function auditList(req, res) {
  const { items, meta } = await auditLog.list(req.valid.query);
  return sendSuccess(res, items, { meta });
}

async function auditFacets(req, res) {
  return sendSuccess(res, await auditLog.facets());
}

async function auditVerify(req, res) {
  return sendSuccess(res, await auditLog.verify());
}

async function auditExport(req, res) {
  const { page, limit, ...filters } = req.valid.query; // eslint-disable-line no-unused-vars
  return sendCsv(
    res,
    `africart-audit-log-${stamp()}.csv`,
    await auditLog.exportCsv(filters, req.auth, requestContext(req)),
  );
}

// ---- Reports ------------------------------------------------------------------------------------
async function report(req, res) {
  const { type } = req.valid.params;
  if (req.valid.query.format === 'csv') {
    return sendCsv(
      res,
      `africart-${type}-${stamp()}.csv`,
      await reports.csv(type, req.valid.query, req.auth, requestContext(req)),
    );
  }
  return sendSuccess(res, await reports.run(type, req.valid.query));
}

// ---- Settings (read-only; changes are a Super Admin action) --------------------------------------
async function listSettings(req, res) {
  return sendSuccess(res, await settings.listAll());
}

async function settingHistory(req, res) {
  return sendSuccess(res, await settings.history(req.valid.params.key));
}

module.exports = {
  overview,
  listUsers,
  getUser,
  updateUser,
  suspendUser,
  reactivateUser,
  signOutUser,
  auditList,
  auditFacets,
  auditVerify,
  auditExport,
  report,
  listSettings,
  settingHistory,
};
