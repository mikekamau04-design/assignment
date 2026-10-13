'use strict';

/**
 * Browser sessions for the admin dashboard.
 *
 * Mobile apps keep their refresh token in secure device storage. A web page
 * cannot do that safely: anything JavaScript can read, an injected script can
 * steal. So for the dashboard the refresh token lives ONLY in an httpOnly
 * cookie the page cannot read, and the short-lived access token lives only in
 * memory.
 *
 *   - The dashboard identifies itself with the header  X-AfriCart-Client: admin-web
 *   - The cookie is SameSite=Strict, Secure in production, and scoped to /api/v1/auth.
 *   - A cookie is only ever accepted together with that header. A cross-site page
 *     cannot add a custom header without passing CORS (which only allows the
 *     dashboard's own origins), so the cookie cannot be used for CSRF.
 */

const config = require('../config');

const COOKIE = 'africart_admin_rt';
const COOKIE_PATH = '/api/v1/auth';
const CLIENT_HEADER = 'x-africart-client';
const WEB_CLIENT = 'admin-web';

const isWebClient = (req) => req.get(CLIENT_HEADER) === WEB_CLIENT;

function readCookie(req, name = COOKIE) {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function cookieOptions(expiresAt) {
  return {
    httpOnly: true,
    secure: config.isProduction,
    sameSite: 'strict',
    path: COOKIE_PATH,
    ...(expiresAt ? { expires: new Date(expiresAt) } : {}),
  };
}

/** Moves the refresh token from the response body into the cookie. */
function keepRefreshTokenInCookie(res, tokens) {
  res.cookie(COOKIE, tokens.refreshToken, cookieOptions(tokens.refreshTokenExpiresAt));
  const { refreshToken, ...rest } = tokens; // eslint-disable-line no-unused-vars
  return rest;
}

function clearRefreshCookie(res) {
  res.clearCookie(COOKIE, cookieOptions());
}

module.exports = { COOKIE, isWebClient, readCookie, keepRefreshTokenInCookie, clearRefreshCookie };
