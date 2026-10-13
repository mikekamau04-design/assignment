'use strict';

const config = require('../config');

/**
 * Public URL for a stored public file (logos, banners, product images, ads).
 * Private files (ID documents) are never exposed this way; they use signed URLs.
 */
function publicUrl(key) {
  if (!key) return null;
  return `${config.mediaBaseUrl.replace(/\/$/, '')}/${key.split('/').map(encodeURIComponent).join('/')}`;
}

module.exports = { publicUrl };
