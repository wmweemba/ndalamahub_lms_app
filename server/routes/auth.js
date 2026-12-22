const express = require('express');
const router = express.Router();
const User = require('../models/User');
const { requireAuth } = require('../middleware/auth');
const {
  validatePassword,
  generatePasswordResetToken,
  hashPasswordResetToken,
  createRateLimiter
} = require('../utils/auth');
const { sendEmail } = require('../utils/email');
const emailTemplates = require('../utils/emailTemplates');
const { companyLenderId } = require('../utils/tenantScope');
const { logAudit } = require('../utils/auditLog');
const twoFactorRouter = require('./twoFactor');
const twoFactorCrypto = require('../utils/twoFactorCrypto');
const { maskEmail } = require('../utils/emailCodes');
const { core: tf } = twoFactorRouter;

/** Audit entry for a user acting on their own account. Platform admins are
 * logged with no lender so a lender never sees platform staff activity. */
async function auditSelf(req, user, action, meta) {
  try {
    const lenderCompany = user.role === 'platform_admin' ? null : await companyLenderId(user.company);
    return await logAudit({
      req,
      source: 'user',
      performedBy: user._id,
      performedByRole: user.role,
      lenderCompany,
      action,
      entityType: 'user',
      entityId: user._id,
      changedFields: [],
      meta
    });
  } catch (error) {
    // Must never turn a successful request into a 500
    console.error(`[audit] could not prepare ${action} for ${user && user._id}:`, error.message);
    return null;
  }
}

// One failed-sign-in row per user per 15 minutes (in memory, single process).
const FAILED_AUDIT_WINDOW_MS = 15 * 60 * 1000;
const failedAuditState = new Map(); // stage:userId -> { at, suppressed }
// stage 'two_factor' (wrong second step) is throttled separately from password failures.
// Returns the audit promise when a row is written (first failure in the window), else null.
function auditFailedSignIn(req, user, stage, method) {
  const now = Date.now();
  const key = `${stage || 'password'}:${String(user._id)}`;
  // Prune other users' expired keys (this user's own is read below to carry its count)
  for (const [k, v] of failedAuditState) {
    if (k !== key && now - v.at >= FAILED_AUDIT_WINDOW_MS) failedAuditState.delete(k);
  }
  const prev = failedAuditState.get(key);
  if (prev && now - prev.at < FAILED_AUDIT_WINDOW_MS) {
    prev.suppressed += 1;
    return null;
  }
  const suppressed = prev ? prev.suppressed : 0;
  failedAuditState.set(key, { at: now, suppressed: 0 });
  const meta = {};
  if (stage) { meta.stage = stage; if (method) meta.method = method; }
  if (suppressed) meta.suppressedAttempts = suppressed;
  return auditSelf(req, user, 'auth.sign_in_failed', Object.keys(meta).length ? meta : undefined);
}

// Rate limiter for login attempts
const loginRateLimiter = createRateLimiter(5, 15 * 60 * 1000); // 5 attempts per 15 minutes

// Per-account limit on the password step: 20 failures per 15 minutes per username, whatever the IP.
// Counted on failure only and cleared on success (in memory, single process).
const ACCOUNT_FAIL_MAX = 20;
const ACCOUNT_FAIL_WINDOW_MS = 15 * 60 * 1000;
const accountFailures = new Map(); // lowercased username -> [timestamps]
function liveAccountFailures(key) {
    const now = Date.now();
    const live = (accountFailures.get(key) || []).filter((t) => now - t < ACCOUNT_FAIL_WINDOW_MS);
    if (live.length) accountFailures.set(key, live); else accountFailures.delete(key);
    return live;
}
const accountLocked = (key) => liveAccountFailures(key).length >= ACCOUNT_FAIL_MAX;
function recordAccountFailure(key) {
    const live = liveAccountFailures(key);
    live.push(Date.now());
    accountFailures.set(key, live);
}

// Regenerate the session (mitigates session fixation) and return a promise
const regenerateSession = (req) => new Promise((resolve, reject) => {
  req.session.regenerate((err) => (err ? reject(err) : resolve()));
});

const destroySession = (req) => new Promise((resolve, reject) => {
  req.session.destroy((err) => (err ? reject(err) : resolve()));
});

// @route   POST /api/auth/login
// @desc    Login user, starting a server-side session
// @access  Public
router.post('/login', async (req, res) => {
    try {
        const { username, password } = req.body;

        const rateKey = `${req.ip}:${(username || '').toLowerCase()}`;
        if (!loginRateLimiter(rateKey)) {
            return res.status(429).json({ message: 'Too many login attempts. Please try again in 15 minutes.' });
        }

        const accountKey = String(username || '').toLowerCase();
        if (accountLocked(accountKey)) {
            return res.status(429).json({ message: 'Too many login attempts. Please try again in 15 minutes.' });
        }

        // Find user by username
        const user = await User.findOne({ username });
        if (!user) {
            recordAccountFailure(accountKey);
            return res.status(401).json({ message: 'Invalid username or password' });
        }

        if (!user.isActive) {
            recordAccountFailure(accountKey);
            return res.status(401).json({ message: 'Invalid username or password' });
        }

        // Verify password
        const isValid = await user.comparePassword(password);
        if (isValid) accountFailures.delete(accountKey);
        if (!isValid) {
            recordAccountFailure(accountKey);
            // Staff accounts only; nothing typed is stored
            if (user.role !== 'borrower') void auditFailedSignIn(req, user);
            return res.status(401).json({ message: 'Invalid username or password' });
        }

        if (tf.hasTwoFactor(user)) {
            // The password alone never signs anyone in: keep only a short-lived pending entry
            if (!twoFactorCrypto.isConfigured()) {
                return res.status(503).json({ message: 'Two-factor sign-in is not available right now. Please contact support.' });
            }
            await regenerateSession(req);
            req.session.pendingTwoFactor = {
                userId: String(user._id),
                sessionVersion: user.sessionVersion ?? 0,
                at: Date.now()
            };
            const methods = tf.usableMethods(user);
            const preferred = user.twoFactor.preferredMethod;
            res.set('Cache-Control', 'no-store');
            return res.json({
                twoFactorRequired: true,
                methods,
                preferredMethod: methods.includes(preferred) ? preferred : (methods[0] || null),
                emailHint: methods.includes('email') && user.email ? maskEmail(user.email) : null
            });
        }

        await completeSignIn(req, user);
        res.json(signInBody(user));
    } catch (error) {
        console.error('Login error:', error);
        res.status(500).json({ message: 'Server error during login' });
    }
});

const signInBody = (user) => ({
    user: {
        id: user._id,
        username: user.username,
        role: user.role,
        company: user.company,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email
    }
});

// Start the real session. Callers have already passed every check.
async function completeSignIn(req, user, method) {
    await regenerateSession(req);
    req.session.userId = user._id;
    req.session.createdAt = Date.now();
    req.session.sessionVersion = user.sessionVersion ?? 0;
    await User.updateOne({ _id: user._id }, { lastLogin: new Date() });
    if (user.role !== 'borrower') await auditSelf(req, user, 'auth.signed_in', method ? { method } : undefined);
}

const PENDING_MAX_MS = 5 * 60 * 1000;
const expired = (res) => res.status(401).json({ code: 'TWO_FACTOR_EXPIRED', message: 'Your sign-in expired. Enter your password again.' });

/** Pending entry from the session, or null (and cleared) when missing or too old. */
function readPending(req) {
    const p = req.session && req.session.pendingTwoFactor;
    if (!p) return null;
    if (!p.userId || !p.at || Date.now() - p.at > PENDING_MAX_MS) {
        delete req.session.pendingTwoFactor;
        return null;
    }
    return p;
}

/** Pending entry plus its user, still active and on the same sessionVersion. */
async function loadPendingUser(req, selectExtra) {
    const p = readPending(req);
    if (!p) return null;
    let q = User.findById(p.userId);
    if (selectExtra) q = q.select(selectExtra);
    const user = await q;
    if (!user || !user.isActive || (user.sessionVersion ?? 0) !== (p.sessionVersion ?? 0)) {
        delete req.session.pendingTwoFactor;
        return null;
    }
    return user;
}

// @route   POST /api/auth/login/two-factor/email
// @desc    Send a sign-in code to the account address (second step, email method)
router.post('/login/two-factor/email', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store');
        const user = await loadPendingUser(req);
        if (!user) return expired(res);
        if (!twoFactorCrypto.isConfigured()) {
            return res.status(503).json({ message: 'Two-factor sign-in is not available right now. Please contact support.' });
        }
        if (!tf.usableMethods(user).includes('email')) {
            return res.status(400).json({ message: 'Email codes are not available for this account' });
        }
        const issued = await tf.issueEmailCode(user._id, 'sign_in');
        if (!issued.ok) return res.status(issued.status).json(issued.body);
        res.json({ sent: true, emailHint: maskEmail(user.email), resendAfter: issued.resendAfter });
    } catch (error) {
        console.error('Two-factor email error:', error.message);
        res.status(500).json({ message: 'Server error during login' });
    }
});

// @route   POST /api/auth/login/two-factor
// @desc    Second sign-in step: { method, code } or { recoveryCode }
router.post('/login/two-factor', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store');
        const user = await loadPendingUser(req);
        if (!user) return expired(res);
        if (!twoFactorCrypto.isConfigured()) {
            return res.status(503).json({ message: 'Two-factor sign-in is not available right now. Please contact support.' });
        }
        if (tf.dailyLocked(user._id) || !tf.takeAttempt(user._id)) {
            return res.status(429).json({ code: 'TWO_FACTOR_LOCKED', message: 'Too many attempts. Try again later.' });
        }
        const { method, code, recoveryCode } = req.body || {};
        const input = recoveryCode !== undefined ? { recoveryCode } : { method, code };
        const result = await tf.checkSecondStep(user, input);
        if (!result.ok) {
            if (result.status === 503) tf.refundAttempt(user._id); // our fault, not a guess
            if (result.status === 401) {
                tf.recordDailyFailure(user._id);
                if (user.role !== 'borrower') {
                    const written = auditFailedSignIn(req, user, 'two_factor', input.recoveryCode !== undefined ? 'recovery' : input.method);
                    if (written) {
                        await written;
                        tf.notifyFailedSecondStep(user);
                    }
                }
            }
            return res.status(result.status).json(result.body);
        }
        tf.refundAttempt(user._id);
        await completeSignIn(req, user, result.used);
        if (result.used === 'recovery') await tf.afterRecoveryUse(req, user, result.codesLeft);
        res.json(signInBody(user));
    } catch (error) {
        // message only: never the request body
        console.error('Two-factor login error:', error.message);
        res.status(500).json({ message: 'Server error during login' });
    }
});

// @route   POST /api/auth/forgot-password
// @desc    Request password reset
// @access  Public
router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({
        success: false,
        message: 'Email is required'
      });
    }

    const user = await User.findOne({ email: email.toLowerCase() });

    if (!user) {
      // Don't reveal if user exists or not for security
      return res.json({
        success: true,
        message: 'If an account with this email exists, a password reset link has been sent.'
      });
    }

    // Generate password reset token
    const { resetToken, hashedToken } = generatePasswordResetToken();

    // Save hashed token to user
    user.passwordResetToken = hashedToken;
    user.passwordResetExpires = Date.now() + 10 * 60 * 1000; // 10 minutes
    await user.save();

    const resetUrl = `${process.env.APP_URL}/reset-password?token=${resetToken}`;
    void sendEmail({ to: user.email, ...emailTemplates.passwordReset(user, resetUrl) });

    res.json({
      success: true,
      message: 'Password reset link sent to your email'
    });

  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({
      success: false,
      message: 'Password reset request failed'
    });
  }
});

// @route   POST /api/auth/reset-password
// @desc    Reset password with token
// @access  Public
router.post('/reset-password', async (req, res) => {
  try {
    const { token, newPassword } = req.body;

    if (!token || !newPassword) {
      return res.status(400).json({
        success: false,
        message: 'Token and new password are required'
      });
    }

    // Hash the provided token
    const hashedToken = hashPasswordResetToken(token);

    // Find user with valid reset token
    const user = await User.findOne({
      passwordResetToken: hashedToken,
      passwordResetExpires: { $gt: Date.now() }
    });

    if (!user) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired reset token'
      });
    }

    // Validate new password
    const passwordValidation = validatePassword(newPassword);
    if (!passwordValidation.isValid) {
      return res.status(400).json({
        success: false,
        message: 'Password does not meet requirements',
        errors: passwordValidation.errors
      });
    }

    // Update password and clear reset token
    user.password = newPassword;
    user.sessionVersion = (user.sessionVersion ?? 0) + 1;
    user.passwordResetToken = undefined;
    user.passwordResetExpires = undefined;
    await user.save();
    await auditSelf(req, user, 'user.password_reset');

    res.json({
      success: true,
      message: 'Password reset successfully'
    });

  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({
      success: false,
      message: 'Password reset failed'
    });
  }
});

// @route   POST /api/auth/change-password
// @desc    Self-service password change (current password required)
// @access  Private
router.post('/change-password', requireAuth, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({
        success: false,
        message: 'Current password and new password are required'
      });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    if (!tf.takeAttempt(user._id)) {
      return res.status(429).json({
        success: false,
        code: 'TWO_FACTOR_LOCKED',
        message: 'Too many attempts. Try again in 15 minutes.'
      });
    }
    const isCurrentPasswordValid = await user.comparePassword(currentPassword);
    if (!isCurrentPasswordValid) {
      return res.status(400).json({
        success: false,
        message: 'Current password is incorrect'
      });
    }
    tf.refundAttempt(user._id);

    const passwordValidation = validatePassword(newPassword);
    if (!passwordValidation.isValid) {
      return res.status(400).json({
        success: false,
        message: 'Password does not meet requirements',
        errors: passwordValidation.errors
      });
    }

    user.password = newPassword;
    user.sessionVersion = (user.sessionVersion ?? 0) + 1;
    await user.save();
    // This device stays signed in; every other session ends
    req.session.sessionVersion = user.sessionVersion;
    await auditSelf(req, user, 'user.password_changed');

    res.json({
      success: true,
      message: 'Password changed successfully'
    });
  } catch (error) {
    console.error('Change password error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to change password'
    });
  }
});

// @route   POST /api/auth/logout
// @desc    Destroy the current session
// @access  Private
router.post('/logout', requireAuth, async (req, res) => {
  try {
    await destroySession(req);
    res.clearCookie('ndalamahub.sid');
    res.json({
      success: true,
      message: 'Logged out successfully'
    });
  } catch (error) {
    console.error('Logout error:', error);
    res.status(500).json({
      success: false,
      message: 'Logout failed'
    });
  }
});

// @route   GET /api/auth/me
// @desc    Get current user profile
// @access  Private
router.get('/me', requireAuth, async (req, res) => {
  try {
    const user = await User.findById(req.user.id)
      // subscription is excluded for every role: it carries platform_admin-only
      // notes and billing config. /api/subscriptions/status is the filtered source.
      .populate({ path: 'company', select: '-subscription' })
      .select(`-password -sessionVersion ${User.TWO_FACTOR_HIDDEN_FIELDS}`);

    res.json({
      success: true,
      data: {
        user
      }
    });
  } catch (error) {
    console.error('Get profile error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get user profile'
    });
  }
});

router.use('/two-factor', twoFactorRouter);

module.exports = router;
// Used by routes/twoFactor.js (required lazily: it is loaded by this file)
module.exports.auditSelf = auditSelf;
module.exports.auditFailedSignIn = auditFailedSignIn;
