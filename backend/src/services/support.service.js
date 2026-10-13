'use strict';

/**
 * Support chat: customers, sellers and riders write to AfriCart from their app;
 * admins with support.manage answer from the dashboard.
 *
 *   - A conversation belongs to one person in one app (a seller's shop questions
 *     never appear in the same person's customer app).
 *   - New messages reach open apps instantly (event support:message): the
 *     person's app room, and the admin:support room for the dashboard.
 *   - A reply from support is also a notification (inbox + push), so the person
 *     hears about it with the app closed. A new conversation, or a reply to a
 *     resolved one, notifies the support team.
 *   - Writing to a resolved conversation reopens it.
 *   - Support agents appear to the person by first name only ("Wanjiru, AfriCart
 *     support"); the person's email and phone are shown only to admins.
 */

const db = require('../config/database');
const audit = require('./audit.service');
const notifications = require('./notification.service');
const realtime = require('../realtime');
const AppError = require('../utils/AppError');

const TOPICS = ['ORDER', 'PAYMENT', 'DELIVERY', 'ACCOUNT', 'SHOP', 'OTHER'];
const MAX_OPEN = 5; // open conversations per person per app (keeps the inbox usable)
const APP_LABEL = { CUSTOMER: 'Customer', VENDOR: 'Seller', RIDER: 'Rider' };

const firstName = (full) => (full ? String(full).trim().split(/\s+/)[0] : null);

const messageView = (m) => ({
  id: m.id,
  from: m.sender, // USER | SUPPORT
  agentName: m.sender === 'SUPPORT' ? firstName(m.agent_name) : null,
  body: m.body,
  createdAt: m.created_at,
});

const conversationView = (c, { forAdmin = false } = {}) => ({
  id: c.id,
  app: c.app,
  topic: c.topic,
  subject: c.subject,
  status: c.status,
  lastMessage: c.last_body ? { from: c.last_sender, body: c.last_body.slice(0, 140) } : null,
  lastMessageAt: c.last_message_at,
  unread: Number(forAdmin ? c.admin_unread : c.user_unread) || 0,
  createdAt: c.created_at,
  resolvedAt: c.resolved_at,
  ...(forAdmin
    ? {
        user: { id: c.user_id, fullName: c.user_name, email: c.user_email, phone: c.user_phone },
        assignedTo: c.assigned_admin_id ? { id: c.assigned_admin_id, fullName: c.assigned_name } : null,
      }
    : {}),
});

// One query shape for lists and single conversations.
const SELECT = `
  SELECT c.*, u.full_name AS user_name, u.email AS user_email, u.phone_e164 AS user_phone, a.full_name AS assigned_name,
         last.body AS last_body, last.sender AS last_sender,
         (SELECT count(*) FROM support_messages m
           WHERE m.conversation_id = c.id AND m.sender = 'SUPPORT' AND m.created_at > c.user_last_read_at) AS user_unread,
         (SELECT count(*) FROM support_messages m
           WHERE m.conversation_id = c.id AND m.sender = 'USER'
             AND (c.admin_last_read_at IS NULL OR m.created_at > c.admin_last_read_at)) AS admin_unread
    FROM support_conversations c
    JOIN users u ON u.id = c.user_id
    LEFT JOIN users a ON a.id = c.assigned_admin_id
    LEFT JOIN LATERAL (
      SELECT body, sender FROM support_messages m WHERE m.conversation_id = c.id ORDER BY created_at DESC, id DESC LIMIT 1
    ) last ON true`;

async function messagesOf(q, conversationId) {
  const { rows } = await q.query(
    `SELECT m.*, u.full_name AS agent_name
       FROM support_messages m LEFT JOIN users u ON u.id = m.sender_user_id
      WHERE m.conversation_id = $1 ORDER BY m.created_at, m.id`,
    [conversationId],
  );
  return rows.map(messageView);
}

async function loadOwn(q, auth, id, { forUpdate = false } = {}) {
  const { rows } = await q.query(
    `SELECT * FROM support_conversations WHERE id = $1 AND user_id = $2 AND app = $3 ${forUpdate ? 'FOR UPDATE' : ''}`,
    [id, auth.userId, auth.app],
  );
  if (!rows.length) throw new AppError('NOT_FOUND', 'Conversation not found.');
  return rows[0];
}

async function loadAny(q, id, { forUpdate = false } = {}) {
  const { rows } = await q.query(`SELECT * FROM support_conversations WHERE id = $1 ${forUpdate ? 'FOR UPDATE' : ''}`, [
    id,
  ]);
  if (!rows.length) throw new AppError('NOT_FOUND', 'Conversation not found.');
  return rows[0];
}

async function insertMessage(q, conv, sender, auth, body) {
  const { rows } = await q.query(
    `INSERT INTO support_messages (conversation_id, sender, sender_user_id, body) VALUES ($1, $2, $3, $4)
     RETURNING *, (SELECT full_name FROM users WHERE id = $3) AS agent_name`,
    [conv.id, sender, auth.userId, body.trim()],
  );
  const message = messageView(rows[0]);
  const payload = { conversationId: conv.id, status: conv.status, message };
  realtime.emitAfterCommit(q, [`user:${conv.user_id}:${conv.app}`, 'admin:support'], 'support:message', payload);
  return message;
}

// ---- The person (customer, seller or rider app) --------------------------------------------

function requireSupportApp(auth) {
  if (!APP_LABEL[auth.app]) throw new AppError('FORBIDDEN', 'Support chat is for the customer, seller and rider apps.');
}

async function myConversations(auth) {
  requireSupportApp(auth);
  const { rows } = await db.query(
    `${SELECT} WHERE c.user_id = $1 AND c.app = $2 ORDER BY c.last_message_at DESC LIMIT 100`,
    [auth.userId, auth.app],
  );
  return rows.map((c) => conversationView(c));
}

async function start(auth, { topic, subject, message }) {
  requireSupportApp(auth);
  return db.withTransaction(async (c) => {
    // Serialise per person so two quick taps cannot get past the limit together.
    await c.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [auth.userId]);
    const open = await c.query(
      `SELECT count(*)::int AS n FROM support_conversations WHERE user_id = $1 AND app = $2 AND status = 'OPEN'`,
      [auth.userId, auth.app],
    );
    if (open.rows[0].n >= MAX_OPEN) {
      throw new AppError(
        'SUPPORT_LIMIT',
        `You already have ${MAX_OPEN} open conversations. Please continue in one of them.`,
      );
    }
    const { rows } = await c.query(
      `INSERT INTO support_conversations (user_id, app, topic, subject) VALUES ($1, $2, $3, $4) RETURNING *`,
      [auth.userId, auth.app, topic, subject.trim()],
    );
    const conv = rows[0];
    await insertMessage(c, conv, 'USER', auth, message);
    await notifications.notifyPermissionHolders(c, 'support.manage', {
      type: 'SUPPORT_NEW',
      title: `New support request (${APP_LABEL[auth.app]})`,
      body: conv.subject,
      data: { conversationId: conv.id },
    });
    return conversationOf(c, auth, conv.id);
  });
}

async function conversationOf(q, auth, id) {
  const { rows } = await q.query(`${SELECT} WHERE c.id = $1 AND c.user_id = $2 AND c.app = $3`, [
    id,
    auth.userId,
    auth.app,
  ]);
  if (!rows.length) throw new AppError('NOT_FOUND', 'Conversation not found.');
  return { ...conversationView(rows[0]), messages: await messagesOf(q, id) };
}

/** Opening a conversation marks support's replies as read. */
async function open(auth, id) {
  requireSupportApp(auth);
  await loadOwn(db, auth, id);
  await db.query('UPDATE support_conversations SET user_last_read_at = now() WHERE id = $1', [id]);
  return conversationOf(db, auth, id);
}

async function reply(auth, id, { body }) {
  requireSupportApp(auth);
  return db.withTransaction(async (c) => {
    const conv = await loadOwn(c, auth, id, { forUpdate: true });
    const reopened = conv.status === 'RESOLVED';
    const { rows } = await c.query(
      `UPDATE support_conversations
          SET status = 'OPEN', resolved_at = NULL, last_message_at = now(), user_last_read_at = now()
        WHERE id = $1 RETURNING *`,
      [id],
    );
    const message = await insertMessage(c, rows[0], 'USER', auth, body);
    if (reopened) {
      await notifications.notifyPermissionHolders(c, 'support.manage', {
        type: 'SUPPORT_REOPENED',
        title: 'Support conversation reopened',
        body: conv.subject,
        data: { conversationId: id },
      });
    }
    return message;
  });
}

// ---- Admins (dashboard Support inbox) ------------------------------------------------------

async function inbox({ status, app, mine, q: search, page, limit }, auth) {
  const where = [];
  const params = [];
  const add = (sql, value) => {
    params.push(value);
    where.push(sql.replace('?', `$${params.length}`));
  };
  if (status) add('c.status = ?', status);
  if (app) add('c.app = ?', app);
  if (mine) add('c.assigned_admin_id = ?', auth.userId);
  if (search) {
    add(
      `(c.subject ILIKE ? OR u.full_name ILIKE $${params.length + 1} OR u.email::text ILIKE $${params.length + 1})`,
      `%${search}%`,
    );
  }
  const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = await db.query(
    `SELECT count(*)::int AS n FROM support_conversations c JOIN users u ON u.id = c.user_id ${filter}`,
    params,
  );
  const { rows } = await db.query(
    `${SELECT} ${filter}
      ORDER BY (c.status = 'OPEN') DESC, c.last_message_at DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, (page - 1) * limit],
  );
  const waiting = await db.query(
    `SELECT count(*)::int AS n FROM support_conversations c
      WHERE c.status = 'OPEN' AND EXISTS (
        SELECT 1 FROM support_messages m WHERE m.conversation_id = c.id AND m.sender = 'USER'
           AND (c.admin_last_read_at IS NULL OR m.created_at > c.admin_last_read_at))`,
  );
  return {
    items: rows.map((c) => conversationView(c, { forAdmin: true })),
    waiting: waiting.rows[0].n,
    meta: { page, limit, total: total.rows[0].n },
  };
}

async function adminConversationOf(q, id) {
  const { rows } = await q.query(`${SELECT} WHERE c.id = $1`, [id]);
  if (!rows.length) throw new AppError('NOT_FOUND', 'Conversation not found.');
  return { ...conversationView(rows[0], { forAdmin: true }), messages: await messagesOf(q, id) };
}

async function adminOpen(id) {
  await loadAny(db, id);
  await db.query('UPDATE support_conversations SET admin_last_read_at = now() WHERE id = $1', [id]);
  return adminConversationOf(db, id);
}

async function adminReply(auth, id, { body }) {
  return db.withTransaction(async (c) => {
    const conv = await loadAny(c, id, { forUpdate: true });
    // Answering takes the conversation (unless a colleague already has it).
    const { rows } = await c.query(
      `UPDATE support_conversations
          SET status = 'OPEN', resolved_at = NULL, last_message_at = now(), admin_last_read_at = now(),
              assigned_admin_id = COALESCE(assigned_admin_id, $2)
        WHERE id = $1 RETURNING *`,
      [id, auth.userId],
    );
    const message = await insertMessage(c, rows[0], 'SUPPORT', auth, body);
    await notifications.notifyUser(c, conv.user_id, {
      type: 'SUPPORT_REPLY',
      title: 'AfriCart support replied',
      body: message.body.length > 120 ? `${message.body.slice(0, 117)}...` : message.body,
      data: { conversationId: id },
      app: conv.app,
    });
    return message;
  });
}

async function setStatus(auth, id, { status, assignToMe }, ctx) {
  return db.withTransaction(async (c) => {
    const conv = await loadAny(c, id, { forUpdate: true });
    const next = status ?? conv.status;
    await c.query(
      `UPDATE support_conversations
          SET status = $2,
              resolved_at = CASE WHEN $2 = 'RESOLVED' THEN COALESCE(resolved_at, now()) ELSE NULL END,
              assigned_admin_id = CASE WHEN $3 THEN $4::uuid ELSE assigned_admin_id END
        WHERE id = $1`,
      [id, next, Boolean(assignToMe), auth.userId],
    );
    if (next !== conv.status) {
      await audit.record(c, {
        actor: await audit.actorFromAuth(c, auth),
        action: next === 'RESOLVED' ? 'SUPPORT_RESOLVED' : 'SUPPORT_REOPENED',
        targetType: 'SUPPORT_CONVERSATION',
        targetId: id,
        targetLabel: conv.subject,
        previous: { status: conv.status },
        next: { status: next },
        ctx,
      });
      realtime.emitAfterCommit(c, [`user:${conv.user_id}:${conv.app}`, 'admin:support'], 'support:status', {
        conversationId: id,
        status: next,
      });
    }
    return adminConversationOf(c, id);
  });
}

module.exports = { TOPICS, MAX_OPEN, myConversations, start, open, reply, inbox, adminOpen, adminReply, setStatus };
