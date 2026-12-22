const crypto = require('crypto');
const ec = require('../emailCodes');

const KEY_A = crypto.randomBytes(32).toString('base64');
const KEY_B = crypto.randomBytes(32).toString('base64');

describe('emailCodes', () => {
  const saved = process.env.TWO_FACTOR_ENC_KEY;
  beforeEach(() => { process.env.TWO_FACTOR_ENC_KEY = KEY_A; });
  afterAll(() => {
    if (saved === undefined) delete process.env.TWO_FACTOR_ENC_KEY;
    else process.env.TWO_FACTOR_ENC_KEY = saved;
  });

  test('generateEmailCode gives 6 digits', () => {
    for (let i = 0; i < 50; i++) expect(ec.generateEmailCode()).toMatch(/^\d{6}$/);
  });

  test('hash differs per user and per key, and is not the code', () => {
    const h1 = ec.hashEmailCode('123456', 'u1');
    expect(h1).not.toContain('123456');
    expect(ec.hashEmailCode('123456', 'u2')).not.toBe(h1);
    process.env.TWO_FACTOR_ENC_KEY = KEY_B;
    expect(ec.hashEmailCode('123456', 'u1')).not.toBe(h1);
  });

  test('checks the right code, refuses wrong or malformed', () => {
    const stored = ec.hashEmailCode('123456', 'u1');
    expect(ec.checkEmailCode(stored, '123456', 'u1')).toBe(true);
    expect(ec.checkEmailCode(stored, '654321', 'u1')).toBe(false);
    expect(ec.checkEmailCode(stored, '123456', 'u2')).toBe(false);
    for (const bad of ['12345', '1234567', 'abcdef', '', null, undefined]) {
      expect(ec.checkEmailCode(stored, bad, 'u1')).toBe(false);
    }
    expect(ec.checkEmailCode(null, '123456', 'u1')).toBe(false);
  });

  test('missing key throws a clear error', () => {
    delete process.env.TWO_FACTOR_ENC_KEY;
    expect(() => ec.hashEmailCode('123456', 'u1')).toThrow(/TWO_FACTOR_ENC_KEY/);
  });

  test('maskEmail keeps the domain and hides the rest', () => {
    expect(ec.maskEmail('mary.banda@gmail.com')).toBe('m***a@gmail.com');
    expect(ec.maskEmail('a@x.com')).toBe('*@x.com');
    expect(ec.maskEmail('nonsense')).toBe('***');
  });
});
