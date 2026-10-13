'use strict';

const argon2 = require('argon2');

// OWASP-recommended Argon2id parameters (19 MiB memory, 2 iterations, 1 lane):
// strong against GPU cracking while keeping sign-in fast on modest servers.
const HASH_OPTIONS = Object.freeze({ type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });

function hashPassword(password) {
  return argon2.hash(password, HASH_OPTIONS);
}

async function verifyPassword(hash, password) {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false; // malformed hash: treat as a failed check, never crash sign-in
  }
}

function needsRehash(hash) {
  try {
    return argon2.needsRehash(hash, HASH_OPTIONS);
  } catch {
    return true;
  }
}

let dummyHashPromise;
/**
 * Spend the same time as a real password check when the account does not exist,
 * so response timing does not reveal which emails/phones are registered.
 */
async function burnPasswordCheck(password) {
  dummyHashPromise ??= hashPassword('africart-timing-equaliser');
  await verifyPassword(await dummyHashPromise, password);
  return false;
}

module.exports = { hashPassword, verifyPassword, needsRehash, burnPasswordCheck };
