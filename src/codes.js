'use strict';
const crypto = require('crypto');

function hashGuestCode(code) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(code), salt, 64,
    { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return { algo: 'scrypt', salt: salt.toString('base64'), hash: hash.toString('base64') };
}

function verifyGuestCode(code, stored) {
  if (!stored || stored.algo !== 'scrypt' || !stored.salt || !stored.hash) return false;
  try {
    const expected = Buffer.from(stored.hash, 'base64');
    const actual = crypto.scryptSync(String(code), Buffer.from(stored.salt, 'base64'),
      expected.length, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch { return false; }
}

function timingSafeTextEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

module.exports = {
  hashGuestCode, verifyGuestCode, timingSafeTextEqual,
};
