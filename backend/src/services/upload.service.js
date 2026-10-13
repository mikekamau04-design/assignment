'use strict';

/**
 * Validates and prepares uploaded files before they are stored.
 *
 *   kind 'image'    -> logos, banners, product photos, ads (public)
 *                      JPEG/PNG/WebP only; re-encoded to WebP, resized, metadata stripped
 *   kind 'document' -> ID cards, permits (private)
 *                      JPEG/PNG/WebP images (re-encoded, metadata stripped) or PDF
 *                      (rejected if it contains scripts, auto-actions or embedded files)
 *
 * Re-encoding images is a security and privacy control: it removes EXIF data
 * (phone photos often contain the GPS position where they were taken) and
 * anything hidden after the image data.
 */

const crypto = require('node:crypto');
const sharp = require('sharp');
const AppError = require('../utils/AppError');
const { detectFileType, riskyPdfMarkers } = require('../utils/fileType');
const securityEvents = require('./securityEvent.service');

const MAX_INPUT_PIXELS = 40_000_000; // refuses "decompression bomb" images
const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const PRESETS = {
  logo: { width: 512, height: 512, fit: 'inside' },
  banner: { width: 1600, height: 600, fit: 'inside' },
  product: { width: 1200, height: 1200, fit: 'inside' },
  document: { width: 2400, height: 2400, fit: 'inside' },
  // Advertisements: full-screen splash (portrait) and in-app banner.
  adSplash: { width: 1080, height: 1920, fit: 'inside' },
  adBanner: { width: 1600, height: 800, fit: 'inside' },
};

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

async function reencodeImage(buffer, preset) {
  const { width, height, fit } = PRESETS[preset];
  try {
    const { data, info } = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
      .rotate() // apply EXIF orientation before the EXIF data is dropped
      .resize({ width, height, fit, withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    return { buffer: data, mime: 'image/webp', ext: 'webp', width: info.width, height: info.height };
  } catch {
    throw new AppError(
      'UNSUPPORTED_FILE_TYPE',
      'The image could not be read. Please upload a valid JPEG, PNG or WebP.',
    );
  }
}

/**
 * @param {{buffer: Buffer, fieldname: string, originalname: string}} file  from multer
 * @param {{kind: 'image'|'document', preset?: string, ctx?: object, userId?: string}} options
 */
async function prepare(file, { kind, preset = kind === 'document' ? 'document' : 'product', ctx = {}, userId = null }) {
  const detected = detectFileType(file.buffer);
  const allowed = kind === 'image' ? IMAGE_MIMES : new Set([...IMAGE_MIMES, 'application/pdf']);

  if (!detected || !allowed.has(detected.mime)) {
    throw new AppError(
      'UNSUPPORTED_FILE_TYPE',
      kind === 'image'
        ? `"${file.fieldname}" must be a JPEG, PNG or WebP image.`
        : `"${file.fieldname}" must be a JPEG, PNG, WebP image or a PDF.`,
    );
  }

  if (detected.mime === 'application/pdf') {
    const markers = riskyPdfMarkers(file.buffer);
    if (markers.length) {
      await securityEvents.record({
        type: 'SUSPICIOUS_UPLOAD',
        severity: 'MEDIUM',
        classification: 'SUSPICIOUS',
        ctx,
        userId,
        description: 'A PDF with active content was rejected at upload.',
        metadata: { field: file.fieldname, markers, sizeBytes: file.buffer.length },
        actionTaken: 'UPLOAD_REJECTED',
      });
      throw new AppError(
        'UNSUPPORTED_FILE_TYPE',
        'This PDF contains scripts or embedded files and cannot be accepted.',
      );
    }
    return {
      buffer: file.buffer,
      mime: 'application/pdf',
      ext: 'pdf',
      size: file.buffer.length,
      sha256: sha256(file.buffer),
    };
  }

  const image = await reencodeImage(file.buffer, preset);
  return { ...image, size: image.buffer.length, sha256: sha256(image.buffer) };
}

module.exports = { prepare, PRESETS };
