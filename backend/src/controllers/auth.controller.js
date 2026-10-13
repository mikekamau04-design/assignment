'use strict';

const authService = require('../services/auth.service');
const { sendSuccess } = require('../utils/response');
const { requestContext } = require('../utils/requestContext');
const webSession = require('../utils/webSession');
const AppError = require('../utils/AppError');

async function registerCustomer(req, res) {
  const result = await authService.registerCustomer(req.valid.body, requestContext(req));
  return sendSuccess(res, result, {
    statusCode: 201,
    message: 'Account created. We sent a 6-digit code to your email to verify it.',
  });
}

async function google(req, res) {
  const result = await require('../services/googleAuth.service').signIn(req.valid.body, requestContext(req));
  return sendSuccess(res, result, {
    statusCode: result.created ? 201 : 200,
    message: result.created ? 'Account created with Google.' : 'Signed in.',
  });
}

async function login(req, res) {
  const result = await authService.login(req.valid.body, requestContext(req));
  // The admin dashboard (browser) never sees its refresh token: see utils/webSession.js.
  if (req.valid.body.app === 'ADMIN' && webSession.isWebClient(req)) {
    result.tokens = webSession.keepRefreshTokenInCookie(res, result.tokens);
  }
  return sendSuccess(res, result, { message: 'Signed in.' });
}

async function refresh(req, res) {
  const fromCookie = !req.valid.body.refreshToken && webSession.isWebClient(req);
  const token = req.valid.body.refreshToken ?? (fromCookie ? webSession.readCookie(req) : undefined);
  if (!token) throw new AppError('REFRESH_TOKEN_INVALID');
  let result;
  try {
    result = await authService.refresh(token, requestContext(req));
  } catch (err) {
    // Only a rejected token ends the browser session. A temporary server problem must
    // not: the same cookie works again on the next attempt.
    if (fromCookie && err instanceof AppError && err.statusCode === 401) webSession.clearRefreshCookie(res);
    throw err;
  }
  if (fromCookie) result.tokens = webSession.keepRefreshTokenInCookie(res, result.tokens);
  return sendSuccess(res, result);
}

async function logout(req, res) {
  await authService.logout(req.auth);
  if (webSession.isWebClient(req)) webSession.clearRefreshCookie(res);
  return sendSuccess(res, null, { message: 'Signed out.' });
}

async function logoutAll(req, res) {
  const result = await authService.logoutAll(req.auth);
  if (webSession.isWebClient(req)) webSession.clearRefreshCookie(res);
  return sendSuccess(res, result, { message: 'Signed out on all devices.' });
}

async function reauthenticate(req, res) {
  return sendSuccess(res, await authService.reauthenticate(req.auth, req.valid.body.password, requestContext(req)));
}

async function me(req, res) {
  return sendSuccess(res, await authService.me(req.auth));
}

async function listSessions(req, res) {
  return sendSuccess(res, await authService.listSessions(req.auth));
}

async function revokeSession(req, res) {
  await authService.revokeSession(req.auth, req.valid.params.id);
  return sendSuccess(res, null, { message: 'Session ended.' });
}

async function sendEmailCode(req, res) {
  const result = await authService.sendVerificationCode(req.auth, 'EMAIL_VERIFY');
  return sendSuccess(res, result, { message: 'A new code has been sent to your email.' });
}

async function verifyEmail(req, res) {
  await authService.confirmVerificationCode(req.auth, 'EMAIL_VERIFY', req.valid.body.code);
  return sendSuccess(res, { emailVerified: true }, { message: 'Email verified.' });
}

async function sendPhoneCode(req, res) {
  const result = await authService.sendVerificationCode(req.auth, 'PHONE_VERIFY');
  return sendSuccess(res, result, { message: 'A code has been sent to your phone by SMS.' });
}

async function verifyPhone(req, res) {
  await authService.confirmVerificationCode(req.auth, 'PHONE_VERIFY', req.valid.body.code);
  return sendSuccess(res, { phoneVerified: true }, { message: 'Phone number verified.' });
}

async function forgotPassword(req, res) {
  await authService.forgotPassword(req.valid.body.email, requestContext(req));
  return sendSuccess(res, null, {
    message: 'If an account exists for that email, we have sent a code to reset the password.',
  });
}

async function resetPassword(req, res) {
  await authService.resetPassword(req.valid.body, requestContext(req));
  return sendSuccess(res, null, { message: 'Password updated. Please sign in with your new password.' });
}

async function changePassword(req, res) {
  await authService.changePassword(req.auth, req.valid.body, requestContext(req));
  return sendSuccess(res, null, { message: 'Password changed. Your other devices have been signed out.' });
}

module.exports = {
  reauthenticate,
  google,
  registerCustomer,
  login,
  refresh,
  logout,
  logoutAll,
  me,
  listSessions,
  revokeSession,
  sendEmailCode,
  verifyEmail,
  sendPhoneCode,
  verifyPhone,
  forgotPassword,
  resetPassword,
  changePassword,
};
