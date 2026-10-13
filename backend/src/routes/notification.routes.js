'use strict';

/**
 * Phase 15: the in-app notification inbox, for every app (customer, vendor,
 * rider, admin dashboard). Each app sees the person's notifications for that app
 * plus those meant for every app.
 *   GET  /notifications?unreadOnly=true&page&limit   (also returns the unread count)
 *   POST /notifications/read        { ids: [...] }
 *   POST /notifications/read-all
 * Phones register for push at POST /users/me/device-tokens (Phase 4).
 */

const { Router } = require('express');
const { z } = require('zod');
const notifications = require('../services/notification.service');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { sendSuccess } = require('../utils/response');
const f = require('../validators/common.validators');

const v = {
  list: z.object({
    unreadOnly: z.stringbool().optional(),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  }),
  read: z.strictObject({ ids: z.array(f.uuid).min(1).max(100) }),
};

const router = Router();
router.use(authenticate);
router.get('/', validate({ query: v.list }), async (req, res) => {
  const { items, unread, meta } = await notifications.inbox(req.auth, req.valid.query);
  return sendSuccess(res, { items, unread }, { meta });
});
router.post('/read', validate({ body: v.read }), async (req, res) =>
  sendSuccess(res, await notifications.markRead(req.auth, req.valid.body.ids)),
);
router.post('/read-all', async (req, res) => sendSuccess(res, await notifications.markAllRead(req.auth)));

module.exports = router;
