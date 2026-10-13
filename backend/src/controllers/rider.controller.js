'use strict';

const riderService = require('../services/rider.service');
const riderAdmin = require('../services/riderAdmin.service');
const { fileOf } = require('../middleware/upload');
const { sendSuccess } = require('../utils/response');
const { requestContext } = require('../utils/requestContext');

const DOC_FIELDS = ['nationalIdFront', 'nationalIdBack', 'drivingLicence', 'vehicleLogbook', 'insurance'];

function filesFrom(req, names) {
  return Object.fromEntries(names.map((n) => [n, fileOf(req, n)]).filter(([, f]) => f));
}

// ---- Rider app ----------------------------------------------------------------
async function register(req, res) {
  const files = filesFrom(req, [...DOC_FIELDS, 'profilePhoto']);
  const result = await riderService.register(req.valid.body, files, requestContext(req));
  return sendSuccess(res, result, {
    statusCode: 201,
    message:
      'Registration received. AfriCart will verify your documents; we have emailed you a code to verify your email.',
  });
}

async function me(req, res) {
  return sendSuccess(res, await riderService.getMe(req.auth.userId));
}

async function updateVehicle(req, res) {
  return sendSuccess(res, await riderService.updateVehicle(req.auth.userId, req.valid.body), {
    message: 'Vehicle details updated.',
  });
}

async function goOnline(req, res) {
  return sendSuccess(res, await riderService.goOnline(req.auth.userId, req.valid.body), { message: 'You are ONLINE.' });
}

async function goOffline(req, res) {
  return sendSuccess(res, await riderService.goOffline(req.auth.userId), {
    message: 'You are OFFLINE. Location sharing has stopped.',
  });
}

async function recordLocations(req, res) {
  return sendSuccess(res, await riderService.recordLocations(req.auth.userId, req.valid.body.points));
}

async function addDocuments(req, res) {
  const result = await riderService.addDocuments(req.auth.userId, filesFrom(req, DOC_FIELDS), requestContext(req));
  return sendSuccess(res, result, { message: 'Documents uploaded for verification.' });
}

// ---- Admin --------------------------------------------------------------------
async function adminList(req, res) {
  const result = await riderAdmin.list(req.valid.query);
  return sendSuccess(res, result.items, { meta: result.meta });
}

async function adminDetail(req, res) {
  res.set('Cache-Control', 'no-store');
  return sendSuccess(res, await riderAdmin.detail(req.valid.params.id, req.auth, requestContext(req)));
}

async function adminDocumentFile(req, res) {
  const file = await riderAdmin.documentFile(
    req.valid.params.id,
    req.valid.params.docId,
    req.auth,
    requestContext(req),
  );
  res.set({
    'Content-Type': file.mime,
    'Content-Disposition': `inline; filename="${file.type.toLowerCase()}"`,
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
  });
  return res.send(file.body);
}

const decision = (fn, message) => async (req, res) => {
  await fn(req.valid.params.id, req.auth, req.valid.body, requestContext(req));
  return sendSuccess(res, null, { message });
};

async function adminMap(req, res) {
  res.set('Cache-Control', 'no-store');
  return sendSuccess(res, await riderAdmin.liveMap(req.valid.query));
}

async function adminNearest(req, res) {
  return sendSuccess(res, await riderAdmin.nearest(req.valid.query));
}

module.exports = {
  register,
  me,
  updateVehicle,
  goOnline,
  goOffline,
  recordLocations,
  addDocuments,
  adminList,
  adminDetail,
  adminDocumentFile,
  adminApprove: decision(riderAdmin.approve, 'Rider verified.'),
  adminReject: decision(riderAdmin.reject, 'Rider application rejected.'),
  adminSuspend: decision(riderAdmin.suspend, 'Rider suspended.'),
  adminReactivate: decision(riderAdmin.reactivate, 'Rider reactivated.'),
  adminMap,
  adminNearest,
  DOC_FIELDS,
};
