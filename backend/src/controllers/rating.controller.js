'use strict';

const ratings = require('../services/rating.service');
const { sendSuccess } = require('../utils/response');
const { requestContext } = require('../utils/requestContext');

// ---- Customer app -------------------------------------------------------------------
async function forOrder(req, res) {
  return sendSuccess(res, await ratings.forOrder(req.auth.userId, req.valid.params.id));
}

async function submit(req, res) {
  const result = await ratings.submit(req.auth.userId, req.valid.params.id, req.valid.body);
  return sendSuccess(res, result, {
    statusCode: 201,
    message: result.heldForModeration
      ? 'Thank you! Your rating is saved; your review will appear after a quick check.'
      : 'Thank you for your rating!',
  });
}

async function shopReviews(req, res) {
  const { items, meta, summary } = await ratings.shopReviews(req.valid.params.slug, req.valid.query);
  return sendSuccess(res, { summary, items }, { meta });
}

async function productReviews(req, res) {
  const { items, meta, summary } = await ratings.productReviews(req.valid.params.id, req.valid.query);
  return sendSuccess(res, { summary, items }, { meta });
}

// ---- Vendor and rider apps ------------------------------------------------------------
const received = (fn) => async (req, res) => {
  const { items, meta, summary } = await fn(req.auth.userId, req.valid.query);
  return sendSuccess(res, { summary, items }, { meta });
};

async function flag(req, res) {
  const result = await ratings.flag(req.auth.userId, req.auth.app, req.valid.params.id, req.valid.body);
  return sendSuccess(res, result, { message: 'Thanks. AfriCart will review it.' });
}

// ---- Admin ------------------------------------------------------------------------------
async function adminList(req, res) {
  const { items, meta } = await ratings.adminList(req.valid.query);
  return sendSuccess(res, items, { meta });
}

const moderate = (action, message) => async (req, res) => {
  const result = await ratings.moderate(req.valid.params.id, action, req.auth, req.valid.body, requestContext(req));
  return sendSuccess(res, result, { message });
};

module.exports = {
  forOrder,
  submit,
  shopReviews,
  productReviews,
  vendorReviews: received(ratings.forVendor),
  riderRatings: received(ratings.forRider),
  flag,
  adminList,
  hide: moderate('hide', 'Review hidden.'),
  restore: moderate('restore', 'Review restored.'),
};
