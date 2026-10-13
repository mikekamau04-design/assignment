'use strict';

/**
 * Support chat.
 *   App side (customer, seller and rider apps), mounted at /support:
 *     GET  /support/conversations                 my conversations (this app), newest first
 *     POST /support/conversations                 start one { topic, subject, message }
 *     GET  /support/conversations/:id             messages (marks support's replies read)
 *     POST /support/conversations/:id/messages    write { body } (reopens a resolved one)
 *   Dashboard side, mounted at /admin/support (permission support.manage):
 *     GET  /admin/support/conversations?status&app&mine&q&page&limit
 *     GET  /admin/support/conversations/:id
 *     POST /admin/support/conversations/:id/messages  { body }
 *     POST /admin/support/conversations/:id/status    { status?, assignToMe? }
 */

const { Router } = require('express');
const { z } = require('zod');
const support = require('../services/support.service');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { requireApp, requirePermission } = require('../middleware/authorize');
const { limiter } = require('../middleware/rateLimiter');
const { sendSuccess } = require('../utils/response');
const { requestContext } = require('../utils/requestContext');
const f = require('../validators/common.validators');

const body = z.string().trim().min(1, 'Write a message').max(2000);
const v = {
  params: z.object({ id: f.uuid }),
  start: z.strictObject({
    topic: z.enum(support.TOPICS),
    subject: z.string().trim().min(3, 'Give it a short title').max(120),
    message: body,
  }),
  message: z.strictObject({ body }),
  inbox: z.object({
    status: z.enum(['OPEN', 'RESOLVED']).optional(),
    app: z.enum(['CUSTOMER', 'VENDOR', 'RIDER']).optional(),
    mine: z.stringbool().optional(),
    q: z.string().trim().max(100).optional(),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  }),
  status: z
    .strictObject({ status: z.enum(['OPEN', 'RESOLVED']).optional(), assignToMe: z.boolean().optional() })
    .refine((b) => b.status !== undefined || b.assignToMe, 'Nothing to change'),
};

// Generous for a conversation, tight enough to stop flooding the support team.
const writeLimiter = limiter({ name: 'support', windowMs: 60_000, limit: 20 });

const app = Router();
app.use(authenticate, requireApp('CUSTOMER', 'VENDOR', 'RIDER'));
app.get('/conversations', async (req, res) => sendSuccess(res, await support.myConversations(req.auth)));
app.post('/conversations', writeLimiter, validate({ body: v.start }), async (req, res) =>
  sendSuccess(res, await support.start(req.auth, req.valid.body), { statusCode: 201 }),
);
app.get('/conversations/:id', validate({ params: v.params }), async (req, res) =>
  sendSuccess(res, await support.open(req.auth, req.valid.params.id)),
);
app.post(
  '/conversations/:id/messages',
  writeLimiter,
  validate({ params: v.params, body: v.message }),
  async (req, res) =>
    sendSuccess(res, await support.reply(req.auth, req.valid.params.id, req.valid.body), { statusCode: 201 }),
);

// Mounted inside the admin router (already authenticated as an ADMIN app session).
const admin = Router();
admin.use(requirePermission('support.manage'));
admin.get('/conversations', validate({ query: v.inbox }), async (req, res) => {
  const { items, waiting, meta } = await support.inbox(req.valid.query, req.auth);
  return sendSuccess(res, items, { meta: { ...meta, waiting } });
});
admin.get('/conversations/:id', validate({ params: v.params }), async (req, res) =>
  sendSuccess(res, await support.adminOpen(req.valid.params.id)),
);
admin.post('/conversations/:id/messages', validate({ params: v.params, body: v.message }), async (req, res) =>
  sendSuccess(res, await support.adminReply(req.auth, req.valid.params.id, req.valid.body), { statusCode: 201 }),
);
admin.post('/conversations/:id/status', validate({ params: v.params, body: v.status }), async (req, res) =>
  sendSuccess(res, await support.setStatus(req.auth, req.valid.params.id, req.valid.body, requestContext(req))),
);

module.exports = { app, admin };
