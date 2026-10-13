'use strict';

const vendorAdmin = require('../services/vendorAdmin.service');
const { sendSuccess } = require('../utils/response');
const { requestContext } = require('../utils/requestContext');

async function list(req, res) {
  const result = await vendorAdmin.list(req.valid.query);
  return sendSuccess(res, result.items, { meta: result.meta });
}

async function detail(req, res) {
  res.set('Cache-Control', 'no-store');
  return sendSuccess(res, await vendorAdmin.detail(req.valid.params.id, req.auth, requestContext(req)));
}

async function documentFile(req, res) {
  const { id, docId } = req.valid.params;
  const file = await vendorAdmin.documentFile(id, docId, req.auth, requestContext(req));
  res.set({
    'Content-Type': file.mime,
    'Content-Disposition': `inline; filename="${file.type.toLowerCase()}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
  });
  return res.send(file.body);
}

const decision = (fn, message) => async (req, res) => {
  await fn(req.valid.params.id, req.auth, req.valid.body, requestContext(req));
  return sendSuccess(res, null, { message });
};

async function listLocationRequests(req, res) {
  return sendSuccess(res, await vendorAdmin.listLocationRequests(req.valid.query));
}

async function decideLocationRequest(req, res) {
  await vendorAdmin.decideLocationRequest(req.valid.params.id, req.auth, req.valid.body, requestContext(req));
  return sendSuccess(res, null, {
    message: req.valid.body.approve ? 'Location change approved.' : 'Location change rejected.',
  });
}

async function decideBranch(req, res) {
  return sendSuccess(
    res,
    await vendorAdmin.decideBranch(req.valid.params.shopId, req.auth, req.valid.body, requestContext(req)),
  );
}

module.exports = {
  decideBranch,
  list,
  detail,
  documentFile,
  approve: decision(vendorAdmin.approve, 'Vendor approved.'),
  reject: decision(vendorAdmin.reject, 'Vendor application rejected.'),
  suspend: decision(vendorAdmin.suspend, 'Vendor suspended.'),
  reactivate: decision(vendorAdmin.reactivate, 'Vendor reactivated.'),
  listLocationRequests,
  decideLocationRequest,
};
