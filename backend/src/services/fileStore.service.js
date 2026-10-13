'use strict';

/**
 * Stores prepared uploads, and removes them again if the database change they
 * belong to fails - so a failed registration never leaves orphaned ID scans.
 *
 *   const stored = await storeFiles([{ visibility, folder, file, ...extra }]);
 *   try { ...transaction... } catch (err) { await discardFiles(stored); throw err; }
 */

const storage = require('../providers/storage');
const logger = require('../utils/logger');

async function discardFiles(stored) {
  for (const s of stored) {
    await storage
      .remove(s.visibility, s.key)
      .catch((err) => logger.error({ err, key: s.key }, 'Could not remove stored file'));
  }
}

async function storeFiles(prepared) {
  const stored = [];
  try {
    for (const p of prepared) {
      const key = await storage.put({
        visibility: p.visibility,
        folder: p.folder,
        ext: p.file.ext,
        body: p.file.buffer,
      });
      stored.push({ ...p, key });
    }
    return stored;
  } catch (err) {
    await discardFiles(stored);
    throw err;
  }
}

module.exports = { storeFiles, discardFiles };
