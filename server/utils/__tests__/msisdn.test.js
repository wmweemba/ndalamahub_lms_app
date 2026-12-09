const { normalizeZambianMsisdn, networkForMsisdn, maskMsisdn } = require('../msisdn');

describe('normalizeZambianMsisdn', () => {
  test.each([
    '0571234567',
    '+260571234567',
    '260 57 123 4567',
    '00260571234567',
    '571234567',
  ])('normalizes %s', (input) => {
    expect(normalizeZambianMsisdn(input)).toBe('260571234567');
  });

  test.each([
    '0951234567', '0961234567', '0971234567',
    '0751234567', '0761234567', '0771234567',
    '0551234567', '0561234567', '0981234567',
    '0911234567', '0991234567',
  ])('accepts %s', (input) => {
    expect(normalizeZambianMsisdn(input)).toBe(`260${input.slice(1)}`);
  });

  test('accepts formatting characters', () => {
    expect(normalizeZambianMsisdn('(097) 123-4567')).toBe('260971234567');
    expect(normalizeZambianMsisdn('097.123.4567')).toBe('260971234567');
  });

  test.each([
    '0901234567', '0211234567', '097123', '09712345678', 'abc', '',
    null, undefined, '2600971234567',
  ])('rejects %p', (input) => {
    expect(normalizeZambianMsisdn(input)).toBeNull();
  });
});

describe('networkForMsisdn', () => {
  test('maps known prefixes and returns null otherwise', () => {
    expect(networkForMsisdn('260571234567')).toBe('Airtel');
    expect(networkForMsisdn('260911234567')).toBeNull();
    expect(networkForMsisdn(null)).toBeNull();
  });
});

describe('maskMsisdn', () => {
  test('masks all but the last three digits', () => {
    expect(maskMsisdn('260971234567')).toBe('•••567');
    expect(maskMsisdn('')).toBe('');
    expect(maskMsisdn(null)).toBe('');
  });
});
