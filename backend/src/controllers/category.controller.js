'use strict';

const categories = require('../services/category.service');
const { sendSuccess } = require('../utils/response');
const { requestContext } = require('../utils/requestContext');

async function publicTree(req, res) {
  res.set('Cache-Control', 'public, max-age=600');
  return sendSuccess(res, await categories.publicTree());
}

async function adminTree(req, res) {
  return sendSuccess(res, await categories.adminTree());
}

async function createCategory(req, res) {
  const id = await categories.createCategory(req.auth, req.valid.body, requestContext(req));
  return sendSuccess(res, { id }, { statusCode: 201, message: 'Category created.' });
}

async function updateCategory(req, res) {
  await categories.updateCategory(req.auth, req.valid.params.id, req.valid.body, requestContext(req));
  return sendSuccess(res, null, { message: 'Category updated.' });
}

async function deleteCategory(req, res) {
  await categories.deleteCategory(req.auth, req.valid.params.id, requestContext(req));
  return sendSuccess(res, null, { message: 'Category deleted.' });
}

async function createSubcategory(req, res) {
  const id = await categories.createSubcategory(req.auth, req.valid.params.id, req.valid.body, requestContext(req));
  return sendSuccess(res, { id }, { statusCode: 201, message: 'Subcategory created.' });
}

async function updateSubcategory(req, res) {
  await categories.updateSubcategory(req.auth, req.valid.params.id, req.valid.body, requestContext(req));
  return sendSuccess(res, null, { message: 'Subcategory updated.' });
}

async function deleteSubcategory(req, res) {
  await categories.deleteSubcategory(req.auth, req.valid.params.id, requestContext(req));
  return sendSuccess(res, null, { message: 'Subcategory deleted.' });
}

module.exports = {
  publicTree,
  adminTree,
  createCategory,
  updateCategory,
  deleteCategory,
  createSubcategory,
  updateSubcategory,
  deleteSubcategory,
};
