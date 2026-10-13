'use strict';

/**
 * Email provider.
 *   log    - development: the message (including any code) is printed in the API log
 *   memory - automated tests: messages are kept in `outbox`
 *   smtp   - real delivery through any SMTP service (required in production)
 */

const config = require('../../config');
const logger = require('../../utils/logger');

const outbox = [];
let transport;

function smtpTransport() {
  if (!transport) {
    const nodemailer = require('nodemailer');
    transport = nodemailer.createTransport({
      host: config.email.host,
      port: config.email.port,
      secure: config.email.secure,
      auth: config.email.user ? { user: config.email.user, pass: config.email.password } : undefined,
    });
  }
  return transport;
}

async function send({ to, subject, text, html, attachments = [] }) {
  switch (config.email.provider) {
    case 'memory':
      outbox.push({ to, subject, text, html, attachments, sentAt: new Date() });
      return;
    case 'log':
      logger.info({ to, subject }, `EMAIL (not sent: EMAIL_PROVIDER=log)\n----------\n${text}\n----------`);
      return;
    case 'smtp':
      // attachments: e.g. the logo embedded in the message (cid:), so it shows without remote images
      await smtpTransport().sendMail({ from: config.email.from, to, subject, text, html, attachments });
      return;
    default:
      throw new Error(`Unknown EMAIL_PROVIDER "${config.email.provider}"`);
  }
}

module.exports = { send, outbox };
