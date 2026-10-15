'use strict';

/**
 * Phase 7 customer-facing and vendor product routes:
 *   /categories                    public category tree
 *   /products/search, /products/:id   customer app (radius enforced)
 *   /vendors/:slug/products        customer app (a shop's products)
 *   /vendors/me/products/...       vendor app
 *   /cart/...                      customer app
 */

const { Router } = require('express');
const pc = require('../controllers/product.controller');
const cc = require('../controllers/cart.controller');
const cat = require('../controllers/category.controller');
const pv = require('../validators/product.validators');
const cv = require('../validators/cart.validators');
const { shopParams } = require('../validators/customer.validators');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { requireApp } = require('../middleware/authorize');
const { vendorBranch } = require('../middleware/branch');
const { uploadFields } = require('../middleware/upload');

const customerOnly = [authenticate, requireApp('CUSTOMER')];
const vendorOnly = [authenticate, requireApp('VENDOR'), vendorBranch]; // X-Shop-Id: which branch

const categories = Router();
categories.get('/', cat.publicTree);

const productsRouter = Router();
productsRouter.get('/search', customerOnly, validate({ query: pv.search }), pc.search);
productsRouter.get(
  '/:id',
  customerOnly,
  validate({ params: pv.productParams, query: pv.originQuery }),
  pc.productDetail,
);

// Mounted at /vendors, before the /vendors/:slug shop page.
const vendorProducts = Router();
vendorProducts.get('/me/products', vendorOnly, validate({ query: pv.vendorList }), pc.vendorList);
vendorProducts.post('/me/products', vendorOnly, validate({ body: pv.createProduct }), pc.vendorCreate);
vendorProducts.get('/me/products/:id', vendorOnly, validate({ params: pv.productParams }), pc.vendorGet);
vendorProducts.patch(
  '/me/products/:id',
  vendorOnly,
  validate({ params: pv.productParams, body: pv.updateProduct }),
  pc.vendorUpdate,
);
// Options (size, weight, colour...): the full list is sent each time (UPDATE-6).
vendorProducts.put(
  '/me/products/:id/options',
  vendorOnly,
  validate({ params: pv.productParams, body: pv.setOptions }),
  pc.vendorSetOptions,
);
vendorProducts.delete('/me/products/:id', vendorOnly, validate({ params: pv.productParams }), pc.vendorDelete);
vendorProducts.post(
  '/me/products/:id/images',
  vendorOnly,
  uploadFields([{ name: 'images', maxCount: 5 }]),
  validate({ params: pv.productParams }),
  pc.vendorAddImages,
);
vendorProducts.put(
  '/me/products/:id/images/order',
  vendorOnly,
  validate({ params: pv.productParams, body: pv.reorderImages }),
  pc.vendorReorderImages,
);
vendorProducts.delete(
  '/me/products/:id/images/:imageId',
  vendorOnly,
  validate({ params: pv.imageParams }),
  pc.vendorRemoveImage,
);
vendorProducts.get(
  '/:slug/products',
  customerOnly,
  validate({ params: shopParams, query: pv.search }),
  pc.shopProducts,
);

const cart = Router();
cart.use(customerOnly);
cart.get('/', validate({ query: cv.view }), cc.view);
cart.post('/items', validate({ body: cv.addItem }), cc.addItem);
cart.patch('/items/:id', validate({ params: cv.itemParams, body: cv.updateItem }), cc.updateItem);
cart.delete('/items/:id', validate({ params: cv.itemParams }), cc.removeItem);
cart.delete('/', cc.clear);
cart.post('/validate', validate({ body: cv.validate }), cc.validate);

module.exports = { categories, products: productsRouter, vendorProducts, cart };
