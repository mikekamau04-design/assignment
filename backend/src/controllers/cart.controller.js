'use strict';

const cart = require('../services/cart.service');
const addressService = require('../services/address.service');
const { sendSuccess } = require('../utils/response');

/** The delivery address (optional) whose radius the cart is checked against. */
async function originOf(req, addressId) {
  return addressId ? addressService.originFor(req.auth.userId, addressId) : null;
}

async function view(req, res) {
  return sendSuccess(res, await cart.view(req.auth.userId, await originOf(req, req.valid.query.addressId)));
}

async function addItem(req, res) {
  const origin = await originOf(req, req.valid.body.addressId);
  const result = await cart.addItem(req.auth.userId, req.valid.body, origin);
  return sendSuccess(res, result, { message: 'Added to cart.' });
}

async function updateItem(req, res) {
  const origin = await originOf(req, req.valid.body.addressId);
  return sendSuccess(res, await cart.updateItem(req.auth.userId, req.valid.params.id, req.valid.body.quantity, origin));
}

async function removeItem(req, res) {
  return sendSuccess(res, await cart.removeItem(req.auth.userId, req.valid.params.id), {
    message: 'Removed from cart.',
  });
}

async function clear(req, res) {
  return sendSuccess(res, await cart.clear(req.auth.userId), { message: 'Cart emptied.' });
}

/** Pre-checkout check against the chosen delivery address. */
async function validate(req, res) {
  const result = await cart.view(req.auth.userId, await originOf(req, req.valid.body.addressId));
  return sendSuccess(res, result, {
    message: result.summary.canCheckout
      ? 'Your cart is ready for checkout.'
      : 'Some items need attention before checkout.',
  });
}

module.exports = { view, addItem, updateItem, removeItem, clear, validate };
