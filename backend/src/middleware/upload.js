'use strict';

/**
 * Multipart (file upload) parsing with strict limits. Files are held in memory
 * (never written to disk unvalidated) and then checked by upload.service.
 *
 *   router.post('/logo', uploadFields([{ name: 'logo', maxCount: 1 }]), handler)
 */

const { annotate } = require('../docs/annotate');
const multer = require('multer');
const AppError = require('../utils/AppError');

const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB per file

function uploadFields(fields, { maxFileBytes = MAX_FILE_BYTES } = {}) {
  const parser = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: maxFileBytes,
      files: fields.reduce((n, f) => n + (f.maxCount || 1), 0),
      fields: 40,
      fieldSize: 16 * 1024,
      parts: 60,
    },
  }).fields(fields);

  const mw = (req, res, next) => {
    parser(req, res, (err) => {
      if (!err) return next();
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return next(
            new AppError(
              'FILE_TOO_LARGE',
              `Each file must be ${Math.round(maxFileBytes / 1024 / 1024)} MB or smaller.`,
            ),
          );
        }
        if (err.code === 'LIMIT_UNEXPECTED_FILE') {
          return next(new AppError('VALIDATION_ERROR', `Unexpected file field "${err.field}".`));
        }
        return next(new AppError('VALIDATION_ERROR', `Upload rejected: ${err.message}.`));
      }
      return next(err);
    });
  };
  return annotate(mw, {
    multipart: fields,
    maxFileBytes,
    errors: ['FILE_TOO_LARGE', 'UNSUPPORTED_FILE_TYPE', 'FILE_REQUIRED'],
  });
}

/** The single file uploaded under `name`, or undefined. */
function fileOf(req, name) {
  return req.files && req.files[name] ? req.files[name][0] : undefined;
}

module.exports = { uploadFields, fileOf, MAX_FILE_BYTES };
