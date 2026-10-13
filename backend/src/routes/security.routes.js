'use strict';

/**
 * Phase 16: Security Center (/admin/security/...). Mounted inside the admin router,
 * so every route already requires an ADMIN-app session.
 *   security.view       read the overview, events, IP history
 *   security.manage     triage events
 *   security.block_ip_permanent  permanent blocks
 *   security.block_ip   temporary blocks, allow-list, unblock
 *   security.shield     fix the attack shield level (Super Admin)
 *
 * Live traffic, the attack shield and the protection catalogue (DDoS and attack defence):
 *   GET /traffic      what is hitting the API right now (all API servers with Redis)
 *   GET /shield       the shield's mode, level, effects and signals
 *   PUT /shield       set AUTO or a fixed level, with a reason (audited)
 *   GET /protections  every protection: threat, how, action, thresholds, last 24 h, playbook
 */

const { Router } = require('express');
const { z } = require('zod');
const center = require('../services/security/securityCenter.service');
const ipRules = require('../services/security/ipRules.service');
const traffic = require('../services/security/traffic.service');
const shield = require('../services/security/shield.service');
const protections = require('../services/security/protections.service');
const users = require('../models/user.model');
const db = require('../config/database');
const AppError = require('../utils/AppError');
const { validate } = require('../middleware/validate');
const { requirePermission } = require('../middleware/authorize');
const { sendSuccess } = require('../utils/response');
const { requestContext } = require('../utils/requestContext');
const f = require('../validators/common.validators');

const page = z.coerce.number().int().min(1).max(10_000).default(1);
const limit = z.coerce.number().int().min(1).max(100).default(25);
const reason = z.string().trim().min(5, 'Give a reason (at least 5 characters)').max(500);
const ipText = z.string().trim().min(2).max(64);

const v = {
  overview: z.object({ hours: z.coerce.number().int().min(1).max(720).default(24) }),
  events: z.object({
    severity: z
      .string()
      .regex(/^(INFO|LOW|MEDIUM|HIGH|CRITICAL)(,(INFO|LOW|MEDIUM|HIGH|CRITICAL))*$/)
      .optional(),
    classification: z.enum(['SECURITY_EVENT', 'SUSPICIOUS', 'POTENTIAL_THREAT', 'CONFIRMED_INCIDENT']).optional(),
    status: z.enum(['OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'FALSE_POSITIVE']).optional(),
    type: z
      .string()
      .regex(/^[A-Z][A-Z_]+$/)
      .optional(),
    ip: ipText.optional(),
    userId: f.uuid.optional(),
    q: z.string().trim().min(2).max(100).optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    page,
    limit,
  }),
  eventParams: z.object({ id: z.coerce.number().int().positive() }),
  triage: z
    .strictObject({
      status: z.enum(['OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'FALSE_POSITIVE']).optional(),
      classification: z.enum(['SECURITY_EVENT', 'SUSPICIOUS', 'POTENTIAL_THREAT', 'CONFIRMED_INCIDENT']).optional(),
      note: z.string().trim().min(3).max(1000).optional(),
    })
    .refine((b) => b.status || b.classification, { message: 'Choose a status or classification' }),
  rules: z.object({
    status: z.enum(['ACTIVE', 'ENDED']).optional(),
    list: z.enum(['BLOCK', 'ALLOW']).optional(),
    q: z.string().trim().min(1).max(64).optional(),
    page,
    limit,
  }),
  addRule: z.strictObject({
    ip: ipText,
    list: z.enum(['BLOCK', 'ALLOW']),
    reason,
    // Hours until the rule ends; null = permanent (blocks: needs security.block_ip_permanent too).
    hours: z
      .number()
      .int()
      .min(1)
      .max(24 * 365)
      .nullable(),
  }),
  ruleParams: z.object({ id: f.uuid }),
  withReason: z.strictObject({ reason }),
  ipParams: z.object({ ip: ipText }),
  shield: z.strictObject({ mode: z.enum(['AUTO', 'NORMAL', 'ELEVATED', 'UNDER_ATTACK']), reason }),
};

const router = Router();
const can = (p) => requirePermission(p);

router.get('/overview', can('security.view'), validate({ query: v.overview }), async (req, res) =>
  sendSuccess(res, await center.overview(req.valid.query)),
);
router.get('/traffic', can('security.view'), async (req, res) => {
  res.set('Cache-Control', 'no-store');
  return sendSuccess(res, await traffic.liveView());
});
router.get('/shield', can('security.view'), async (req, res) => sendSuccess(res, await shield.status()));
router.put('/shield', can('security.shield'), validate({ body: v.shield }), async (req, res) =>
  sendSuccess(res, await shield.setMode(req.auth, req.valid.body, requestContext(req)), {
    message: req.valid.body.mode === 'AUTO' ? 'The shield follows live traffic again.' : 'Shield level fixed.',
  }),
);
router.get('/protections', can('security.view'), async (req, res) => sendSuccess(res, await protections.catalogue()));
router.get('/events/types', can('security.view'), async (req, res) => sendSuccess(res, await center.eventTypes()));
router.get('/events', can('security.view'), validate({ query: v.events }), async (req, res) => {
  const { items, meta } = await center.events(req.valid.query);
  return sendSuccess(res, items, { meta });
});
router.get('/events/:id', can('security.view'), validate({ params: v.eventParams }), async (req, res) =>
  sendSuccess(res, await center.event(req.valid.params.id)),
);
router.patch(
  '/events/:id',
  can('security.manage'),
  validate({ params: v.eventParams, body: v.triage }),
  async (req, res) =>
    sendSuccess(res, await center.triage(req.valid.params.id, req.auth, req.valid.body, requestContext(req)), {
      message: 'Saved.',
    }),
);

router.get('/ip-rules', can('security.view'), validate({ query: v.rules }), async (req, res) => {
  const { items, meta } = await ipRules.list(req.valid.query);
  return sendSuccess(res, items, { meta });
});
router.post('/ip-rules', can('security.block_ip'), validate({ body: v.addRule }), async (req, res) => {
  const b = req.valid.body;
  if (
    b.list === 'BLOCK' &&
    b.hours === null &&
    !(await users.hasPermissions(db, req.auth.userId, ['security.block_ip_permanent']))
  ) {
    throw new AppError(
      'FORBIDDEN',
      'Permanent blocks need the security.block_ip_permanent permission. Use a temporary block.',
    );
  }
  const rule = await ipRules.addRule(req.auth, b, requestContext(req));
  return sendSuccess(res, rule, {
    statusCode: 201,
    message: b.list === 'BLOCK' ? 'Address blocked.' : 'Address allow-listed.',
  });
});
router.delete(
  '/ip-rules/:id',
  can('security.block_ip'),
  validate({ params: v.ruleParams, body: v.withReason }),
  async (req, res) => {
    await ipRules.removeRule(req.valid.params.id, req.auth, req.valid.body, requestContext(req));
    return sendSuccess(res, null, { message: 'Rule removed.' });
  },
);
router.get('/ips/:ip', can('security.view'), validate({ params: v.ipParams }), async (req, res) =>
  sendSuccess(res, await ipRules.lookup(req.valid.params.ip)),
);

module.exports = router;
