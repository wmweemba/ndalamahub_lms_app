import { describe, it, expect } from 'vitest';
import { RULES, passwordError } from './passwordRules';

describe('passwordError', () => {
  it('returns null for a password that meets every rule', () => {
    expect(passwordError('Abcdefghij1!')).toBeNull();
    expect(passwordError('Correct-Horse-9!')).toBeNull();
  });

  it('reports the 12-character rule first when the password is too short', () => {
    expect(passwordError('Abcdef1!')).toBe('Password must be at least 12 characters long');
    expect(passwordError('')).toBe('Password must be at least 12 characters long');
  });

  it('accepts exactly 12 characters and rejects 11', () => {
    expect(passwordError('Abcdefghi1!')).toBe('Password must be at least 12 characters long');
    expect(passwordError('Abcdefghij1!')).toBeNull();
  });

  it('reports a missing uppercase letter', () => {
    expect(passwordError('abcdefghij1!')).toBe('Password must contain at least one uppercase letter');
  });

  it('reports a missing lowercase letter', () => {
    expect(passwordError('ABCDEFGHIJ1!')).toBe('Password must contain at least one lowercase letter');
  });

  it('reports a missing number', () => {
    expect(passwordError('Abcdefghijk!')).toBe('Password must contain at least one number');
  });

  it('reports a missing special character', () => {
    expect(passwordError('Abcdefghij12')).toBe('Password must contain at least one special character');
  });

  it('rejects more than 72 bytes, counting multi-byte characters', () => {
    const long = `Aa1!${'a'.repeat(68)}`;
    expect(long.length).toBe(72);
    expect(passwordError(long)).toBeNull();
    expect(passwordError(`${long}a`)).toBe('Password must be at most 72 bytes long');
    // 35 two-byte characters = 70 bytes, plus 4 ASCII = 74 bytes
    const multi = `Aa1!${'é'.repeat(35)}`;
    expect(new TextEncoder().encode(multi).length).toBeGreaterThan(72);
    expect(passwordError(multi)).toBe('Password must be at most 72 bytes long');
  });

  it('treats non-string input as empty', () => {
    expect(passwordError(undefined)).toBe('Password must be at least 12 characters long');
    expect(passwordError(null)).toBe('Password must be at least 12 characters long');
  });

  it('exposes one rule per check, in server order', () => {
    expect(RULES.map((r) => r.message)).toEqual([
      'Password must be at least 12 characters long',
      'Password must be at most 72 bytes long',
      'Password must contain at least one uppercase letter',
      'Password must contain at least one lowercase letter',
      'Password must contain at least one number',
      'Password must contain at least one special character',
    ]);
  });
});
