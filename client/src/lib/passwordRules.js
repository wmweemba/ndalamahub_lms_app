// Mirrors validatePassword() in server/utils/auth.js. Kept in sync by hand. The server
// remains the authority; this only gives the user feedback before they submit.
// Order matches the server so the first unmet rule is the one it would report first.

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_BYTES = 72;

export const RULES = [
  {
    label: `At least ${PASSWORD_MIN_LENGTH} characters`,
    message: `Password must be at least ${PASSWORD_MIN_LENGTH} characters long`,
    test: (v) => v.length >= PASSWORD_MIN_LENGTH,
  },
  {
    label: `At most ${PASSWORD_MAX_BYTES} bytes`,
    message: `Password must be at most ${PASSWORD_MAX_BYTES} bytes long`,
    test: (v) => new TextEncoder().encode(v).length <= PASSWORD_MAX_BYTES,
  },
  {
    label: 'One uppercase letter',
    message: 'Password must contain at least one uppercase letter',
    test: (v) => /[A-Z]/.test(v),
  },
  {
    label: 'One lowercase letter',
    message: 'Password must contain at least one lowercase letter',
    test: (v) => /[a-z]/.test(v),
  },
  {
    label: 'One number',
    message: 'Password must contain at least one number',
    test: (v) => /\d/.test(v),
  },
  {
    label: 'One special character',
    message: 'Password must contain at least one special character',
    test: (v) => /[!@#$%^&*(),.?":{}|<>]/.test(v),
  },
];

// Returns the message for the first unmet rule, or null when the value passes every rule.
export function passwordError(value) {
  const text = typeof value === 'string' ? value : '';
  const failed = RULES.find((rule) => !rule.test(text));
  return failed ? failed.message : null;
}
