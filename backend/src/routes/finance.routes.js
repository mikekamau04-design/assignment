'use strict';

/**
 * Super Admin financial management, mounted at /super-admin/finance.
 *
 * Every route needs a Super Admin account (role) AND the specific permission,
 * checked on the server. Changes to money also need a recent password check
 * (POST /auth/reauthenticate) and are rate-limited.
 *
 *   Pricing rules (commissions.edit to change, finance.view to read)
 *     GET    /pricing                         versions (in force, scheduled, history)
 *     POST   /pricing/preview                 impact of proposed rules on recent orders
 *     POST   /pricing                         schedule a new version { config, effectiveFrom?, reason, reference? }
 *     POST   /pricing/:version/restore        new version with an older version's rules
 *     POST   /pricing/:version/cancel         cancel a version that has not started
 *   Transactions (finance.view)
 *     GET    /transactions                    paid orders with their full split, filters + sorting
 *     GET    /transactions/export?format=csv|pdf
 *     GET    /transactions/:orderId           complete breakdown, ledger, corrections
 *   Analytics (finance.view)
 *     GET    /summary?from&to&shopId&riderId&method&status   (+ /summary/export)
 *   Corrections and wallet adjustments
 *     POST   /adjustments/preview             (finance.correct) what it would do, nothing saved
 *     POST   /adjustments                     (finance.correct, Idempotency-Key) request
 *     GET    /adjustments, /adjustments/:id   (finance.view)
 *     POST   /adjustments/:id/approve|reject  (finance.approve, never your own)
 *     POST   /adjustments/:id/cancel          (the requester)
 *     POST   /evidence                        (finance.correct) upload a PDF/image, returns its key
 *     GET    /adjustments/:id/evidence        (finance.view)
 *   Audit (finance.audit)
 *     GET    /audit, /audit/export?format=csv|pdf
 */

const { Router } = require('express');
const { z } = require('zod');
const rules = require('../services/finance/pricingRules.service');
const tx = require('../services/finance/transactions.service');
const adjustments = require('../services/finance/adjustments.service');
const exportsService = require('../services/finance/exports.service');
const uploads = require('../services/upload.service');
const storage = require('../providers/storage');
const { validate } = require('../middleware/validate');
const { requireRole, requirePermission, requireRecentAuth } = require('../middleware/authorize');
const { uploadFields, fileOf } = require('../middleware/upload');
const { limiter } = require('../middleware/rateLimiter');
const { sendSuccess } = require('../utils/response');
const { requestContext } = require('../utils/requestContext');
const AppError = require('../utils/AppError');

const can = (p) => requirePermission(p);
const recent = requireRecentAuth();
const changeLimiter = limiter({ name: 'finance-change', windowMs: 60_000, limit: 20 });

const reason = z.string().trim().min(10, 'Explain the reason (at least 10 characters)').max(1000);
const optionalText = (max) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .or(z.literal('').transform(() => undefined));
const day = z.coerce.date();
const v = {
  version: z.object({ version: z.coerce.number().int().min(1) }),
  orderId: z.object({ orderId: z.uuid() }),
  id: z.object({ id: z.uuid() }),
  schedule: z.strictObject({
    config: z.unknown(),
    effectiveFrom: z.coerce.date().optional(),
    reason,
    reference: optionalText(100),
  }),
  restore: z.strictObject({ effectiveFrom: z.coerce.date().optional(), reason, reference: optionalText(100) }),
  cancel: z.strictObject({ reason }),
  preview: z.strictObject({ config: z.unknown(), days: z.number().int().min(1).max(365).optional() }),
  transactions: z.object({
    from: day.optional(),
    to: day.optional(),
    status: z.string().max(40).optional(),
    paymentStatus: z
      .enum(['PENDING', 'INITIATED', 'SUCCESSFUL', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED'])
      .optional(),
    method: z.enum(['MPESA', 'CARD']).optional(),
    shopId: z.uuid().optional(),
    riderId: z.uuid().optional(),
    orderNumber: z.string().trim().max(40).optional(),
    transactionId: z.string().trim().max(80).optional(),
    commissionBps: z.coerce.number().int().min(0).max(10_000).optional(),
    refundStatus: z.enum(['NONE', 'PENDING', 'FAILED', 'REFUNDED']).optional(),
    adjusted: z.stringbool().optional(),
    minTotalCents: z.coerce.number().int().min(0).optional(),
    maxTotalCents: z.coerce.number().int().min(0).optional(),
    sort: z.enum(['placedAt', 'total', 'revenue', 'commission']).default('placedAt'),
    direction: z.enum(['asc', 'desc']).default('desc'),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    format: z.enum(['csv', 'pdf']).default('csv'),
  }),
  summary: z.object({
    from: day.optional(),
    to: day.optional(),
    shopId: z.uuid().optional(),
    riderId: z.uuid().optional(),
    method: z.enum(['MPESA', 'CARD']).optional(),
    status: z.string().max(40).optional(),
    format: z.enum(['csv', 'pdf']).default('pdf'),
  }),
  adjustmentPreview: z.strictObject({
    kind: z.enum(Object.keys(adjustments.CATEGORIES)),
    input: z.record(z.string(), z.unknown()),
  }),
  adjustment: z.strictObject({
    kind: z.enum(Object.keys(adjustments.CATEGORIES)),
    category: z.string().max(60),
    input: z.record(z.string(), z.unknown()),
    reason,
    evidenceReference: optionalText(200),
    evidenceKey: optionalText(300),
  }),
  adjustments: z.object({
    status: z.enum(['PENDING_APPROVAL', 'REJECTED', 'COMPLETED', 'FAILED', 'CANCELLED']).optional(),
    kind: z.enum(Object.keys(adjustments.CATEGORIES)).optional(),
    orderId: z.uuid().optional(),
    q: z.string().trim().max(100).optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  }),
  decision: z.strictObject({ note: optionalText(1000) }),
  rejection: z.strictObject({ note: z.string().trim().min(5, 'Say why it is rejected').max(1000) }),
  audit: z.object({
    from: day.optional(),
    to: day.optional(),
    action: z.string().max(60).optional(),
    q: z.string().trim().max(100).optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    format: z.enum(['csv', 'pdf']).default('csv'),
  }),
};

/** Default period for the summary: the last 30 days. */
function period(q) {
  const to = q.to ?? new Date();
  const from = q.from ?? new Date(to.getTime() - 30 * 86_400_000);
  if (from >= to) throw new AppError('VALIDATION_ERROR', 'The start must be before the end.');
  return { ...q, from, to };
}

function sendFile(res, file) {
  res.set({
    'Content-Type': file.type,
    'Content-Disposition': `attachment; filename="${file.name}"`,
    'Cache-Control': 'no-store',
  });
  return res.send(file.body);
}

const router = Router();
// Mounted inside the Super Admin router (already: authenticated ADMIN app session).
router.use(requireRole('SUPER_ADMIN'));

// ---- Pricing rules -----------------------------------------------------------------------------
router.get('/pricing', can('finance.view'), async (req, res) => sendSuccess(res, await rules.list()));
router.post('/pricing/preview', can('finance.view'), validate({ body: v.preview }), async (req, res) =>
  sendSuccess(res, await rules.preview(req.valid.body.config, { days: req.valid.body.days })),
);
router.post(
  '/pricing',
  can('commissions.edit'),
  recent,
  changeLimiter,
  validate({ body: v.schedule }),
  async (req, res) =>
    sendSuccess(res, await rules.schedule(req.auth, req.valid.body, requestContext(req)), { statusCode: 201 }),
);
router.post(
  '/pricing/:version/restore',
  can('commissions.edit'),
  recent,
  changeLimiter,
  validate({ params: v.version, body: v.restore }),
  async (req, res) =>
    sendSuccess(res, await rules.restore(req.auth, req.valid.params.version, req.valid.body, requestContext(req)), {
      statusCode: 201,
    }),
);
router.post(
  '/pricing/:version/cancel',
  can('commissions.edit'),
  recent,
  validate({ params: v.version, body: v.cancel }),
  async (req, res) =>
    sendSuccess(res, await rules.cancel(req.auth, req.valid.params.version, req.valid.body, requestContext(req))),
);

// ---- Transactions and analytics -------------------------------------------------------------
router.get('/transactions', can('finance.view'), validate({ query: v.transactions }), async (req, res) => {
  const { items, meta } = await tx.list(req.valid.query);
  return sendSuccess(res, items, { meta });
});
router.get('/transactions/export', can('finance.view'), validate({ query: v.transactions }), async (req, res) =>
  sendFile(
    res,
    await exportsService.transactions(req.auth, req.valid.query, req.valid.query.format, requestContext(req)),
  ),
);
router.get('/transactions/:orderId', can('finance.view'), validate({ params: v.orderId }), async (req, res) =>
  sendSuccess(res, await tx.detail(req.valid.params.orderId)),
);
router.get('/summary', can('finance.view'), validate({ query: v.summary }), async (req, res) =>
  sendSuccess(res, await tx.summary(period(req.valid.query))),
);
router.get('/summary/export', can('finance.view'), validate({ query: v.summary }), async (req, res) => {
  const q = period(req.valid.query);
  return sendFile(res, await exportsService.summary(req.auth, q, q.format, requestContext(req)));
});

// ---- Corrections and adjustments -------------------------------------------------------------
router.get('/adjustments', can('finance.view'), validate({ query: v.adjustments }), async (req, res) => {
  const { items, meta } = await adjustments.list(req.valid.query);
  return sendSuccess(res, items, { meta });
});
router.post('/adjustments/preview', can('finance.correct'), validate({ body: v.adjustmentPreview }), async (req, res) =>
  sendSuccess(res, await adjustments.preview(req.valid.body)),
);
router.post(
  '/adjustments',
  can('finance.correct'),
  recent,
  changeLimiter,
  validate({ body: v.adjustment }),
  async (req, res) => {
    const result = await adjustments.request(req.auth, req.valid.body, req.get('idempotency-key'), requestContext(req));
    return sendSuccess(res, result, { statusCode: result.replayed ? 200 : 201 });
  },
);
router.get('/adjustments/:id', can('finance.view'), validate({ params: v.id }), async (req, res) =>
  sendSuccess(res, await adjustments.get(req.valid.params.id)),
);
router.post(
  '/adjustments/:id/approve',
  can('finance.approve'),
  recent,
  changeLimiter,
  validate({ params: v.id, body: v.decision }),
  async (req, res) =>
    sendSuccess(res, await adjustments.approve(req.valid.params.id, req.auth, req.valid.body, requestContext(req))),
);
router.post(
  '/adjustments/:id/reject',
  can('finance.approve'),
  recent,
  validate({ params: v.id, body: v.rejection }),
  async (req, res) =>
    sendSuccess(res, await adjustments.reject(req.valid.params.id, req.auth, req.valid.body, requestContext(req))),
);
router.post(
  '/adjustments/:id/cancel',
  can('finance.correct'),
  validate({ params: v.id, body: v.decision }),
  async (req, res) =>
    sendSuccess(res, await adjustments.cancel(req.valid.params.id, req.auth, req.valid.body, requestContext(req))),
);
router.get('/adjustments/:id/evidence', can('finance.view'), validate({ params: v.id }), async (req, res) => {
  const file = await adjustments.evidence(req.valid.params.id);
  res.set({
    'Content-Type': file.mime,
    'Content-Disposition': `inline; filename="${file.name}"`,
    'Cache-Control': 'no-store',
  });
  return res.send(file.body);
});
router.post(
  '/evidence',
  can('finance.correct'),
  changeLimiter,
  uploadFields([{ name: 'file', maxCount: 1 }], { maxFileBytes: 5 * 1024 * 1024 }),
  async (req, res) => {
    const file = fileOf(req, 'file');
    if (!file) throw new AppError('FILE_REQUIRED', 'Attach a PDF or image as "file".');
    const prepared = await uploads.prepare(file, {
      kind: 'document',
      ctx: requestContext(req),
      userId: req.auth.userId,
    });
    const key = await storage.put({
      visibility: 'private',
      folder: 'finance-evidence',
      ext: prepared.ext,
      body: prepared.buffer,
    });
    return sendSuccess(res, { evidenceKey: key, sizeBytes: prepared.size }, { statusCode: 201 });
  },
);

// ---- Financial audit ------------------------------------------------------------------------------
router.get('/audit', can('finance.audit'), validate({ query: v.audit }), async (req, res) => {
  const { items, meta } = await tx.auditHistory(req.valid.query);
  return sendSuccess(res, items, { meta });
});
router.get('/audit/export', can('finance.audit'), validate({ query: v.audit }), async (req, res) =>
  sendFile(
    res,
    await exportsService.auditHistory(req.auth, req.valid.query, req.valid.query.format, requestContext(req)),
  ),
);

module.exports = router;
