'use strict';

/**
 * Phase 14: /super-admin/... Everything here needs an ADMIN-app session AND the
 * named permission (checked live). By default only the SUPER_ADMIN role holds
 * these permissions; a Super Admin can delegate some through Roles & Permissions.
 */

const { Router } = require('express');
const sc = require('../controllers/superAdmin.controller');
const v = require('../validators/superAdmin.validators');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { requireApp, requirePermission, requireAnyPermission } = require('../middleware/authorize');

const financeRoutes = require('./finance.routes');
const { z } = require('zod');
const rankings = require('../services/superAdmin/rankings.service');
const { sendSuccess } = require('../utils/response');
const { requestContext } = require('../utils/requestContext');

const router = Router();
router.use(authenticate, requireApp('ADMIN'));

// Financial management (Super Admin only; see finance.routes.js)
router.use('/finance', financeRoutes);
const can = (...p) => requirePermission(...p);

// Admin Management
router.get('/admins', can('admins.manage'), sc.listAdmins);
router.post('/admins', can('admins.manage'), validate({ body: v.createAdmin }), sc.createAdmin);
router.patch('/admins/:id', can('admins.manage'), validate({ params: v.idParam, body: v.updateAdmin }), sc.updateAdmin);
router.post(
  '/admins/:id/deactivate',
  can('admins.manage'),
  validate({ params: v.idParam, body: v.withReason }),
  sc.deactivateAdmin,
);
router.post(
  '/admins/:id/reactivate',
  can('admins.manage'),
  validate({ params: v.idParam, body: v.withReason }),
  sc.reactivateAdmin,
);
router.post('/admins/:id/resend-invite', can('admins.manage'), validate({ params: v.idParam }), sc.resendInvite);

// Roles & Permissions
router.get('/roles', can('roles.manage'), sc.listRoles);
router.get('/permissions', can('roles.manage'), sc.listPermissions);
router.post('/roles', can('roles.manage'), validate({ body: v.createRole }), sc.createRole);
router.patch('/roles/:code', can('roles.manage'), validate({ params: v.codeParam, body: v.updateRole }), sc.updateRole);
router.delete('/roles/:code', can('roles.manage'), validate({ params: v.codeParam }), sc.deleteRole);

// Platform, commission and financial settings (the service checks the exact permission per setting)
router.patch(
  '/settings/:key',
  requireAnyPermission('settings.edit', 'commissions.edit', 'themes.manage', 'security.shield'),
  validate({ params: v.keyParam, body: v.updateSetting }),
  sc.updateSetting,
);

// Kenya Location Management
router.get('/locations', can('locations.manage'), sc.listLocations);
router.patch(
  '/counties/:id',
  can('locations.manage'),
  validate({ params: v.intIdParam, body: v.updateCounty }),
  sc.updateCounty,
);
router.post(
  '/counties/:id/sub-counties',
  can('locations.manage'),
  validate({ params: v.intIdParam, body: v.createSubCounty }),
  sc.createSubCounty,
);
router.patch(
  '/sub-counties/:id',
  can('locations.manage'),
  validate({ params: v.intIdParam, body: v.updateSubCounty }),
  sc.updateSubCounty,
);

// Vendor themes
router.get('/themes', can('themes.manage'), sc.themeOverview);
router.post(
  '/themes/shops/:shopId/reset',
  can('themes.manage'),
  validate({ params: v.shopParam, body: v.withReason }),
  sc.resetTheme,
);
router.post(
  '/themes/shops/:shopId/disable',
  can('themes.manage'),
  validate({ params: v.shopParam, body: v.withReason }),
  sc.disableTheme,
);
router.post(
  '/themes/shops/:shopId/enable',
  can('themes.manage'),
  validate({ params: v.shopParam, body: v.withReason }),
  sc.enableTheme,
);
router.post('/themes/presets', can('themes.manage'), validate({ body: v.createPreset }), sc.createPreset);
router.patch(
  '/themes/presets/:id',
  can('themes.manage'),
  validate({ params: v.intIdParam, body: v.updatePreset }),
  sc.updatePreset,
);
router.put('/themes/policy', can('themes.manage'), validate({ body: v.updatePolicy }), sc.updatePolicy);

// System audit (Section 55.6)
router.get('/system-audit', can('audit.view'), sc.auditQuestions);
router.get(
  '/system-audit/:question',
  can('audit.view'),
  validate({ params: v.systemAuditParams, query: v.systemAuditQuery }),
  sc.auditAnswer,
);

// Data & Intelligence (reads only the warehouse)
router.get('/analytics/options', can('analytics.view'), sc.analyticsOptions);

// Rankings: best shops (each branch on its own), riders and customers; PDF / CSV export
const rankingsQuery = z.object({
  type: z.enum(['shops', 'riders', 'customers']).default('shops'),
  metric: z.string().max(20).default('sales'),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  countyId: z.coerce.number().int().min(1).max(47).optional(),
  minRatings: z.coerce.number().int().min(1).max(100).default(3),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  format: z.enum(['pdf', 'csv']).default('pdf'),
});
router.get('/rankings', can('analytics.view'), validate({ query: rankingsQuery }), async (req, res) =>
  sendSuccess(res, await rankings.rank(req.valid.query)),
);
router.get(
  '/rankings/export',
  can('analytics.view', 'reports.export'),
  validate({ query: rankingsQuery }),
  async (req, res) => {
    const file = await rankings.exportRanking(req.auth, req.valid.query, req.valid.query.format, requestContext(req));
    res.set({
      'Content-Type': file.type,
      'Content-Disposition': `attachment; filename="${file.name}"`,
      'Cache-Control': 'no-store',
    });
    return res.send(file.body);
  },
);
router.get(
  '/analytics/product-search',
  can('analytics.view'),
  validate({ query: v.productSearch }),
  sc.analyticsProducts,
);
router.get(
  '/analytics/:section/export',
  can('analytics.view', 'reports.export'),
  validate({ params: v.analyticsParams, query: v.analyticsQuery }),
  sc.analyticsExport,
);
router.get(
  '/analytics/:section',
  can('analytics.view'),
  validate({ params: v.analyticsParams, query: v.analyticsQuery }),
  sc.analyticsSection,
);
router.get('/warehouse', can('analytics.view'), sc.warehouseStatus);
router.post('/warehouse/run', can('warehouse.manage'), validate({ body: v.runWarehouse }), sc.runWarehouse);

module.exports = router;
