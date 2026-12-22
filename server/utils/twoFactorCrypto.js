'use strict';
// Encryption of TOTP secrets and recovery-code helpers. Plan D10.
// TWO_FACTOR_ENC_KEY (32 bytes, base64) is read at call time, never at load.
const crypto = require('crypto');
const { base32Encode } = require('./totp');

const PREFIX = 'v1:';

function getKey() {
  const raw = process.env.TWO_FACTOR_ENC_KEY;
  if (!raw) return null;
  const key = Buffer.from(raw, 'base64');
  return key.length === 32 ? key : null;
}

function isConfigured() {
  return getKey() !== null;
}

/** Throws if TWO_FACTOR_ENC_KEY is missing or not 32 bytes. Callers check isConfigured() first. */
function requireKey() {
  const key = getKey();
  if (!key) throw new Error('TWO_FACTOR_ENC_KEY is missing or is not 32 bytes of base64');
  return key;
}

/** AES-256-GCM. Output: v1:<iv>:<tag>:<ciphertext> (base64 parts). The user id is bound as AAD. */
function encryptSecret(text, userId) {
  const key = requireKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(String(userId)));
  const ct = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

/** Throws on tampering, wrong user, wrong key or malformed input. */
function decryptSecret(value, userId) {
  const key = requireKey();
  if (typeof value !== 'string' || !value.startsWith(PREFIX)) {
    throw new Error('Unrecognised encrypted value');
  }
  const parts = value.slice(PREFIX.length).split(':');
  if (parts.length !== 3) throw new Error('Unrecognised encrypted value');
  const [iv, tag, ct] = parts.map((p) => Buffer.from(p, 'base64'));
  // GCM accepts truncated tags unless told otherwise; insist on the full 16 bytes.
  if (iv.length !== 12 || tag.length !== 16) throw new Error('Unrecognised encrypted value');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAAD(Buffer.from(String(userId)));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

/** 10 codes, 80 random bits each, as XXXX-XXXX-XXXX-XXXX in base32. */
function generateRecoveryCodes() {
  return Array.from({ length: 10 }, () => {
    const s = base32Encode(crypto.randomBytes(10));
    return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}`;
  });
}

function normaliseRecoveryCode(code) {
  return String(code).toUpperCase().replace(/[\s-]/g, '');
}

function hashRecoveryCode(code) {
  return crypto.createHash('sha256').update(normaliseRecoveryCode(code)).digest('hex');
}

module.exports = {
  isConfigured,
  encryptSecret,
  decryptSecret,
  generateRecoveryCodes,
  hashRecoveryCode,
};
