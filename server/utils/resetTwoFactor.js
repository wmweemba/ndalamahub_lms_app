// server/utils/resetTwoFactor.js
//
// Clear two-step sign-in for a locked-out platform_admin (lost phone and recovery codes).
// Run in the server container. Dry run unless CONFIRM=yes.
//
//   RESET_USERNAME=... node utils/resetTwoFactor.js            (shows what would change)
//   RESET_USERNAME=... CONFIRM=yes node utils/resetTwoFactor.js
//   or: RESET_USERNAME=... pnpm reset:two-factor
//
// Clears both methods, the recovery codes and any pending state, raises sessionVersion (every session
// ends), and writes a `system` audit entry. The password is not touched. Prints no secret or code.
// Other roles are refused: a lender_admin or platform_admin resets them from Settings.

// Every model this touches is required here: this script does not load app.js.
const mongoose = require('mongoose');
const User = require('../models/User');
const Company = require('../models/Company'); // eslint-disable-line no-unused-vars
const AuditLog = require('../models/AuditLog'); // eslint-disable-line no-unused-vars
const { logAudit } = require('./auditLog');
const { resetAllTwoFactor } = require('../routes/twoFactor').core;

/**
 * @returns {Promise<{ ok: boolean, message: string, applied?: boolean, found?: object }>}
 */
async function resetTwoFactorForUsername(username, { confirm = false } = {}) {
  if (typeof username !== 'string' || !username.trim()) {
    return { ok: false, message: 'RESET_USERNAME is required' };
  }
  const user = await User.findOne({ username: username.trim() });
  if (!user) return { ok: false, message: 'No user with that username' };
  if (user.role !== 'platform_admin') {
    return { ok: false, message: 'This script is only for platform_admin accounts. Reset others from Settings.' };
  }
  const tf = user.twoFactor || {};
  const found = {
    app: !!(tf.app && tf.app.enabled),
    email: !!(tf.email && tf.email.enabled)
  };
  if (!confirm) {
    return { ok: true, applied: false, found, message: 'Dry run: nothing changed. Set CONFIRM=yes to reset.' };
  }
  if (!(await resetAllTwoFactor(user._id))) return { ok: false, message: 'Reset failed' };
  await logAudit({
    source: 'system',
    performedBy: null,
    performedByRole: 'system',
    lenderCompany: null,
    action: 'user.two_factor_disabled',
    entityType: 'user',
    entityId: user._id,
    changedFields: [],
    meta: { method: 'all', by: 'system' }
  });
  return { ok: true, applied: true, found, message: 'Two-step sign-in cleared and all sessions ended. Password unchanged.' };
}

async function main() {
  require('dotenv').config();
  if (!process.env.MONGODB_URI) {
    console.error('MONGODB_URI is not set');
    process.exitCode = 1;
    return;
  }
  await mongoose.connect(process.env.MONGODB_URI);
  try {
    const result = await resetTwoFactorForUsername(process.env.RESET_USERNAME, { confirm: process.env.CONFIRM === 'yes' });
    console.log(result.message);
    if (result.found) console.log(`Methods on: app=${result.found.app}, email=${result.found.email}`);
    if (!result.ok) process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('reset two-factor failed:', error.message);
    process.exit(1);
  });
}

module.exports = { resetTwoFactorForUsername };
