'use strict';

/**
 * Kenyan mobile numbers. Accepts the ways people actually type them
 * ("0712 345 678", "712345678", "254712345678", "+254 712-345-678") and returns
 * the E.164 form "+254712345678", or null if it is not a Kenyan mobile number.
 * Safaricom, Airtel and Telkom numbers start with 7 or 1 after the country code.
 */
function normalizeKenyanPhone(input) {
  if (typeof input !== 'string') return null;
  let digits = input.replace(/[\s\-().]/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  if (!/^\d+$/.test(digits)) return null;

  if (/^0[17]\d{8}$/.test(digits)) digits = `254${digits.slice(1)}`;
  else if (/^[17]\d{8}$/.test(digits)) digits = `254${digits}`;

  return /^254[17]\d{8}$/.test(digits) ? `+${digits}` : null;
}

/** "+254712345678" -> "+254 7•• ••• 678" for display in messages and logs. */
function maskPhone(e164) {
  if (typeof e164 !== 'string' || e164.length < 13) return '•••';
  return `${e164.slice(0, 4)} ${e164[4]}•• ••• ${e164.slice(-3)}`;
}

module.exports = { normalizeKenyanPhone, maskPhone };
