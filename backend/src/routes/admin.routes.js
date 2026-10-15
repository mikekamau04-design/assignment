'use strict';

/**
 * Admin dashboard API (/admin/...). Every route needs an ADMIN-app session AND the
 * named permission, checked live from the database. More groups arrive in Phase 13.
 */

const { Router } = require('express');
const ac = require('../controllers/adminVendor.controller');
const rc = require('../controllers/rider.controller');
const rv = require('../validators/rider.validators');
const pc = require('../controllers/product.controller');
const pv = require('../validators/product.validators');
const cat = require('../controllers/category.controller');
const catv = require('../validators/category.validators');
const oc = require('../controllers/order.controller');
const ov = require('../validators/order.validators');
const dc = require('../controllers/delivery.controller');
const dv = require('../validators/delivery.validators');
const v = require('../validators/vendor.validators');
const fin = require('../controllers/payment.controller');
const fv = require('../validators/payment.validators');
const rtc = require('../controllers/rating.controller');
const rtv = require('../validators/rating.validators');
const adc = require('../controllers/advertisement.controller');
const adv = require('../validators/advertisement.validators');
const { uploadFields } = require('../middleware/upload');
const admin = require('../controllers/admin.controller');
const av = require('../validators/admin.validators');
const securityRoutes = require('./security.routes');
const supportRoutes = require('./support.routes');
const promoRoutes = require('./promo.routes');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { requireApp, requirePermission } = require('../middleware/authorize');

const router = Router();
router.use(authenticate, requireApp('ADMIN'));

const can = (permission) => requirePermission(permission);

// Dashboard home
router.get('/dashboard', can('dashboard.view'), admin.overview);

// Users (customers; vendors and riders also have their own sections below)
router.get('/users', can('users.view'), validate({ query: av.userList }), admin.listUsers);
router.get('/users/:id', can('users.view'), validate({ params: av.userParams }), admin.getUser);
router.patch(
  '/users/:id',
  can('users.edit'),
  validate({ params: av.userParams, body: av.userUpdate }),
  admin.updateUser,
);
router.post(
  '/users/:id/suspend',
  can('users.suspend'),
  validate({ params: av.userParams, body: av.suspend }),
  admin.suspendUser,
);
router.post(
  '/users/:id/reactivate',
  can('users.suspend'),
  validate({ params: av.userParams, body: av.reactivate }),
  admin.reactivateUser,
);
router.post(
  '/users/:id/sign-out',
  can('users.suspend'),
  validate({ params: av.userParams, body: av.withReason }),
  admin.signOutUser,
);

// Audit log (export needs reports.export as well)
router.get('/audit-logs', can('audit.view'), validate({ query: av.auditList }), admin.auditList);
router.get('/audit-logs/facets', can('audit.view'), admin.auditFacets);
router.get('/audit-logs/verify', can('audit.view'), admin.auditVerify);
router.get(
  '/audit-logs/export',
  can('audit.view'),
  can('reports.export'),
  validate({ query: av.auditList }),
  admin.auditExport,
);

// Reports
router.get(
  '/reports/:type',
  can('reports.export'),
  validate({ params: av.reportParams, query: av.reportQuery }),
  admin.report,
);

// Settings (read-only here; the Super Admin changes them in Phase 14)
router.get('/settings', can('settings.view'), admin.listSettings);
router.get(
  '/settings/:key/history',
  can('settings.view'),
  validate({ params: av.settingParams }),
  admin.settingHistory,
);

// Vendors
router.get('/vendors', can('vendors.view'), validate({ query: v.adminList }), ac.list);
// Map of every shop and branch (before /vendors/:id so "map" is not taken for an id)
router.get(
  '/vendors/map',
  can('vendors.view'),
  validate({
    query: require('zod').z.object({ countyId: require('../validators/common.validators').countyId.optional() }),
  }),
  async (req, res) =>
    require('../utils/response').sendSuccess(
      res,
      await require('../services/vendorAdmin.service').mapShops(req.valid.query),
    ),
);
router.get('/vendors/:id', can('vendors.approve'), validate({ params: v.vendorParams }), ac.detail);
router.get(
  '/vendors/:id/documents/:docId/file',
  can('vendors.approve'),
  validate({ params: v.documentParams }),
  ac.documentFile,
);
router.post(
  '/shops/:shopId/branch-decision',
  can('vendors.approve'),
  validate({ params: v.shopParams, body: v.branchDecision }),
  ac.decideBranch,
);
router.post(
  '/vendors/:id/approve',
  can('vendors.approve'),
  validate({ params: v.vendorParams, body: v.approve }),
  ac.approve,
);
router.post(
  '/vendors/:id/reject',
  can('vendors.approve'),
  validate({ params: v.vendorParams, body: v.reject }),
  ac.reject,
);
router.post(
  '/vendors/:id/suspend',
  can('users.suspend'),
  validate({ params: v.vendorParams, body: v.suspend }),
  ac.suspend,
);
router.post(
  '/vendors/:id/reactivate',
  can('users.suspend'),
  validate({ params: v.vendorParams, body: v.reactivate }),
  ac.reactivate,
);

// Shop relocation requests
router.get(
  '/shop-location-requests',
  can('vendors.edit'),
  validate({ query: v.locationRequestList }),
  ac.listLocationRequests,
);
router.post(
  '/shop-location-requests/:id/decide',
  can('vendors.edit'),
  validate({ params: v.vendorParams, body: v.locationDecision }),
  ac.decideLocationRequest,
);

// Riders (fixed paths before /riders/:id)
router.get('/riders', can('riders.view'), validate({ query: rv.adminList }), rc.adminList);
router.get('/riders/map', can('riders.track'), validate({ query: rv.mapQuery }), rc.adminMap);
router.get('/riders/nearest', can('riders.track'), validate({ query: rv.nearestQuery }), rc.adminNearest);
router.get('/riders/:id', can('riders.approve'), validate({ params: v.vendorParams }), rc.adminDetail);
router.get(
  '/riders/:id/documents/:docId/file',
  can('riders.approve'),
  validate({ params: v.documentParams }),
  rc.adminDocumentFile,
);
router.post(
  '/riders/:id/approve',
  can('riders.approve'),
  validate({ params: v.vendorParams, body: v.approve }),
  rc.adminApprove,
);
router.post(
  '/riders/:id/reject',
  can('riders.approve'),
  validate({ params: v.vendorParams, body: v.reject }),
  rc.adminReject,
);
router.post(
  '/riders/:id/suspend',
  can('users.suspend'),
  validate({ params: v.vendorParams, body: v.suspend }),
  rc.adminSuspend,
);
router.post(
  '/riders/:id/reactivate',
  can('users.suspend'),
  validate({ params: v.vendorParams, body: v.reactivate }),
  rc.adminReactivate,
);

// Products (moderation)
router.get('/products', can('products.view'), validate({ query: pv.adminList }), pc.adminList);
router.post(
  '/products/:id/approve',
  can('products.moderate'),
  validate({ params: pv.productParams, body: pv.approve }),
  pc.adminApprove,
);
router.post(
  '/products/:id/reject',
  can('products.moderate'),
  validate({ params: pv.productParams, body: pv.withReason }),
  pc.adminReject,
);
router.post(
  '/products/:id/suspend',
  can('products.moderate'),
  validate({ params: pv.productParams, body: pv.withReason }),
  pc.adminSuspend,
);
router.post(
  '/products/:id/reinstate',
  can('products.moderate'),
  validate({ params: pv.productParams, body: pv.withReason }),
  pc.adminReinstate,
);
router.patch(
  '/products/:id',
  can('products.moderate'),
  validate({ params: pv.productParams, body: pv.adminEdit }),
  pc.adminEdit,
);

// Categories
router.get('/categories', can('categories.manage'), cat.adminTree);
router.post('/categories', can('categories.manage'), validate({ body: catv.createCategory }), cat.createCategory);
router.patch(
  '/categories/:id',
  can('categories.manage'),
  validate({ params: catv.params, body: catv.updateCategory }),
  cat.updateCategory,
);
router.delete('/categories/:id', can('categories.manage'), validate({ params: catv.params }), cat.deleteCategory);
router.post(
  '/categories/:id/subcategories',
  can('categories.manage'),
  validate({ params: catv.params, body: catv.createSubcategory }),
  cat.createSubcategory,
);
router.patch(
  '/subcategories/:id',
  can('categories.manage'),
  validate({ params: catv.params, body: catv.updateSubcategory }),
  cat.updateSubcategory,
);
router.delete('/subcategories/:id', can('categories.manage'), validate({ params: catv.params }), cat.deleteSubcategory);

// Orders
router.get('/orders', can('orders.view'), validate({ query: ov.adminList }), oc.adminList);
router.get('/orders/:id', can('orders.view'), validate({ params: ov.orderParams }), oc.adminGet);
router.post(
  '/orders/:id/cancel',
  can('orders.manage'),
  validate({ params: ov.orderParams, body: ov.adminCancel }),
  oc.adminCancel,
);

// Deliveries (dispatch and reassignment)
router.get('/deliveries', can('orders.view'), validate({ query: dv.adminList }), dc.adminList);
router.get('/deliveries/:id', can('orders.view'), validate({ params: dv.deliveryParams }), dc.adminDetail);
router.get(
  '/deliveries/:id/candidate-riders',
  can('deliveries.reassign'),
  validate({ params: dv.deliveryParams, query: dv.candidates }),
  dc.adminCandidates,
);
router.post(
  '/deliveries/:id/assign',
  can('deliveries.reassign'),
  validate({ params: dv.deliveryParams, body: dv.assign }),
  dc.adminAssign,
);

// Finance (payments, ledger, refunds, withdrawals)
router.get('/finance/summary', can('transactions.view'), validate({ query: fv.summary }), fin.summary);
router.get('/finance/transactions', can('transactions.view'), validate({ query: fv.transactions }), fin.transactions);
router.get(
  '/finance/transactions/export',
  can('transactions.view'),
  can('reports.export'),
  validate({ query: fv.transactions }),
  fin.exportTransactions,
);
router.get('/finance/payments', can('transactions.view'), validate({ query: fv.payments }), fin.payments);
router.get(
  '/finance/payments/:id',
  can('transactions.view'),
  validate({ params: fv.paymentParams }),
  fin.paymentDetail,
);
router.post(
  '/finance/payments/:id/reconcile',
  can('transactions.view'),
  validate({ params: fv.paymentParams, body: fv.empty }),
  fin.reconcilePayment,
);
router.get('/finance/refunds', can('transactions.view'), validate({ query: fv.refunds }), fin.refunds);
router.post('/finance/refunds', can('refunds.issue'), validate({ body: fv.issueRefund }), fin.issueRefund);
router.post(
  '/finance/refunds/:id/retry',
  can('refunds.issue'),
  validate({ params: fv.paymentParams, body: fv.empty }),
  fin.retryRefund,
);
router.get('/finance/withdrawals', can('transactions.view'), validate({ query: fv.withdrawals }), fin.withdrawals);
router.post(
  '/finance/withdrawals/:id/approve',
  can('withdrawals.approve'),
  validate({ params: fv.paymentParams, body: fv.approveWithdrawal }),
  fin.approveWithdrawal,
);
router.post(
  '/finance/withdrawals/:id/reject',
  can('withdrawals.approve'),
  validate({ params: fv.paymentParams, body: fv.rejectWithdrawal }),
  fin.rejectWithdrawal,
);

// Ratings and reviews (moderation is audited)
router.get('/ratings', can('reviews.moderate'), validate({ query: rtv.adminList }), rtc.adminList);
router.post(
  '/reviews/:id/hide',
  can('reviews.moderate'),
  validate({ params: rtv.reviewParams, body: rtv.moderate }),
  rtc.hide,
);
router.post(
  '/reviews/:id/restore',
  can('reviews.moderate'),
  validate({ params: rtv.reviewParams, body: rtv.moderate }),
  rtc.restore,
);

// Advertisements (every change is audited)
const adImage = uploadFields([{ name: 'image', maxCount: 1 }]);
router.get('/advertisements', can('ads.manage'), validate({ query: adv.list }), adc.list);
router.post('/advertisements', can('ads.manage'), adImage, validate({ body: adv.create }), adc.create);
router.get('/advertisements/:id', can('ads.manage'), validate({ params: adv.params }), adc.get);
router.patch(
  '/advertisements/:id',
  can('ads.manage'),
  adImage,
  validate({ params: adv.params, body: adv.update }),
  adc.update,
);
router.delete('/advertisements/:id', can('ads.manage'), validate({ params: adv.params, body: adv.status }), adc.remove);
router.get(
  '/advertisements/:id/stats',
  can('ads.manage'),
  validate({ params: adv.params, query: adv.stats }),
  adc.stats,
);
for (const action of ['activate', 'deactivate', 'archive']) {
  router.post(
    `/advertisements/:id/${action}`,
    can('ads.manage'),
    validate({ params: adv.params, body: adv.status }),
    adc[action],
  );
}

// Security Center (Phase 16)
router.use('/security', securityRoutes);

// Support inbox (support.manage)
router.use('/support', supportRoutes.admin);

// Promo codes (promotions.manage)
router.use('/promotions', promoRoutes.admin);

module.exports = router;
