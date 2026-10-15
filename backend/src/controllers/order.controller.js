'use strict';

const checkoutService = require('../services/checkout.service');
const orders = require('../services/order.service');
const { sendSuccess } = require('../utils/response');
const { requestContext } = require('../utils/requestContext');

// ---- Customer -----------------------------------------------------------------
async function quote(req, res) {
  const { addressId, promoCode, deliverAt } = req.valid.body;
  return sendSuccess(res, await checkoutService.quote(req.auth.userId, addressId, promoCode, deliverAt));
}

/** One-hour slots the cart's shops can all serve (scheduled delivery). */
async function deliverySlots(req, res) {
  return sendSuccess(res, await checkoutService.deliverySlots(req.auth.userId, req.valid.query.addressId));
}

async function checkout(req, res) {
  const orderId = await checkoutService.checkout(req.auth.userId, req.valid.body, req.idempotencyKey);
  const order = await orders.getForCustomer(req.auth.userId, orderId);
  return sendSuccess(res, order, {
    statusCode: 201,
    message: `Order ${order.orderNumber} placed. Pay KES ${order.totals.totalCents / 100} to confirm it.`,
  });
}

async function list(req, res) {
  const result = await orders.listForCustomer(req.auth.userId, req.valid.query);
  return sendSuccess(res, result.items, { meta: result.meta });
}

async function get(req, res) {
  return sendSuccess(res, await orders.getForCustomer(req.auth.userId, req.valid.params.id));
}

async function cancel(req, res) {
  const order = await orders.cancelByCustomer(req.auth.userId, req.valid.params.id, req.valid.body);
  return sendSuccess(res, order, { message: 'Order cancelled.' });
}

// ---- Vendor -------------------------------------------------------------------
async function vendorList(req, res) {
  const result = await orders.listForVendor(req.auth.userId, req.valid.query);
  return sendSuccess(res, result.items, { meta: result.meta });
}

async function vendorGet(req, res) {
  return sendSuccess(res, await orders.getForVendor(req.auth.userId, req.valid.params.id));
}

const vendorAction = (action, message) => async (req, res) => {
  const result = await orders.vendorAction(req.auth.userId, req.valid.params.id, action, req.valid.body);
  return sendSuccess(res, result, { message });
};

// ---- Admin --------------------------------------------------------------------
async function adminList(req, res) {
  const result = await orders.listForAdmin(req.valid.query);
  return sendSuccess(res, result.items, { meta: result.meta });
}

async function adminGet(req, res) {
  return sendSuccess(res, await orders.getForAdmin(req.valid.params.id));
}

async function adminCancel(req, res) {
  const result = await orders.cancelByAdmin(req.valid.params.id, req.auth, req.valid.body, requestContext(req));
  return sendSuccess(res, result, { message: 'Order cancelled.' });
}

// ---- Development only -------------------------------------------------------------
/** Pretends the customer paid (until M-Pesa is connected in Phase 10). Never mounted outside development. */
module.exports = {
  quote,
  deliverySlots,
  checkout,
  list,
  get,
  cancel,
  vendorList,
  vendorGet,
  vendorAccept: vendorAction('accept', 'Order accepted.'),
  vendorPreparing: vendorAction('preparing', 'Marked as preparing.'),
  vendorReady: vendorAction('ready', 'Marked as ready for pickup.'),
  vendorReject: vendorAction('reject', 'Order declined; the customer has been told.'),
  adminList,
  adminGet,
  adminCancel,
};
