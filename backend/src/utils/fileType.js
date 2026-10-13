'use strict';

/**
 * Identifies a file from its first bytes ("magic numbers"). The file name and the
 * Content-Type sent by the client are never trusted: renaming evil.exe to
 * photo.jpg does not make it a JPEG.
 */

function startsWith(buf, bytes, offset = 0) {
  if (buf.length < offset + bytes.length) return false;
  return bytes.every((b, i) => buf[offset + i] === b);
}

const ascii = (s) => [...s].map((c) => c.charCodeAt(0));

function detectFileType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return { mime: 'image/jpeg', ext: 'jpg' };
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { mime: 'image/png', ext: 'png' };
  if (startsWith(buf, ascii('RIFF')) && startsWith(buf, ascii('WEBP'), 8)) return { mime: 'image/webp', ext: 'webp' };
  if (startsWith(buf, ascii('%PDF-'))) return { mime: 'application/pdf', ext: 'pdf' };
  return null;
}

/**
 * PDFs can carry scripts, auto-actions and embedded files. Legitimate ID scans and
 * business permits never need them, so any of these markers rejects the file.
 */
const RISKY_PDF_MARKERS = [
  '/JavaScript',
  '/JS',
  '/Launch',
  '/EmbeddedFile',
  '/OpenAction',
  '/AA',
  '/RichMedia',
  '/XFA',
];

function riskyPdfMarkers(buf) {
  const text = buf.toString('latin1');
  return RISKY_PDF_MARKERS.filter((m) => new RegExp(`${m.replace('/', '\\/')}(?![A-Za-z])`).test(text));
}

module.exports = { detectFileType, riskyPdfMarkers };
