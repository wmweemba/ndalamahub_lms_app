const { generateSecret, codeAt, verifyCode, otpauthUrl, base32Decode } = require('../totp');

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const VECTORS = [
  [59, '94287082'],
  [1111111109, '07081804'],
  [1111111111, '14050471'],
  [1234567890, '89005924'],
  [2000000000, '69279037'],
  [20000000000, '65353130'],
];

describe('totp', () => {
  test('secret decodes to the RFC ASCII key', () => {
    expect(base32Decode(RFC_SECRET).toString()).toBe('12345678901234567890');
  });

  test.each(VECTORS)('RFC 6238 vector at t=%i', (t, expected8) => {
    expect(codeAt(RFC_SECRET, Math.floor(t / 30))).toBe(expected8.slice(-6));
  });

  test('generateSecret is 20 bytes of base32', () => {
    const s = generateSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(s).length).toBe(20);
    expect(generateSecret()).not.toBe(s);
  });

  const now = 1234567890 * 1000;
  const step = Math.floor(1234567890 / 30);

  test('current step and one either side pass, two away fails', () => {
    expect(verifyCode(RFC_SECRET, codeAt(RFC_SECRET, step), { now })).toBe(step);
    expect(verifyCode(RFC_SECRET, codeAt(RFC_SECRET, step - 1), { now })).toBe(step - 1);
    expect(verifyCode(RFC_SECRET, codeAt(RFC_SECRET, step + 1), { now })).toBe(step + 1);
    expect(verifyCode(RFC_SECRET, codeAt(RFC_SECRET, step - 2), { now })).toBeNull();
    expect(verifyCode(RFC_SECRET, codeAt(RFC_SECRET, step + 2), { now })).toBeNull();
  });

  test('replay at or below lastUsedStep is refused', () => {
    const code = codeAt(RFC_SECRET, step);
    expect(verifyCode(RFC_SECRET, code, { now, lastUsedStep: step })).toBeNull();
    expect(verifyCode(RFC_SECRET, code, { now, lastUsedStep: step + 1 })).toBeNull();
    expect(verifyCode(RFC_SECRET, code, { now, lastUsedStep: step - 1 })).toBe(step);
  });

  test('non-numeric or wrong-length codes return null', () => {
    for (const bad of ['abcdef', '12345', '1234567', '', '12 456', null, undefined, 123456]) {
      expect(verifyCode(RFC_SECRET, bad, { now })).toBeNull();
    }
  });

  test('otpauthUrl carries issuer, secret and username', () => {
    const url = otpauthUrl({ secret: RFC_SECRET, username: 'mary@x.com' });
    expect(url.startsWith('otpauth://totp/NdalamaHub%3Amary%40x.com?')).toBe(true);
    expect(url).toContain(`secret=${RFC_SECRET}`);
    expect(url).toContain('issuer=NdalamaHub');
  });
});
