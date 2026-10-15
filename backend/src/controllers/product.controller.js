'use strict';

const productService = require('../services/product.service');
const catalog = require('../services/catalog.service');
const productAdmin = require('../services/productAdmin.service');
const addressService = require('../services/address.service');
const { sendSuccess } = require('../utils/response');
const { requestContext } = require('../utils/requestContext');

// ---- Vendor app ------------------------------------------------------------------
async function vendorList(req, res) {
  const result = await productService.list(req.auth.userId, req.valid.query);
  return sendSuccess(res, result.items, { meta: result.meta });
}

async function vendorGet(req, res) {
  return sendSuccess(res, await productService.get(req.auth.userId, req.valid.params.id));
}

async function vendorCreate(req, res) {
  const product = await productService.create(req.auth.userId, req.valid.body);
  const message =
    product.status === 'PENDING_APPROVAL'
      ? 'Product saved. It will appear once AfriCart approves it.'
      : 'Product added.';
  return sendSuccess(res, product, { statusCode: 201, message });
}

async function vendorUpdate(req, res) {
  const product = await productService.update(req.auth.userId, req.valid.params.id, req.valid.body);
  return sendSuccess(res, product, { message: 'Product updated.' });
}

async function vendorSetOptions(req, res) {
  const product = await productService.setOptions(req.auth.userId, req.valid.params.id, req.valid.body);
  return sendSuccess(res, product, { message: product.options.length ? 'Options saved.' : 'Options removed.' });
}

async function vendorDelete(req, res) {
  await productService.remove(req.auth.userId, req.valid.params.id);
  return sendSuccess(res, null, { message: 'Product deleted.' });
}

async function vendorAddImages(req, res) {
  const files = (req.files && req.files.images) || [];
  const product = await productService.addImages(req.auth.userId, req.valid.params.id, files, requestContext(req));
  return sendSuccess(res, product, { message: 'Photos added.' });
}

async function vendorRemoveImage(req, res) {
  const { id, imageId } = req.valid.params;
  return sendSuccess(res, await productService.removeImage(req.auth.userId, id, imageId), {
    message: 'Photo removed.',
  });
}

async function vendorReorderImages(req, res) {
  const product = await productService.reorderImages(req.auth.userId, req.valid.params.id, req.valid.body.imageIds);
  return sendSuccess(res, product, { message: 'Photo order saved.' });
}

// ---- Customer app ----------------------------------------------------------------
async function search(req, res) {
  const origin = await addressService.resolveOrigin(req.auth.userId, req.valid.query);
  const result = await catalog.search(origin, req.valid.query);
  return sendSuccess(res, result.items, { meta: result.meta });
}

async function shopProducts(req, res) {
  const origin = await addressService.resolveOrigin(req.auth.userId, req.valid.query);
  const result = await catalog.shopProducts(req.valid.params.slug, origin, req.valid.query);
  return sendSuccess(res, result.items, { meta: result.meta });
}

async function productDetail(req, res) {
  const origin = await addressService.resolveOrigin(req.auth.userId, req.valid.query);
  return sendSuccess(
    res,
    await catalog.productDetail(req.valid.params.id, origin, { countyId: origin.countyId ?? null }),
  );
}

// ---- Admin -------------------------------------------------------------------------
async function adminList(req, res) {
  const result = await productAdmin.list(req.valid.query);
  return sendSuccess(res, result.items, { meta: result.meta });
}

const decision = (fn, message) => async (req, res) => {
  await fn(req.valid.params.id, req.auth, req.valid.body, requestContext(req));
  return sendSuccess(res, null, { message });
};

module.exports = {
  vendorList,
  vendorGet,
  vendorCreate,
  vendorUpdate,
  vendorSetOptions,
  vendorDelete,
  vendorAddImages,
  vendorRemoveImage,
  vendorReorderImages,
  search,
  shopProducts,
  productDetail,
  adminList,
  adminApprove: decision(productAdmin.approve, 'Product approved.'),
  adminReject: decision(productAdmin.reject, 'Product rejected; the vendor has been told why.'),
  adminSuspend: decision(productAdmin.suspend, 'Product suspended.'),
  adminReinstate: decision(productAdmin.reinstate, 'Product reinstated.'),
  adminEdit: decision(productAdmin.edit, 'Product updated.'),
};
