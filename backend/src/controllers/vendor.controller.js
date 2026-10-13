'use strict';

const vendorService = require('../services/vendor.service');
const themeService = require('../services/theme.service');
const { fileOf } = require('../middleware/upload');
const { sendSuccess } = require('../utils/response');
const { requestContext } = require('../utils/requestContext');

function filesFrom(req, names) {
  return Object.fromEntries(names.map((n) => [n, fileOf(req, n)]).filter(([, f]) => f));
}

async function register(req, res) {
  const files = filesFrom(req, ['nationalIdFront', 'nationalIdBack', 'businessPermit', 'logo']);
  const result = await vendorService.register(req.valid.body, files, requestContext(req));
  return sendSuccess(res, result, {
    statusCode: 201,
    message:
      'Application received. AfriCart will review your documents; we have emailed you a code to verify your email.',
  });
}

async function shopNameAvailability(req, res) {
  return sendSuccess(res, {
    name: req.valid.query.name,
    available: await vendorService.isShopNameAvailable(req.valid.query.name),
  });
}

async function me(req, res) {
  return sendSuccess(res, await vendorService.getMe(req.auth.userId));
}

async function updateShop(req, res) {
  return sendSuccess(res, await vendorService.updateShop(req.auth.userId, req.valid.body), {
    message: 'Shop updated.',
  });
}

async function setOpen(req, res) {
  const result = await vendorService.setOpen(req.auth.userId, req.valid.body.isOpen);
  return sendSuccess(res, result, {
    message: req.valid.body.isOpen ? 'Your shop is now OPEN.' : 'Your shop is now CLOSED.',
  });
}

async function setHours(req, res) {
  return sendSuccess(res, await vendorService.setHours(req.auth.userId, req.valid.body.hours), {
    message: 'Opening hours saved.',
  });
}

function mediaHandler(kind) {
  return async (req, res) => {
    const result = await vendorService.setMedia(req.auth.userId, kind, fileOf(req, kind), requestContext(req));
    return sendSuccess(res, result, { message: kind === 'logo' ? 'Logo updated.' : 'Banner updated.' });
  };
}

async function addDocuments(req, res) {
  const files = filesFrom(req, ['nationalIdFront', 'nationalIdBack', 'businessPermit']);
  const result = await vendorService.addDocuments(req.auth.userId, files, requestContext(req));
  return sendSuccess(res, result, { message: 'Documents uploaded for review.' });
}

async function requestLocationChange(req, res) {
  const result = await vendorService.requestLocationChange(req.auth.userId, req.valid.body);
  return sendSuccess(res, result, { statusCode: 201, message: 'Location change sent to AfriCart for approval.' });
}

async function getTheme(req, res) {
  return sendSuccess(res, await vendorService.getTheme(req.auth.userId));
}

async function previewTheme(req, res) {
  return sendSuccess(res, await themeService.preview(req.valid.body));
}

async function saveTheme(req, res) {
  return sendSuccess(res, await vendorService.saveTheme(req.auth.userId, req.valid.body), {
    message: 'Theme applied.',
  });
}

async function resetTheme(req, res) {
  return sendSuccess(res, await vendorService.resetTheme(req.auth.userId), {
    message: 'Theme reset to the AfriCart default.',
  });
}

async function listBranches(req, res) {
  return sendSuccess(res, await vendorService.listBranches(req.auth.userId));
}

async function requestBranch(req, res) {
  return sendSuccess(res, await vendorService.requestBranch(req.auth.userId, req.valid.body, requestContext(req)), {
    statusCode: 201,
  });
}

module.exports = {
  listBranches,
  requestBranch,
  register,
  shopNameAvailability,
  me,
  updateShop,
  setOpen,
  setHours,
  uploadLogo: mediaHandler('logo'),
  uploadBanner: mediaHandler('banner'),
  addDocuments,
  requestLocationChange,
  getTheme,
  previewTheme,
  saveTheme,
  resetTheme,
};
