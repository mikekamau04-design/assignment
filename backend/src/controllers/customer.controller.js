'use strict';

const addressService = require('../services/address.service');
const discovery = require('../services/discovery.service');
const locationService = require('../services/location.service');
const accountService = require('../services/account.service');
const { sendSuccess } = require('../utils/response');
const { requestContext } = require('../utils/requestContext');

// ---- Addresses --------------------------------------------------------------
async function listAddresses(req, res) {
  return sendSuccess(res, await addressService.list(req.auth.userId));
}

async function createAddress(req, res) {
  const address = await addressService.create(req.auth.userId, req.valid.body);
  return sendSuccess(res, address, { statusCode: 201, message: 'Address saved.' });
}

async function getAddress(req, res) {
  return sendSuccess(res, await addressService.get(req.auth.userId, req.valid.params.id));
}

async function updateAddress(req, res) {
  const address = await addressService.update(req.auth.userId, req.valid.params.id, req.valid.body);
  return sendSuccess(res, address, { message: 'Address updated.' });
}

async function deleteAddress(req, res) {
  await addressService.remove(req.auth.userId, req.valid.params.id);
  return sendSuccess(res, null, { message: 'Address deleted.' });
}

// ---- Discovery --------------------------------------------------------------
function originFrom(req, query) {
  return addressService.resolveOrigin(req.auth.userId, query);
}

async function nearbyShops(req, res) {
  const query = req.valid.query;
  const origin = await originFrom(req, query);
  const result = await discovery.nearby(origin, query);
  return sendSuccess(res, result.items, { meta: result.meta });
}

async function shopDetail(req, res) {
  const origin = await originFrom(req, req.valid.query);
  return sendSuccess(res, await discovery.shopDetail(req.valid.params.slug, origin));
}

// ---- Location ---------------------------------------------------------------
async function resolveLocation(req, res) {
  const { lat, lng } = req.valid.body;
  return sendSuccess(res, await locationService.resolve(lat, lng));
}

// ---- Account ----------------------------------------------------------------
async function getProfile(req, res) {
  return sendSuccess(res, await accountService.getProfile(req.auth.userId));
}

async function updateProfile(req, res) {
  const profile = await accountService.updateProfile(req.auth.userId, req.valid.body);
  return sendSuccess(res, profile, { message: 'Profile updated.' });
}

async function setPhone(req, res) {
  return sendSuccess(res, await accountService.setPhone(req.auth, req.valid.body.phone, requestContext(req)), {
    message: 'Phone number saved.',
  });
}

async function registerDevice(req, res) {
  await accountService.registerDevice(req.auth, req.valid.body);
  return sendSuccess(res, null, { message: 'Device registered for notifications.' });
}

async function unregisterDevice(req, res) {
  await accountService.unregisterDevice(req.auth, req.valid.body.token);
  return sendSuccess(res, null, { message: 'Device removed.' });
}

async function exportData(req, res) {
  res.set('Content-Disposition', 'attachment; filename="africart-my-data.json"');
  res.set('Cache-Control', 'no-store');
  return sendSuccess(res, await accountService.exportData(req.auth.userId));
}

async function deleteAccount(req, res) {
  await accountService.deleteAccount(req.auth, req.valid.body, requestContext(req));
  return sendSuccess(res, null, { message: 'Your account has been deleted.' });
}

async function publicSettings(req, res) {
  res.set('Cache-Control', 'public, max-age=300');
  return sendSuccess(res, await accountService.publicSettings());
}

module.exports = {
  setPhone,
  listAddresses,
  createAddress,
  getAddress,
  updateAddress,
  deleteAddress,
  nearbyShops,
  shopDetail,
  resolveLocation,
  getProfile,
  updateProfile,
  registerDevice,
  unregisterDevice,
  exportData,
  deleteAccount,
  publicSettings,
};
