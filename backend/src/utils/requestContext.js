'use strict';

/**
 * The who/where of a request, captured for audit logs, sessions and security events.
 * `req.ip` respects TRUST_PROXY, so behind a load balancer it is the real client IP.
 */
function requestContext(req) {
  const userAgent = req.get('user-agent');
  return {
    ip: req.ip || null,
    userAgent: userAgent ? userAgent.slice(0, 300) : null,
    requestId: req.id || null,
    method: req.method,
    endpoint: (req.originalUrl || req.url || '').split('?')[0].slice(0, 200),
  };
}

module.exports = { requestContext };
