'use strict';

/**
 * Rider <-> customer chat and masked calls (UPDATE-11).
 *   Customer app (by order):     GET/POST /orders/:id/messages, POST /orders/:id/call
 *   Rider app (by delivery):     GET/POST /deliveries/:id/messages, POST /deliveries/:id/call
 *   Voice provider (public):     POST /voice/callback/:token   (secret token in the URL; answers in XML)
 */

const { Router } = require('express');
const { z } = require('zod');
const contact = require('../services/deliveryContact.service');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { requireApp } = require('../middleware/authorize');
const { sendSuccess } = require('../utils/response');
const AppError = require('../utils/AppError');
const f = require('../validators/common.validators');

const params = z.object({ id: f.uuid });
const message = z.strictObject({ body: z.string().trim().min(1, 'Write a message').max(1000) });

function sideRouter(app) {
  const r = Router();
  r.get('/:id/messages', authenticate, requireApp(app), validate({ params }), async (req, res) =>
    sendSuccess(res, await contact.conversation(req.auth, req.valid.params.id)),
  );
  r.post('/:id/messages', authenticate, requireApp(app), validate({ params, body: message }), async (req, res) =>
    sendSuccess(res, await contact.send(req.auth, req.valid.params.id, req.valid.body.body), { statusCode: 201 }),
  );
  r.post('/:id/call', authenticate, requireApp(app), validate({ params }), async (req, res) => {
    const result = await contact.call(req.auth, req.valid.params.id);
    return sendSuccess(res, result, { statusCode: 201, message: result.message });
  });
  return r;
}

const voice = Router();
voice.post('/callback/:token', validate({ params: z.object({ token: z.string().max(200) }) }), async (req, res) => {
  const xml = await contact.voiceCallback(req.valid.params.token, req.body);
  // A wrong token gets a plain 404, so the endpoint does not reveal itself.
  if (xml === null) throw new AppError('ROUTE_NOT_FOUND');
  return res.type('application/xml').send(xml);
});

module.exports = { customer: sideRouter('CUSTOMER'), rider: sideRouter('RIDER'), voice };
