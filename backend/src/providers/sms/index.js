'use strict';

/**
 * SMS provider.
 *   log            - development: the message is printed in the API log
 *   memory         - automated tests: messages are kept in `outbox`
 *   africastalking - real SMS to all Kenyan networks (production). Username
 *                    "sandbox" uses Africa's Talking's free test environment.
 */

const config = require('../../config');
const logger = require('../../utils/logger');
const { maskPhone } = require('../../utils/phone');

const outbox = [];
// Africa's Talking per-recipient success codes: 100 Processed, 101 Sent, 102 Queued.
const AT_SUCCESS_CODES = new Set([100, 101, 102]);

async function sendAfricasTalking(to, message) {
  const base =
    config.sms.username === 'sandbox' ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com';
  const body = new URLSearchParams({ username: config.sms.username, to, message });
  if (config.sms.senderId) body.set('from', config.sms.senderId);

  const res = await fetch(`${base}/version1/messaging`, {
    method: 'POST',
    headers: {
      apiKey: config.sms.apiKey,
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Africa's Talking responded with HTTP ${res.status}`);

  const data = await res.json();
  const recipient = data?.SMSMessageData?.Recipients?.[0];
  if (!recipient || !AT_SUCCESS_CODES.has(recipient.statusCode)) {
    throw new Error(`SMS to ${maskPhone(to)} was not accepted: ${recipient ? recipient.status : 'no recipient'}`);
  }
}

async function send({ to, message }) {
  switch (config.sms.provider) {
    case 'memory':
      outbox.push({ to, message, sentAt: new Date() });
      return;
    case 'log':
      logger.info({ to: maskPhone(to) }, `SMS (not sent: SMS_PROVIDER=log): ${message}`);
      return;
    case 'africastalking':
      await sendAfricasTalking(to, message);
      return;
    default:
      throw new Error(`Unknown SMS_PROVIDER "${config.sms.provider}"`);
  }
}

module.exports = { send, outbox };
