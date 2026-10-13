'use strict';

const ads = require('../services/advertisement.service');
const { sendSuccess } = require('../utils/response');
const { fileOf } = require('../middleware/upload');
const { requestContext } = require('../utils/requestContext');

// ---- Customer app ---------------------------------------------------------------------
async function serve(req, res) {
  res.set('Cache-Control', 'private, max-age=60');
  return sendSuccess(res, await ads.serve(req.valid.query, req.auth));
}

async function event(req, res) {
  await ads.recordEvent(req.valid.params.id, req.valid.body, req.auth ? req.auth.app : 'CUSTOMER');
  return res.status(204).end();
}

// ---- Admin -------------------------------------------------------------------------------
async function list(req, res) {
  const { items, meta } = await ads.list(req.valid.query);
  return sendSuccess(res, items, { meta });
}

async function get(req, res) {
  return sendSuccess(res, await ads.get(req.valid.params.id));
}

async function create(req, res) {
  const ad = await ads.create(req.auth, req.valid.body, fileOf(req, 'image'), requestContext(req));
  return sendSuccess(res, ad, {
    statusCode: 201,
    message: 'Advertisement saved as a draft. Activate it to start showing it.',
  });
}

async function update(req, res) {
  const ad = await ads.update(req.valid.params.id, req.auth, req.valid.body, fileOf(req, 'image'), requestContext(req));
  return sendSuccess(res, ad, { message: 'Advertisement updated.' });
}

const status = (action, message) => async (req, res) => {
  const ad = await ads.changeStatus(req.valid.params.id, action, req.auth, req.valid.body, requestContext(req));
  return sendSuccess(res, ad, { message });
};

async function remove(req, res) {
  await ads.remove(req.valid.params.id, req.auth, req.valid.body || {}, requestContext(req));
  return sendSuccess(res, null, { message: 'Draft deleted.' });
}

async function stats(req, res) {
  return sendSuccess(res, await ads.stats(req.valid.params.id, req.valid.query));
}

module.exports = {
  serve,
  event,
  list,
  get,
  create,
  update,
  activate: status('activate', 'Advertisement activated.'),
  deactivate: status('deactivate', 'Advertisement deactivated.'),
  archive: status('archive', 'Advertisement archived.'),
  remove,
  stats,
};
