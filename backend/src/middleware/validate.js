'use strict';

/**
 * Validates request parts with Zod schemas and exposes the parsed (trimmed,
 * normalised, type-converted) values as req.valid.{body,query,params}.
 * Controllers read ONLY req.valid, never raw req.body, so unexpected fields
 * can never reach the database (mass-assignment protection).
 */
const { annotate } = require('../docs/annotate');

function validate(schemas) {
  const mw = (req, res, next) => {
    req.valid = req.valid || {};
    for (const part of ['params', 'query', 'body']) {
      if (!schemas[part]) continue;
      const result = schemas[part].safeParse(req[part] ?? {});
      if (!result.success) return next(result.error);
      req.valid[part] = result.data;
    }
    return next();
  };
  return annotate(mw, { schemas, errors: ['VALIDATION_ERROR'] });
}

module.exports = { validate };
