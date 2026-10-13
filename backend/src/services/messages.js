'use strict';

/**
 * Text of the emails and SMS messages the platform sends.
 *
 * Emails use one branded layout: the AfriCart logo (embedded in the email, so it
 * shows without loading remote images), the brand green and orange, and a plain
 * text version for every message. The layout is table-based with inline styles,
 * which is what email apps (Gmail, Outlook, phone mail) render reliably.
 */

const path = require('node:path');

const BRAND = {
  green: '#1B5E20',
  greenSoft: '#E8F5E9',
  orange: '#F57C00',
  ink: '#16211D',
  muted: '#5B6B65',
  line: '#E6E1D6',
  page: '#F6F3EC',
};
const LOGO_CID = 'africart-logo@africart';
const LOGO_PATH = path.resolve(__dirname, '..', '..', 'assets', 'email', 'africart-logo.png');
const SUPPORT_EMAIL = 'africartafrica@gmail.com';

/** The logo, embedded in the message (Content-ID), used by every branded email. */
const logoAttachment = () => ({
  filename: 'africart-logo.png',
  path: LOGO_PATH,
  cid: LOGO_CID,
  contentDisposition: 'inline',
});

const PURPOSE_TEXT = {
  EMAIL_VERIFY: {
    subject: 'Verify your AfriCart email',
    action: 'verify your email address',
    heading: 'Confirm your email',
    intro: 'Welcome to AfriCart! Enter this code in the app to confirm your email address.',
  },
  PHONE_VERIFY: {
    subject: 'Verify your AfriCart phone number',
    action: 'verify your phone number',
    heading: 'Confirm your phone number',
    intro: 'Enter this code in the app to confirm your phone number.',
  },
  PASSWORD_RESET: {
    subject: 'Reset your AfriCart password',
    action: 'reset your password',
    heading: 'Reset your password',
    intro: 'We received a request to reset your password. Enter this code in the app to choose a new one.',
  },
};

function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}

const firstNameOf = (fullName) =>
  String(fullName ?? '')
    .trim()
    .split(/\s+/)[0] || 'there';

/**
 * The branded email page. `body` is trusted HTML built by this file (values in
 * it are already escaped); `preheader` is the grey preview line in the inbox.
 */
function layout({ preheader, heading, body }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtml(heading)}</title>
</head>
<body style="margin:0;padding:0;background:${BRAND.page};">
<span style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(preheader)}</span>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:${BRAND.page};">
  <tr><td align="center" style="padding:24px 12px;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid ${BRAND.line};">
      <tr><td style="height:6px;line-height:6px;font-size:0;background:${BRAND.green};">&nbsp;</td></tr>
      <tr><td style="height:4px;line-height:4px;font-size:0;background:${BRAND.orange};">&nbsp;</td></tr>
      <tr><td align="center" style="padding:28px 24px 8px;">
        <img src="cid:${LOGO_CID}" width="150" height="150" alt="AfriCart" style="display:block;width:150px;height:150px;border:0;">
      </td></tr>
      <tr><td style="padding:8px 32px 0;font-family:Arial,Helvetica,sans-serif;color:${BRAND.ink};">
        <h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;color:${BRAND.green};">${escapeHtml(heading)}</h1>
        ${body}
      </td></tr>
      <tr><td style="padding:24px 32px 28px;font-family:Arial,Helvetica,sans-serif;">
        <p style="margin:0;font-size:14px;color:${BRAND.ink};">Asante,<br><strong>The AfriCart team</strong></p>
      </td></tr>
      <tr><td style="padding:18px 32px;background:${BRAND.greenSoft};font-family:Arial,Helvetica,sans-serif;text-align:center;">
        <p style="margin:0 0 6px;font-size:12px;font-weight:bold;letter-spacing:2px;color:${BRAND.green};">SHOP AFRICA, DELIVER HAPPINESS</p>
        <p style="margin:0;font-size:12px;line-height:1.5;color:${BRAND.muted};">Questions? Write to <a href="mailto:${SUPPORT_EMAIL}" style="color:${BRAND.green};">${SUPPORT_EMAIL}</a> or use Help &amp; support in the app.<br>AfriCart, Kenya</p>
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}

const para = (html) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:${BRAND.ink};">${html}</p>`;
const note = (html) => `<p style="margin:0 0 12px;font-size:13px;line-height:1.5;color:${BRAND.muted};">${html}</p>`;

function codeEmail({ fullName, code, purpose, ttlMinutes }) {
  const { subject, action, heading, intro } = PURPOSE_TEXT[purpose];
  const firstName = firstNameOf(fullName);
  const warning =
    purpose === 'PASSWORD_RESET'
      ? 'If you did not ask to reset your password, ignore this email - your password will not change.'
      : 'If you did not create an AfriCart account, you can ignore this email.';

  const text = [
    `Hello ${firstName},`,
    '',
    `Use this code to ${action}: ${code}`,
    '',
    `The code expires in ${ttlMinutes} minutes. Never share it with anyone - AfriCart staff will never ask for it.`,
    '',
    warning,
    '',
    'Asante,',
    'The AfriCart team',
    'Shop Africa, Deliver Happiness',
  ].join('\n');

  const body = [
    para(`Hello ${escapeHtml(firstName)},`),
    para(escapeHtml(intro)),
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:6px 0 18px;">
      <tr><td align="center" style="padding:18px 12px;background:${BRAND.greenSoft};border:2px dashed ${BRAND.green};border-radius:12px;">
        <div style="font-family:'Courier New',Courier,monospace;font-size:34px;font-weight:bold;letter-spacing:10px;color:${BRAND.green};">${escapeHtml(code)}</div>
        <div style="margin-top:6px;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:${BRAND.muted};">Expires in ${Number(ttlMinutes)} minutes</div>
      </td></tr>
    </table>`,
    note(
      `<strong style="color:${BRAND.orange};">Keep it secret.</strong> Never share this code with anyone &mdash; AfriCart staff will never ask for it.`,
    ),
    note(escapeHtml(warning)),
  ].join('\n');

  return {
    subject,
    text,
    html: layout({ preheader: `Your AfriCart code is ${code}. It expires in ${ttlMinutes} minutes.`, heading, body }),
    attachments: [logoAttachment()],
  };
}

function codeSms({ code, ttlMinutes }) {
  return `AfriCart code: ${code}. Valid for ${ttlMinutes} min. Do not share this code with anyone.`;
}

/** A short branded email made of plain paragraphs (escaped). */
function simpleEmail(subject, heading, paragraphs) {
  const text = [...paragraphs, 'Asante,\nThe AfriCart team'].join('\n\n');
  const html = layout({
    preheader: paragraphs[1] ?? subject,
    heading,
    body: paragraphs.map((p) => para(escapeHtml(p))).join('\n'),
  });
  return { subject, text, html, attachments: [logoAttachment()] };
}

function vendorApprovedEmail({ fullName, shopName }) {
  return simpleEmail(`${shopName} is approved on AfriCart`, 'Your shop is approved', [
    `Hello ${firstNameOf(fullName)},`,
    `Good news: ${shopName} has been approved. Open the AfriCart Seller app, add your products and switch your shop to OPEN to start receiving orders.`,
  ]);
}

function vendorRejectedEmail({ fullName, shopName, reason }) {
  return simpleEmail(`Update on your AfriCart shop application`, 'About your shop application', [
    `Hello ${firstNameOf(fullName)},`,
    `We could not approve ${shopName} yet. Reason: ${reason}`,
    'You can upload corrected documents in the AfriCart Seller app and we will review your application again.',
  ]);
}

module.exports = { codeEmail, codeSms, escapeHtml, vendorApprovedEmail, vendorRejectedEmail, LOGO_PATH };
