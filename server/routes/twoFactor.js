'use strict';
// Two-factor enrolment and the shared second-step checks used by sign-in
// (routes/auth.js). Mounted by auth.js at /api/auth/two-factor so it sits under
// the /api/auth rate limit.
//
// Rules this file keeps:
// - No secret, hash or email code is ever put in a response, log line, audit row or error message.
// - Every one-time credential (TOTP step, recovery code, email code) is consumed with a
//   conditional update and modifiedCount === 1, so two parallel uses can't both pass.
// - Attempt limits are keyed on user id, never on IP.
const express = require('express');
const router = express.Router();
const User = require('../models/User');
const Company = require('../models/Company');
const { requireAuth, isTwoFactorRequired, countingTwoFactorMethods } = require('../middleware/auth');
const { sendEmail } = require('../utils/email');
const emailTemplates = require('../utils/emailTemplates');
const { companyLenderId } = require('../utils/tenantScope');
const totp = require('../utils/totp');
const emailCodes = require('../utils/emailCodes');
const crypto2f = require('../utils/twoFactorCrypto');

const EMAIL_CODE_TTL_MS = 10 * 60 * 1000;
const EMAIL_RESEND_MS = 60 * 1000;
const EMAIL_SENDS_PER_HOUR = 5;
const HOUR_MS = 60 * 60 * 1000;
const EMAIL_CODE_MAX_ATTEMPTS = 5;
const APP_PENDING_MS = 15 * 60 * 1000;
const RECOVERY_RE = /^[A-Z2-7]{16}$/;

// 5 checks per user per 15 minutes, shared by sign-in and enrolment (single process).
// An attempt is counted up front (so parallel guesses can't slip past) and handed back
// when the request succeeds, so signing in normally never uses up the allowance.
const ATTEMPT_MAX = 5;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const attemptLog = new Map(); // userId -> [timestamps]
function takeAttempt(userId) {
  const key = String(userId);
  const now = Date.now();
  const live = (attemptLog.get(key) || []).filter((t) => now - t < ATTEMPT_WINDOW_MS);
  if (live.length >= ATTEMPT_MAX) {
    attemptLog.set(key, live);
    return false;
  }
  live.push(now);
  attemptLog.set(key, live);
  return true;
}
function refundAttempt(userId) {
  const live = attemptLog.get(String(userId));
  if (live && live.length) live.pop();
}

// Daily cap on failed second steps: 20 per user per 24 hours (in memory, single process).
const DAILY_MAX = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
const dailyFailures = new Map(); // userId -> [timestamps]
function liveDaily(userId) {
  const key = String(userId);
  const now = Date.now();
  const live = (dailyFailures.get(key) || []).filter((t) => now - t < DAY_MS);
  if (live.length) dailyFailures.set(key, live); else dailyFailures.delete(key);
  return live;
}
const dailyLocked = (userId) => liveDaily(userId).length >= DAILY_MAX;
function recordDailyFailure(userId) {
  const live = liveDaily(userId);
  live.push(Date.now());
  dailyFailures.set(String(userId), live);
}

// auth.js owns the audit helpers; required lazily because it requires this file.
const authHelpers = () => require('./auth');
const auditSelf = (req, user, action, meta) => authHelpers().auditSelf(req, user, action, meta);

const emailAllowedFor = (user) => user.role !== 'platform_admin'; // D16
const resendConfigured = () => !!process.env.RESEND_API_KEY;

/** Methods the user has on and may use at sign-in. */
function usableMethods(user) {
  const tf = user.twoFactor || {};
  const methods = [];
  if (tf.app && tf.app.enabled) methods.push('app');
  if (tf.email && tf.email.enabled && emailAllowedFor(user)) methods.push('email');
  return methods;
}

const hasTwoFactor = (user) => {
  const tf = user.twoFactor || {};
  return !!(tf.enabled || (tf.app && tf.app.enabled) || (tf.email && tf.email.enabled));
};

async function lenderNameFor(user) {
  try {
    const lenderId = await companyLenderId(user.company);
    const company = lenderId ? await Company.findById(lenderId).select('name') : null;
    return company ? company.name : null;
  } catch (e) {
    return null;
  }
}

/** Notice emails never block the request and never carry a code. */
function notify(user, template) {
  if (!user.email) return;
  void sendEmail({ to: user.email, ...template }).catch(() => {});
}

/** Error for a stored secret the configured key cannot open. Carries no value. */
function keyUnavailable() {
  console.error('[two-factor] TWO_FACTOR_ENC_KEY cannot decrypt stored secrets. Check the key matches the one the secrets were made with.');
  const err = new Error('Two-factor secrets cannot be read');
  err.twoFactorUnavailable = true;
  return err;
}
const UNAVAILABLE_BODY = {
  code: 'TWO_FACTOR_UNAVAILABLE',
  message: 'Two-factor sign-in is not available right now. Use a recovery code or contact support.'
};

/** One notice per 15-minute window comes from the caller: it only calls this when a new audit row was written. */
function notifyFailedSecondStep(user) {
  notify(user, emailTemplates.twoFactorFailedSecondStep(user));
}

// ---------------------------------------------------------------------------
// One-time credential checks. Each returns true only when this call consumed it.
// ---------------------------------------------------------------------------

async function verifyAppCode(userId, code) {
  const user = await User.findById(userId).select('+twoFactor.app.secret +twoFactor.app.lastUsedStep');
  const app = user && user.twoFactor && user.twoFactor.app;
  if (!app || !app.enabled || !app.secret) return false;
  let secret;
  try {
    secret = crypto2f.decryptSecret(app.secret, userId);
  } catch (e) {
    throw keyUnavailable();
  }
  const last = app.lastUsedStep === undefined ? null : app.lastUsedStep;
  const step = totp.verifyCode(secret, code, { now: Date.now(), lastUsedStep: last });
  if (step === null) return false;
  const res = await User.updateOne(
    {
      _id: userId,
      $or: [{ 'twoFactor.app.lastUsedStep': { $lt: step } }, { 'twoFactor.app.lastUsedStep': null }]
    },
    { $set: { 'twoFactor.app.lastUsedStep': step } }
  );
  return res.modifiedCount === 1;
}

/** Returns the number of recovery codes left after use, or null when the code did not work. */
async function consumeRecoveryCode(userId, code) {
  if (typeof code !== 'string') return null;
  const normalised = code.toUpperCase().replace(/[\s-]/g, '');
  if (!RECOVERY_RE.test(normalised)) return null;
  const hash = crypto2f.hashRecoveryCode(code);
  const doc = await User.findOneAndUpdate(
    { _id: userId, 'twoFactor.recoveryCodes': hash },
    { $pull: { 'twoFactor.recoveryCodes': hash } },
    { returnDocument: 'after' }
  ).select('+twoFactor.recoveryCodes');
  if (!doc) return null;
  return (doc.twoFactor.recoveryCodes || []).length;
}

async function verifyEmailCode(userId, code, purpose) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return false;
  // Reserve an attempt first so parallel guesses can't exceed the cap
  const doc = await User.findOneAndUpdate(
    {
      _id: userId,
      'twoFactor.email.codeHash': { $exists: true, $ne: null },
      'twoFactor.email.codePurpose': purpose,
      'twoFactor.email.codeExpiresAt': { $gt: new Date(Date.now()) },
      'twoFactor.email.codeAttempts': { $lt: EMAIL_CODE_MAX_ATTEMPTS }
    },
    { $inc: { 'twoFactor.email.codeAttempts': 1 } },
    { returnDocument: 'after' }
  ).select('+twoFactor.email.codeHash +twoFactor.email.codeAttempts');
  if (!doc) return false;
  const email = doc.twoFactor.email;
  const stored = email.codeHash;
  const clear = { $unset: { 'twoFactor.email.codeHash': '', 'twoFactor.email.codePurpose': '', 'twoFactor.email.codeExpiresAt': '' } };
  if (emailCodes.checkEmailCode(stored, code, userId)) {
    const res = await User.updateOne(
      { _id: userId, 'twoFactor.email.codeHash': stored },
      { ...clear, $set: { 'twoFactor.email.codeAttempts': 0 } }
    );
    return res.modifiedCount === 1;
  }
  if ((email.codeAttempts || 0) >= EMAIL_CODE_MAX_ATTEMPTS) {
    await User.updateOne({ _id: userId, 'twoFactor.email.codeHash': stored }, clear);
  }
  return false;
}

/**
 * Create and send an email code under the D15 limits.
 * Returns { ok: true, resendAfter } or { ok: false, status, body }.
 */
async function issueEmailCode(userId, purpose) {
  const user = await User.findById(userId).select('+twoFactor.email.sentAt +twoFactor.email.sendTimes');
  if (!user || !user.email) return { ok: false, status: 400, body: { message: 'No email address on this account' } };
  const e = (user.twoFactor && user.twoFactor.email) || {};
  const nowMs = Date.now();
  const prevSentAt = e.sentAt || null;

  if (prevSentAt && nowMs - prevSentAt.getTime() < EMAIL_RESEND_MS) {
    const resendAfter = Math.ceil((EMAIL_RESEND_MS - (nowMs - prevSentAt.getTime())) / 1000);
    return { ok: false, status: 429, body: { message: 'Please wait before asking for another code', resendAfter } };
  }
  const recent = (e.sendTimes || []).filter((t) => nowMs - t.getTime() < HOUR_MS).sort((a, b) => a - b);
  if (recent.length >= EMAIL_SENDS_PER_HOUR) {
    const resendAfter = Math.ceil((recent[0].getTime() + HOUR_MS - nowMs) / 1000);
    return { ok: false, status: 429, body: { message: 'Too many codes requested. Try again later', resendAfter } };
  }

  const code = emailCodes.generateEmailCode();
  const codeHash = emailCodes.hashEmailCode(code, userId);
  const reserved = await User.updateOne(
    { _id: userId, 'twoFactor.email.sentAt': prevSentAt },
    {
      $set: {
        'twoFactor.email.codeHash': codeHash,
        'twoFactor.email.codePurpose': purpose,
        'twoFactor.email.codeExpiresAt': new Date(nowMs + EMAIL_CODE_TTL_MS),
        'twoFactor.email.codeAttempts': 0,
        'twoFactor.email.sentAt': new Date(nowMs),
        'twoFactor.email.sendTimes': [...recent, new Date(nowMs)]
      }
    }
  );
  if (reserved.modifiedCount !== 1) {
    return { ok: false, status: 429, body: { message: 'Please wait before asking for another code', resendAfter: 60 } };
  }

  const lenderName = await lenderNameFor(user);
  const result = await sendEmail({ to: user.email, ...emailTemplates.twoFactorCode(user, code, lenderName, purpose) });
  if (!result || !result.sent) {
    // Nobody received it: drop the code and don't make them wait out the cooldown
    await User.updateOne(
      { _id: userId, 'twoFactor.email.codeHash': codeHash },
      {
        $unset: { 'twoFactor.email.codeHash': '', 'twoFactor.email.codePurpose': '', 'twoFactor.email.codeExpiresAt': '' },
        $set: { 'twoFactor.email.sentAt': prevSentAt }
      }
    );
    return {
      ok: false,
      status: 503,
      body: {
        code: 'TWO_FACTOR_EMAIL_UNAVAILABLE',
        message: 'The email could not be sent. Use your authenticator app or a recovery code instead.'
      }
    };
  }
  return { ok: true, resendAfter: EMAIL_RESEND_MS / 1000 };
}

/**
 * Sign-in second step. `input` is { method, code } or { recoveryCode }.
 * Returns { ok: true, used, codesLeft? } or { ok: false, status, body }.
 */
async function checkSecondStep(user, input) {
  const id = user._id;
  if (input.recoveryCode !== undefined) {
    const left = await consumeRecoveryCode(id, input.recoveryCode);
    return left === null ? invalid() : { ok: true, used: 'recovery', codesLeft: left };
  }
  const methods = usableMethods(user);
  if (!['app', 'email'].includes(input.method) || !methods.includes(input.method)) {
    return { ok: false, status: 400, body: { message: 'That sign-in method is not available' } };
  }
  let ok;
  try {
    ok = input.method === 'app'
      ? await verifyAppCode(id, input.code)
      : await verifyEmailCode(id, input.code, 'sign_in');
  } catch (e) {
    if (e.twoFactorUnavailable) return { ok: false, status: 503, body: UNAVAILABLE_BODY };
    throw e;
  }
  return ok ? { ok: true, used: input.method } : invalid();
}

function invalid() {
  return { ok: false, status: 401, body: { code: 'TWO_FACTOR_INVALID', message: 'That code is not correct' } };
}

/** Re-check a code for a signed-in user (disable, new recovery codes). Any method still on, or a recovery code. */
async function checkAnyCode(user, code) {
  const id = user._id;
  if (typeof code !== 'string' || !code) return null;
  if (!/^\d{6}$/.test(code)) {
    const left = await consumeRecoveryCode(id, code);
    return left === null ? null : { used: 'recovery', codesLeft: left };
  }
  const tf = user.twoFactor || {};
  if (tf.app && tf.app.enabled && (await verifyAppCode(id, code))) return { used: 'app' };
  if (tf.email && tf.email.enabled && emailAllowedFor(user) && (await verifyEmailCode(id, code, 'manage'))) {
    return { used: 'email' };
  }
  return null;
}

async function afterRecoveryUse(req, user, codesLeft) {
  await auditSelf(req, user, 'user.recovery_code_used', { method: 'recovery' });
  notify(user, emailTemplates.twoFactorRecoveryCodeUsed(user, codesLeft));
}

// ---------------------------------------------------------------------------
// Enrolment routes
// ---------------------------------------------------------------------------

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

const staffOnly = (req, res, next) => {
  if (req.user.role === 'borrower') {
    return res.status(403).json({ message: 'Two-factor sign-in is not available for this account' });
  }
  next();
};

const needsKey = (req, res, next) => {
  if (!crypto2f.isConfigured()) {
    return res.status(503).json({ message: 'Two-factor sign-in is not available right now' });
  }
  next();
};

const limited = (req, res, next) => {
  if (!takeAttempt(req.user.id)) {
    return res.status(429).json({ code: 'TWO_FACTOR_LOCKED', message: 'Too many attempts. Try again in 15 minutes.' });
  }
  const userId = req.user.id;
  res.on('finish', () => { if (res.statusCode < 400 || res.statusCode === 503) refundAttempt(userId); });
  next();
};

const wrongPassword = (res) =>
  res.status(400).json({ code: 'PASSWORD_INCORRECT', message: 'Password is incorrect' });
const wrongCode = (res) =>
  res.status(400).json({ code: 'TWO_FACTOR_INVALID', message: 'That code is not correct' });

async function passwordOk(user, password) {
  return typeof password === 'string' && password.length > 0 && (await user.comparePassword(password));
}

function serverError(res, label, error) {
  // error.message only: never the request body
  if (error && error.twoFactorUnavailable) return res.status(503).json(UNAVAILABLE_BODY);
  console.error(`[two-factor] ${label}:`, error.message);
  return res.status(500).json({ message: 'Two-factor request failed' });
}

/** Recovery codes to hand out once, if the user has none yet. */
async function newCodesIfNone(userId) {
  const u = await User.findById(userId).select('+twoFactor.recoveryCodes');
  if (u && (u.twoFactor.recoveryCodes || []).length > 0) return null;
  const plain = crypto2f.generateRecoveryCodes();
  return { plain, hashed: plain.map(crypto2f.hashRecoveryCode) };
}


/**
 * Clear every two-factor method, recovery code and pending state for a user and end all their
 * sessions. Used by the admin reset. Returns true when a user was updated. Touches no password.
 */
async function resetAllTwoFactor(userId) {
  const res = await User.updateOne(
    { _id: userId },
    {
      $set: {
        'twoFactor.enabled': false,
        'twoFactor.app.enabled': false,
        'twoFactor.email.enabled': false,
        'twoFactor.recoveryCodes': []
      },
      $unset: {
        'twoFactor.preferredMethod': '',
        'twoFactor.app.secret': '', 'twoFactor.app.pendingSecret': '', 'twoFactor.app.pendingAt': '',
        'twoFactor.app.lastUsedStep': '', 'twoFactor.app.enabledAt': '',
        'twoFactor.email.codeHash': '', 'twoFactor.email.codePurpose': '', 'twoFactor.email.codeExpiresAt': '',
        'twoFactor.email.codeAttempts': '', 'twoFactor.email.enabledAt': ''
      },
      $inc: { sessionVersion: 1 }
    }
  );
  return res.matchedCount === 1;
}

/**
 * Turn the email method off because the address or role changed (D18). `user` is a loaded User
 * (flags only). Clears any pending email code whether or not the method was on. Returns true when
 * the method had been on. Leaves the app method and, if one remains, the recovery codes alone.
 */
async function turnOffEmailMethod(user) {
  const tf = user.twoFactor || {};
  const wasOn = !!(tf.email && tf.email.enabled);
  const unset = {
    'twoFactor.email.codeHash': '', 'twoFactor.email.codePurpose': '',
    'twoFactor.email.codeExpiresAt': '', 'twoFactor.email.codeAttempts': ''
  };
  const set = {};
  if (wasOn) {
    set['twoFactor.email.enabled'] = false;
    unset['twoFactor.email.enabledAt'] = '';
    if (tf.app && tf.app.enabled) {
      set['twoFactor.enabled'] = true;
      set['twoFactor.preferredMethod'] = 'app';
    } else {
      set['twoFactor.enabled'] = false;
      set['twoFactor.recoveryCodes'] = [];
      unset['twoFactor.preferredMethod'] = '';
    }
  }
  await User.updateOne({ _id: user._id }, { ...(wasOn ? { $set: set } : {}), $unset: unset });
  return wasOn;
}

/**
 * Same changes as turnOffEmailMethod, applied to a loaded User document instead of written at once,
 * so the caller's own save() makes them in the same write as its other changes (D18: one write).
 * Also clears any pending email code. Returns true when the method had been on.
 */
function applyEmailOff(user) {
  const tf = user.twoFactor || {};
  const wasOn = !!(tf.email && tf.email.enabled);
  ['codeHash', 'codePurpose', 'codeExpiresAt', 'codeAttempts'].forEach((k) => user.set(`twoFactor.email.${k}`, undefined));
  if (wasOn) {
    user.set('twoFactor.email.enabled', false);
    user.set('twoFactor.email.enabledAt', undefined);
    if (tf.app && tf.app.enabled) {
      user.set('twoFactor.enabled', true);
      user.set('twoFactor.preferredMethod', 'app');
    } else {
      user.set('twoFactor.enabled', false);
      user.set('twoFactor.recoveryCodes', []);
      user.set('twoFactor.preferredMethod', undefined);
    }
  }
  return wasOn;
}

/** Clear every two-factor method on a loaded User document (saved by the caller). Returns true if anything was on. */
function applyResetAll(user) {
  const tf = user.twoFactor || {};
  const wasOn = !!(tf.enabled || (tf.app && tf.app.enabled) || (tf.email && tf.email.enabled));
  user.set('twoFactor.enabled', false);
  user.set('twoFactor.app.enabled', false);
  user.set('twoFactor.email.enabled', false);
  user.set('twoFactor.recoveryCodes', []);
  ['preferredMethod', 'app.secret', 'app.pendingSecret', 'app.pendingAt', 'app.lastUsedStep', 'app.enabledAt',
    'email.codeHash', 'email.codePurpose', 'email.codeExpiresAt', 'email.codeAttempts', 'email.enabledAt']
    .forEach((k) => user.set(`twoFactor.${k}`, undefined));
  return wasOn;
}

const guard = [requireAuth, staffOnly];

// @route GET /api/auth/two-factor/status
router.get('/status', ...guard, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('+twoFactor.recoveryCodes');
    const tf = user.twoFactor || {};
    const configured = crypto2f.isConfigured();
    const emailAvailable = configured && resendConfigured() && !!user.email && emailAllowedFor(user);
    let required = true; // fails closed: if the policy can't be read, report it as required
    try { required = await isTwoFactorRequired(user); } catch (e) { console.error('[two-factor] policy lookup failed:', e.message); }
    res.json({
      enabled: hasTwoFactor(user),
      required,
      preferredMethod: tf.preferredMethod || null,
      recoveryCodesLeft: (tf.recoveryCodes || []).length,
      app: { enabled: !!(tf.app && tf.app.enabled), available: configured },
      email: {
        enabled: !!(tf.email && tf.email.enabled),
        available: emailAvailable,
        emailHint: user.email ? emailCodes.maskEmail(user.email) : null
      }
    });
  } catch (error) {
    serverError(res, 'status', error);
  }
});

// @route POST /api/auth/two-factor/app/setup
router.post('/app/setup', ...guard, needsKey, limited, async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!(await passwordOk(user, req.body.password))) return wrongPassword(res);
    if (user.twoFactor.app.enabled) return res.status(400).json({ message: 'The authenticator app is already on' });
    const secret = totp.generateSecret();
    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          'twoFactor.app.pendingSecret': crypto2f.encryptSecret(secret, user._id),
          'twoFactor.app.pendingAt': new Date(Date.now())
        }
      }
    );
    res.json({ secret, otpauthUrl: totp.otpauthUrl({ secret, username: user.username }) });
  } catch (error) {
    serverError(res, 'app setup', error);
  }
});

// Turn a method on, optionally issue first-time recovery codes, end other sessions, keep this one.
async function finishEnable(req, res, user, method, extraSet, extraFilter, extraUnset) {
  const tf = user.twoFactor;
  const otherOn = method === 'app' ? tf.email.enabled : tf.app.enabled;
  const candidate = await newCodesIfNone(user._id);
  const set = {
    [`twoFactor.${method}.enabled`]: true,
    [`twoFactor.${method}.enabledAt`]: new Date(Date.now()),
    'twoFactor.enabled': true,
    ...extraSet
  };
  if (!otherOn) set['twoFactor.preferredMethod'] = method;
  const updated = await User.findOneAndUpdate(
    { _id: user._id, [`twoFactor.${method}.enabled`]: { $ne: true }, ...extraFilter },
    { $set: set, ...(extraUnset ? { $unset: extraUnset } : {}), $inc: { sessionVersion: 1 } },
    { returnDocument: 'after' }
  );
  if (!updated) return wrongCode(res);
  // Codes are set only if none exist yet, so two parallel enables can't each hand out a different set
  let codes = null;
  if (candidate) {
    const won = await User.updateOne(
      { _id: user._id, 'twoFactor.recoveryCodes.0': { $exists: false } },
      { $set: { 'twoFactor.recoveryCodes': candidate.hashed } }
    );
    if (won.modifiedCount === 1) codes = candidate;
  }
  req.session.sessionVersion = updated.sessionVersion;
  await auditSelf(req, user, 'user.two_factor_enabled', { method });
  notify(user, emailTemplates.twoFactorMethodChanged(user, method, 'enabled'));
  res.json({ enabled: true, method, ...(codes ? { recoveryCodes: codes.plain } : {}) });
}

// @route POST /api/auth/two-factor/app/enable
router.post('/app/enable', ...guard, needsKey, limited, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('+twoFactor.app.pendingSecret +twoFactor.app.pendingAt');
    const app = user.twoFactor.app;
    if (app.enabled) return res.status(400).json({ message: 'The authenticator app is already on' });
    if (!app.pendingSecret || !app.pendingAt || Date.now() - app.pendingAt.getTime() > APP_PENDING_MS) {
      return res.status(400).json({ code: 'TWO_FACTOR_SETUP_EXPIRED', message: 'Start the setup again' });
    }
    const secret = crypto2f.decryptSecret(app.pendingSecret, user._id);
    const step = totp.verifyCode(secret, req.body.code, { now: Date.now(), lastUsedStep: null });
    if (step === null) return wrongCode(res);
    await finishEnable(
      req, res, user, 'app',
      { 'twoFactor.app.secret': app.pendingSecret, 'twoFactor.app.lastUsedStep': step },
      { 'twoFactor.app.pendingSecret': app.pendingSecret },
      { 'twoFactor.app.pendingSecret': '', 'twoFactor.app.pendingAt': '' }
    );
  } catch (error) {
    serverError(res, 'app enable', error);
  }
});

// @route POST /api/auth/two-factor/email/setup
router.post('/email/setup', ...guard, needsKey, limited, async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!(await passwordOk(user, req.body.password))) return wrongPassword(res);
    if (!emailAllowedFor(user)) {
      return res.status(403).json({ message: 'Email codes are not available for this account. Use the authenticator app.' });
    }
    if (!user.email) return res.status(400).json({ message: 'Add an email address to your account first' });
    if (user.twoFactor.email.enabled) return res.status(400).json({ message: 'Email codes are already on' });
    if (!resendConfigured()) return res.status(503).json({ code: 'TWO_FACTOR_EMAIL_UNAVAILABLE', message: 'Email codes are not available right now' });
    const issued = await issueEmailCode(user._id, 'enable');
    if (!issued.ok) return res.status(issued.status).json(issued.body);
    res.json({ sent: true, emailHint: emailCodes.maskEmail(user.email), resendAfter: issued.resendAfter });
  } catch (error) {
    serverError(res, 'email setup', error);
  }
});

// @route POST /api/auth/two-factor/email/enable
router.post('/email/enable', ...guard, needsKey, limited, async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!emailAllowedFor(user)) {
      return res.status(403).json({ message: 'Email codes are not available for this account. Use the authenticator app.' });
    }
    if (user.twoFactor.email.enabled) return res.status(400).json({ message: 'Email codes are already on' });
    if (!(await verifyEmailCode(user._id, req.body.code, 'enable'))) return wrongCode(res);
    await finishEnable(req, res, user, 'email', {}, {}, null);
  } catch (error) {
    serverError(res, 'email enable', error);
  }
});

// @route POST /api/auth/two-factor/email/send
// A signed-in user asks for a code to confirm turning a method off or making new recovery codes.
router.post('/email/send', ...guard, needsKey, async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!emailAllowedFor(user) || !user.twoFactor.email.enabled) {
      return res.status(400).json({ message: 'Email codes are not on for this account' });
    }
    if (!resendConfigured()) return res.status(503).json({ code: 'TWO_FACTOR_EMAIL_UNAVAILABLE', message: 'Email codes are not available right now' });
    const issued = await issueEmailCode(user._id, 'manage');
    if (!issued.ok) return res.status(issued.status).json(issued.body);
    res.json({ sent: true, emailHint: emailCodes.maskEmail(user.email), resendAfter: issued.resendAfter });
  } catch (error) {
    serverError(res, 'email send', error);
  }
});

// @route POST /api/auth/two-factor/disable
router.post('/disable', ...guard, needsKey, limited, async (req, res) => {
  try {
    const { password, method, code } = req.body;
    if (!['app', 'email'].includes(method)) return res.status(400).json({ message: 'Choose a method' });
    const user = await User.findById(req.user.id).select('+twoFactor.recoveryCodes');
    if (!(await passwordOk(user, password))) return wrongPassword(res);
    const tf = user.twoFactor;
    if (!tf[method].enabled) return res.status(400).json({ message: 'That method is not on' });
    // A required user can't turn off the last method that counts for them (platform_admin: the app only)
    let required;
    try { required = await isTwoFactorRequired(user); } catch (e) { required = true; } // fails closed
    if (required) {
      const remaining = countingTwoFactorMethods(user).filter((m) => m !== method);
      if (remaining.length === 0) {
        return res.status(403).json({
          code: 'TWO_FACTOR_REQUIRED',
          message: 'Two-step sign-in is required for your account, so your last method cannot be turned off.'
        });
      }
    }
    const used = await checkAnyCode(user, code);
    if (!used) return wrongCode(res);

    const otherMethod = method === 'app' ? 'email' : 'app';
    const buildChange = (otherOn) => {
      const set = { [`twoFactor.${method}.enabled`]: false };
      const unset = method === 'app'
        ? {
            'twoFactor.app.secret': '', 'twoFactor.app.pendingSecret': '', 'twoFactor.app.pendingAt': '',
            'twoFactor.app.lastUsedStep': '', 'twoFactor.app.enabledAt': ''
          }
        : {
            'twoFactor.email.codeHash': '', 'twoFactor.email.codePurpose': '', 'twoFactor.email.codeExpiresAt': '',
            'twoFactor.email.codeAttempts': '', 'twoFactor.email.enabledAt': ''
          };
      if (otherOn) {
        set['twoFactor.enabled'] = true;
        set['twoFactor.preferredMethod'] = otherMethod;
      } else {
        set['twoFactor.enabled'] = false;
        set['twoFactor.recoveryCodes'] = [];
        unset['twoFactor.preferredMethod'] = '';
      }
      const filter = { _id: user._id, [`twoFactor.${method}.enabled`]: true };
      // The other method must still be on at write time, so two parallel disables can't both pass the check above
      if (otherOn) filter[`twoFactor.${otherMethod}.enabled`] = true;
      return { filter, update: { $set: set, $unset: unset } };
    };
    let otherOn = !!tf[otherMethod].enabled;
    let change = buildChange(otherOn);
    let res2 = await User.updateOne(change.filter, change.update);
    if (res2.modifiedCount !== 1) {
      const fresh = await User.findById(user._id);
      if (!fresh || !fresh.twoFactor[method].enabled) return res.status(400).json({ message: 'That method is not on' });
      let stillRequired;
      try { stillRequired = await isTwoFactorRequired(fresh); } catch (e) { stillRequired = true; } // fails closed
      if (stillRequired && countingTwoFactorMethods(fresh).filter((m) => m !== method).length === 0) {
        return res.status(403).json({
          code: 'TWO_FACTOR_REQUIRED',
          message: 'Two-step sign-in is required for your account, so your last method cannot be turned off.'
        });
      }
      // Not required: the other method went off in between, so this one is now the last. Write again on fresh state.
      otherOn = !!fresh.twoFactor[otherMethod].enabled;
      change = buildChange(otherOn);
      res2 = await User.updateOne(change.filter, change.update);
      if (res2.modifiedCount !== 1) return res.status(400).json({ message: 'Try again' });
    }
    if (used.used === 'recovery') await afterRecoveryUse(req, user, used.codesLeft);
    await auditSelf(req, user, 'user.two_factor_disabled', { method });
    notify(user, emailTemplates.twoFactorMethodChanged(user, method, 'disabled'));
    res.json({ enabled: otherOn, method, disabled: true });
  } catch (error) {
    serverError(res, 'disable', error);
  }
});

// @route PUT /api/auth/two-factor/preferred
router.put('/preferred', ...guard, async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    const { method } = req.body;
    if (!['app', 'email'].includes(method) || !usableMethods(user).includes(method)) {
      return res.status(400).json({ message: 'Choose a method that is turned on' });
    }
    await User.updateOne({ _id: user._id }, { $set: { 'twoFactor.preferredMethod': method } });
    res.json({ preferredMethod: method });
  } catch (error) {
    serverError(res, 'preferred', error);
  }
});

// @route POST /api/auth/two-factor/recovery-codes
router.post('/recovery-codes', ...guard, needsKey, limited, async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!(await passwordOk(user, req.body.password))) return wrongPassword(res);
    if (!hasTwoFactor(user)) return res.status(400).json({ message: 'Turn on two-factor sign-in first' });
    const used = await checkAnyCode(user, req.body.code);
    if (!used) return wrongCode(res);
    const plain = crypto2f.generateRecoveryCodes();
    await User.updateOne({ _id: user._id }, { $set: { 'twoFactor.recoveryCodes': plain.map(crypto2f.hashRecoveryCode) } });
    if (used.used === 'recovery') await afterRecoveryUse(req, user, used.codesLeft);
    await auditSelf(req, user, 'user.recovery_codes_regenerated', { method: used.used });
    notify(user, emailTemplates.twoFactorRecoveryCodesRegenerated(user));
    res.json({ recoveryCodes: plain });
  } catch (error) {
    serverError(res, 'recovery codes', error);
  }
});

module.exports = router;
module.exports.core = {
  takeAttempt,
  refundAttempt,
  usableMethods,
  hasTwoFactor,
  issueEmailCode,
  checkSecondStep,
  afterRecoveryUse,
  emailAllowedFor,
  dailyLocked,
  recordDailyFailure,
  notifyFailedSecondStep,
  resetAllTwoFactor,
  turnOffEmailMethod,
  applyEmailOff,
  applyResetAll,
  notify
};
