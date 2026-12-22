const crypto = require('crypto');
const tf = require('../twoFactorCrypto');

const KEY_A = crypto.randomBytes(32).toString('base64');
const KEY_B = crypto.randomBytes(32).toString('base64');

describe('twoFactorCrypto', () => {
  const saved = process.env.TWO_FACTOR_ENC_KEY;
  beforeEach(() => { process.env.TWO_FACTOR_ENC_KEY = KEY_A; });
  afterAll(() => {
    if (saved === undefined) delete process.env.TWO_FACTOR_ENC_KEY;
    else process.env.TWO_FACTOR_ENC_KEY = saved;
  });

  test('isConfigured needs exactly 32 bytes, read at call time', () => {
    expect(tf.isConfigured()).toBe(true);
    process.env.TWO_FACTOR_ENC_KEY = crypto.randomBytes(16).toString('base64');
    expect(tf.isConfigured()).toBe(false);
    process.env.TWO_FACTOR_ENC_KEY = crypto.randomBytes(33).toString('base64');
    expect(tf.isConfigured()).toBe(false);
    delete process.env.TWO_FACTOR_ENC_KEY;
    expect(tf.isConfigured()).toBe(false);
    process.env.TWO_FACTOR_ENC_KEY = KEY_A;
    expect(tf.isConfigured()).toBe(true);
  });

  test('round trip with v1 prefix and random IV', () => {
    const a = tf.encryptSecret('SECRET', 'u1');
    const b = tf.encryptSecret('SECRET', 'u1');
    expect(a.startsWith('v1:')).toBe(true);
    expect(a).not.toBe(b);
    expect(a).not.toContain('SECRET');
    expect(tf.decryptSecret(a, 'u1')).toBe('SECRET');
  });

  test('tampered text fails', () => {
    const enc = tf.encryptSecret('SECRET', 'u1');
    const parts = enc.split(':');
    const ct = Buffer.from(parts[3], 'base64');
    ct[0] ^= 1;
    parts[3] = ct.toString('base64');
    expect(() => tf.decryptSecret(parts.join(':'), 'u1')).toThrow();
    expect(() => tf.decryptSecret('garbage', 'u1')).toThrow();
  });

  test('a truncated auth tag is refused', () => {
    const parts = tf.encryptSecret('SECRET', 'u1').split(':');
    parts[2] = Buffer.from(parts[2], 'base64').subarray(0, 4).toString('base64');
    expect(() => tf.decryptSecret(parts.join(':'), 'u1')).toThrow();
  });

  test('wrong user fails', () => {
    expect(() => tf.decryptSecret(tf.encryptSecret('SECRET', 'u1'), 'u2')).toThrow();
  });

  test('wrong key fails; missing key throws on encrypt', () => {
    const enc = tf.encryptSecret('SECRET', 'u1');
    process.env.TWO_FACTOR_ENC_KEY = KEY_B;
    expect(() => tf.decryptSecret(enc, 'u1')).toThrow();
    delete process.env.TWO_FACTOR_ENC_KEY;
    expect(() => tf.encryptSecret('x', 'u1')).toThrow(/TWO_FACTOR_ENC_KEY/);
  });

  test('recovery codes: 10 unique, formatted, hash normalises', () => {
    const codes = tf.generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/);
    const h = tf.hashRecoveryCode(codes[0]);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(tf.hashRecoveryCode(codes[0].toLowerCase().replace(/-/g, ' '.trim()))).toBe(h);
    expect(tf.hashRecoveryCode(codes[1])).not.toBe(h);
  });
});
