'use strict';

/**
 * Attaches API-documentation facts to a middleware function (what it requires,
 * which errors it can return). The OpenAPI generator (src/docs/openapi.js) reads
 * them from the real routes, so the documentation cannot drift from the code.
 * Annotations are plain data and never change how a request is handled.
 */
function annotate(fn, meta) {
  const prev = fn.openapi || {};
  fn.openapi = { ...prev, ...meta, errors: [...(prev.errors || []), ...(meta.errors || [])] };
  return fn;
}

module.exports = { annotate };
