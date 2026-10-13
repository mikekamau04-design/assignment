'use strict';

const deliveries = require('../services/delivery.service');
const dispatch = require('../services/dispatch.service');
const { sendSuccess } = require('../utils/response');
const { requestContext } = require('../utils/requestContext');

// ---- Rider app ------------------------------------------------------------------
async function offer(req, res) {
  return sendSuccess(res, await deliveries.currentOffer(req.auth.userId));
}

async function acceptOffer(req, res) {
  await dispatch.acceptOffer(req.auth.userId, req.valid.params.id);
  return sendSuccess(res, await deliveries.current(req.auth.userId), {
    message: 'Delivery accepted. Head to the first shop.',
  });
}

async function declineOffer(req, res) {
  await dispatch.declineOffer(req.auth.userId, req.valid.params.id, req.valid.body);
  return sendSuccess(res, null, { message: 'Offer declined.' });
}

async function current(req, res) {
  return sendSuccess(res, await deliveries.current(req.auth.userId));
}

async function history(req, res) {
  const result = await deliveries.history(req.auth.userId, req.valid.query);
  return sendSuccess(res, result.items, { meta: result.meta });
}

async function start(req, res) {
  return sendSuccess(res, await deliveries.start(req.auth.userId, req.valid.params.id));
}

async function arrived(req, res) {
  const { id, stopId } = req.valid.params;
  return sendSuccess(res, await deliveries.arrived(req.auth.userId, id, stopId));
}

async function pickedUp(req, res) {
  const { id, stopId } = req.valid.params;
  const result = await deliveries.pickedUp(req.auth.userId, id, stopId, req.valid.body, requestContext(req));
  return sendSuccess(res, result, { message: 'Collected.' });
}

async function depart(req, res) {
  return sendSuccess(res, await deliveries.depart(req.auth.userId, req.valid.params.id), {
    message: 'On the way to the customer.',
  });
}

async function complete(req, res) {
  const result = await deliveries.complete(req.auth.userId, req.valid.params.id, req.valid.body, requestContext(req));
  return sendSuccess(res, result, { message: 'Delivered. Well done!' });
}

async function fail(req, res) {
  return sendSuccess(res, await deliveries.fail(req.auth.userId, req.valid.params.id, req.valid.body), {
    message: 'Delivery marked as failed. Support has been told.',
  });
}

async function withdraw(req, res) {
  return sendSuccess(res, await deliveries.withdraw(req.auth.userId, req.valid.params.id, req.valid.body), {
    message: 'Delivery handed back. It will be offered to another rider.',
  });
}

// ---- Customer app -------------------------------------------------------------------
async function tracking(req, res) {
  res.set('Cache-Control', 'no-store');
  return sendSuccess(res, await deliveries.tracking(req.auth.userId, req.valid.params.id));
}

// ---- Admin --------------------------------------------------------------------------
async function adminList(req, res) {
  const result = await deliveries.adminList(req.valid.query);
  return sendSuccess(res, result.items, { meta: result.meta });
}

async function adminDetail(req, res) {
  return sendSuccess(res, await deliveries.adminDetail(req.valid.params.id));
}

async function adminCandidates(req, res) {
  return sendSuccess(res, await deliveries.adminCandidates(req.valid.params.id, req.valid.query));
}

async function adminAssign(req, res) {
  await dispatch.adminAssign(req.valid.params.id, req.auth, req.valid.body, requestContext(req));
  return sendSuccess(res, await deliveries.adminDetail(req.valid.params.id), { message: 'Rider assigned.' });
}

module.exports = {
  offer,
  acceptOffer,
  declineOffer,
  current,
  history,
  start,
  arrived,
  pickedUp,
  depart,
  complete,
  fail,
  withdraw,
  tracking,
  adminList,
  adminDetail,
  adminCandidates,
  adminAssign,
};
