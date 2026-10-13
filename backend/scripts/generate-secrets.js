'use strict';

/**
 * npm run secrets:generate
 * Prints fresh random values for the secrets AfriCart creates itself. Paste them
 * into the hosting platform's secret store (or deploy/.env on a server), never into git.
 * Keys from outside services (M-Pesa, Africa's Talking, storage, SMTP) come from
 * those services' dashboards.
 */

const { randomBytes } = require('node:crypto');

const b64 = (n) => randomBytes(n).toString('base64url');
console.log(`# Generated ${new Date().toISOString()} - store securely, do not commit
JWT_ACCESS_SECRET=${b64(48)}
OTP_HMAC_SECRET=${b64(48)}
DATA_ENCRYPTION_KEY=${randomBytes(32).toString('hex')}
MPESA_CALLBACK_TOKEN=${b64(32)}
POSTGRES_PASSWORD=${b64(24)}
REDIS_PASSWORD=${b64(24)}`);
