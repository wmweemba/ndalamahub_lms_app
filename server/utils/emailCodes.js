'use strict';
// Email sign-in codes. Plan D15. Codes are stored only as an HMAC keyed from
// TWO_FACTOR_ENC_KEY and are never logged.
//
// Missing key: hashEmailCode and checkEmailCode THROW a clear error (they never
// fall back to an unkeyed hash). Callers must check twoFactorCrypto.isConfigured() first.
const crypto = require('crypto');

function deriveKey() {
  const raw = process.env.TWO_FACTOR_ENC_KEY;
  const master = raw ? Buffer.from(raw, 'base64') : Buffer.alloc(0);
  if (master.length !== 32) {
    throw new Error('TWO_FACTOR_ENC_KEY is missing or is not 32 bytes of base64');
  }
  return Buffer.from(crypto.hkdfSync('sha256', master, Buffer.alloc(0), 'email-code', 32));
}

/** 6 random digits, zero padded. */
function generateEmailCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

/** Hex HMAC-SHA256 over `userId:code`. */
function hashEmailCode(code, userId) {
  return crypto.createHmac('sha256', deriveKey()).update(`${userId}:${code}`).digest('hex');
}

function checkEmailCode(stored, code, userId) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return false;
  if (typeof stored !== 'string' || !stored) return false;
  const expected = Buffer.from(hashEmailCode(code, userId));
  const actual = Buffer.from(stored);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

/** mary.banda@gmail.com -> m***a@gmail.com */
function maskEmail(email) {
  const s = String(email || '');
  const at = s.lastIndexOf('@');
  if (at < 1) return '***';
  const local = s.slice(0, at);
  const domain = s.slice(at);
  if (local.length === 1) return `*${domain}`;
  return `${local[0]}***${local[local.length - 1]}${domain}`;
}

module.exports = { generateEmailCode, hashEmailCode, checkEmailCode, maskEmail };
