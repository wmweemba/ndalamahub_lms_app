const express = require('express');
const crypto = require('crypto');
const mongoose = require('mongoose');
const router = express.Router();
const Company = require('../models/Company');
const User = require('../models/User');
const SubscriptionPayment = require('../models/SubscriptionPayment');
const LipilaCollectionAttempt = require('../models/LipilaCollectionAttempt');
const { requireAuth, authorize } = require('../middleware/auth');
const { computePeriodExtension, INTERVAL_MONTHS } = require('../utils/subscriptionBilling');
const { normalizeZambianMsisdn, maskMsisdn } = require('../utils/msisdn');
const { initiateCollection, classifyFailureReason } = require('../utils/lipilaClient');
const { reconcileAttempt } = require('../utils/subscriptionCollection');

const HOUR = 60 * 60 * 1000;
const RESUME_WINDOW_MS = 90 * 1000;
const RACE_WINDOW_MS = 5000;

// authorize() lets platform_admin through; this self-serve surface is lender_admin only.
const lenderAdminOnly = (req, res, next) => {
  if (req.user.role !== 'lender_admin' || !req.user.company) {
    return res.status(403).json({ success: false, code: 'FORBIDDEN', message: 'Access denied. Insufficient permissions.' });
  }
  next();
};
const guards = [requireAuth, authorize('lender_admin'), lenderAdminOnly];

const fail = (res, status, code, message, data) =>
  res.status(status).json({ success: false, code, message, ...(data ? { data } : {}) });
const serverError = (res, label, error) => {
  console.error(`[lipilaBilling] ${label}:`, error);
  return res.status(500).json({ success: false, code: 'SERVER_ERROR', message: 'Something went wrong. Please try again.' });
};

const isLipilaEnabled = () => process.env.LIPILA_ENABLED === 'true';

function loadConfig(company) {
  const billing = company.subscription && company.subscription.billing;
  const configured = !!(billing && billing.amount > 0 && INTERVAL_MONTHS[billing.interval]);
  const enabled = isLipilaEnabled() && configured && billing.selfServeEnabled === true;
  return { billing, configured, enabled };
}

const accessDate = (company) => {
  const s = (company && company.subscription) || {};
  return s.currentPeriodEnd || s.trialEndsAt || null;
};

// A confirmed payment is only reported as success once the extension is applied
// (appliedAt set). Before that the lender would see the old access date, and the locked
// page's Continue link would bounce back to the lock screen.
const viewStatus = (attempt) => (attempt.status === 'success' && !attempt.appliedAt ? 'pending' : attempt.status);

const attemptView = (attempt, company) => ({
  attemptId: attempt._id,
  status: viewStatus(attempt),
  paymentMethod: attempt.paymentMethod,
  amount: attempt.amount,
  currency: attempt.currency,
  maskedMsisdn: maskMsisdn(attempt.msisdn),
  ...(attempt.status === 'failed' ? { failureKind: classifyFailureReason(attempt.failureReason) } : {}),
  accessUntil: accessDate(company)
});

// req.user.company is the raw ObjectId from loadUser (not populated).
const lenderIdOf = (req) => req.user.company;

router.get('/config', guards, async (req, res) => {
  try {
    const company = await Company.findById(lenderIdOf(req)).select('subscription');
    if (!company) return fail(res, 404, 'NOT_FOUND', 'Company not found');
    const { billing, configured, enabled } = loadConfig(company);
    let nextAccessUntil = null;
    if (configured) {
      try {
        nextAccessUntil = computePeriodExtension(company.subscription, { periodMonths: INTERVAL_MONTHS[billing.interval] }).periodEnd;
      } catch (e) { nextAccessUntil = null; }
    }
    res.json({
      success: true,
      data: {
        enabled,
        amount: configured ? billing.amount : null,
        currency: configured ? (billing.currency || 'ZMW') : null,
        interval: configured ? billing.interval : null,
        periodMonths: configured ? INTERVAL_MONTHS[billing.interval] : null,
        accessUntil: accessDate(company),
        nextAccessUntil
      }
    });
  } catch (error) {
    serverError(res, 'config', error);
  }
});

router.post('/initiate', guards, async (req, res) => {
  try {
    const body = req.body || {};
    if (!isLipilaEnabled()) return fail(res, 503, 'UNAVAILABLE', 'Online payment is not available right now.');
    if (body.paymentMethod !== undefined && body.paymentMethod !== null && body.paymentMethod !== 'mobile_money') {
      return fail(res, 400, 'INVALID_METHOD', 'Only mobile money is supported.');
    }

    const lenderId = lenderIdOf(req);
    const company = await Company.findById(lenderId).select('subscription');
    if (!company) return fail(res, 404, 'NOT_FOUND', 'Company not found');
    const { billing, configured, enabled } = loadConfig(company);
    if (!configured || !enabled) return fail(res, 409, 'SELF_SERVE_DISABLED', 'Online payment is not enabled for your organisation.');
    if (company.subscription.status === 'cancelled') {
      return fail(res, 409, 'CONTACT_SUPPORT', 'Your subscription is cancelled. Please contact support.');
    }

    const msisdn = normalizeZambianMsisdn(body.msisdn);
    if (!msisdn) return fail(res, 400, 'INVALID_MSISDN', 'Enter a valid Zambian mobile money number.');

    const now = Date.now();
    const recent = await LipilaCollectionAttempt.findOne({
      lenderCompany: lenderId,
      status: 'pending',
      createdAt: { $gt: new Date(now - RESUME_WINDOW_MS) }
    }).sort({ createdAt: -1 });
    if (recent) {
      if (recent.msisdn === msisdn) {
        return res.status(200).json({
          success: true,
          data: {
            attemptId: recent._id,
            status: recent.status,
            amount: recent.amount,
            currency: recent.currency,
            maskedMsisdn: maskMsisdn(recent.msisdn),
            resumed: true
          }
        });
      }
      return fail(res, 409, 'ATTEMPT_IN_PROGRESS', 'A payment is already in progress.');
    }

    const hourAgo = new Date(now - HOUR);
    const [lenderCount, msisdnCount] = await Promise.all([
      LipilaCollectionAttempt.countDocuments({ lenderCompany: lenderId, createdAt: { $gte: hourAgo } }),
      LipilaCollectionAttempt.countDocuments({ msisdn, createdAt: { $gte: hourAgo } })
    ]);
    if (lenderCount >= 5 || msisdnCount >= 3) {
      return fail(res, 429, 'TOO_MANY_ATTEMPTS', 'Too many payment attempts. Please try again later.');
    }

    const claimed = await Company.findOneAndUpdate(
      {
        _id: lenderId,
        $or: [
          { 'subscription.lastPaymentAttemptAt': { $exists: false } },
          { 'subscription.lastPaymentAttemptAt': null },
          { 'subscription.lastPaymentAttemptAt': { $lt: new Date(now - RACE_WINDOW_MS) } }
        ]
      },
      { $set: { 'subscription.lastPaymentAttemptAt': new Date(now) } }
    );
    if (!claimed) return fail(res, 409, 'ATTEMPT_IN_PROGRESS', 'A payment is already in progress.');

    let amount = billing.amount;
    let isTestAmount = false;
    const testAmount = Number(process.env.LIPILA_TEST_AMOUNT);
    if (
      Number.isFinite(testAmount) && testAmount > 0 &&
      process.env.NODE_ENV !== 'production' &&
      String(process.env.LIPILA_BASE_URL || '').includes('lipila.dev')
    ) {
      amount = testAmount;
      isTestAmount = true;
    }

    const user = await User.findById(req.user.id).select('email');
    const payerEmail = user && user.email;
    const interval = billing.interval;
    const reference = 'ndh-' + Date.now() + '-' + crypto.randomBytes(6).toString('hex');

    const attempt = await LipilaCollectionAttempt.create({
      lenderCompany: lenderId,
      initiatedBy: req.user.id,
      payerEmail,
      paymentMethod: 'mobile_money',
      msisdn,
      amount,
      currency: 'ZMW',
      isTestAmount,
      interval,
      periodMonths: INTERVAL_MONTHS[interval],
      reference
    });

    const result = await initiateCollection({
      reference,
      amount,
      currency: 'ZMW',
      msisdn,
      narration: 'NdalamaHub subscription (' + interval + ')',
      email: payerEmail
    });

    if (result && result.raw !== undefined) {
      await LipilaCollectionAttempt.updateOne(
        { _id: attempt._id, status: 'pending' },
        { $set: { rawResponse: result.raw } }
      );
    }

    if (result && result.outcome === 'failed') {
      await LipilaCollectionAttempt.updateOne(
        { _id: attempt._id, status: 'pending' },
        { $set: { status: 'failed', failureReason: result.reason, completedAt: new Date() } }
      );
      return fail(res, 502, 'COLLECTION_REJECTED', 'The payment could not be started.', {
        attemptId: attempt._id,
        failureKind: classifyFailureReason(result.reason)
      });
    }

    // pending or ambiguous: a PIN prompt may be live; reconcile resolves it.
    res.status(201).json({
      success: true,
      data: {
        attemptId: attempt._id,
        status: 'pending',
        amount,
        currency: 'ZMW',
        maskedMsisdn: maskMsisdn(msisdn)
      }
    });
  } catch (error) {
    serverError(res, 'initiate', error);
  }
});

async function ownedAttempt(id, lenderId) {
  if (!mongoose.Types.ObjectId.isValid(id)) return null;
  return LipilaCollectionAttempt.findOne({ _id: id, lenderCompany: lenderId });
}

router.get('/attempts/:id', guards, async (req, res) => {
  try {
    const lenderId = lenderIdOf(req);
    let attempt = await ownedAttempt(req.params.id, lenderId);
    if (!attempt) return fail(res, 404, 'NOT_FOUND', 'Payment not found');

    const now = Date.now();
    const unappliedSuccess = attempt.status === 'success' && !attempt.appliedAt;
    if (unappliedSuccess || (
      attempt.status === 'pending' &&
      now - new Date(attempt.createdAt).getTime() > 20000 &&
      (!attempt.lastCheckedAt || now - new Date(attempt.lastCheckedAt).getTime() > 15000)
    )) {
      // reconcileAttempt finishes applying a confirmed success (idempotent, appliedAt-gated).
      try {
        await reconcileAttempt(attempt._id);
      } catch (e) {
        console.error('[lipilaBilling] reconcile on read failed:', e);
      }
      attempt = await ownedAttempt(req.params.id, lenderId);
      if (!attempt) return fail(res, 404, 'NOT_FOUND', 'Payment not found');
    }

    const company = await Company.findById(lenderId).select('subscription');
    res.json({ success: true, data: attemptView(attempt, company) });
  } catch (error) {
    serverError(res, 'attempt', error);
  }
});

router.get('/latest', guards, async (req, res) => {
  try {
    const lenderId = lenderIdOf(req);
    const attempt = await LipilaCollectionAttempt.findOne({
      lenderCompany: lenderId,
      createdAt: { $gte: new Date(Date.now() - 24 * HOUR) }
    }).sort({ createdAt: -1 });
    if (!attempt) return res.json({ success: true, data: null });
    const company = await Company.findById(lenderId).select('subscription');
    res.json({ success: true, data: attemptView(attempt, company) });
  } catch (error) {
    serverError(res, 'latest', error);
  }
});

router.get('/history', guards, async (req, res) => {
  try {
    const rows = await SubscriptionPayment.find({ lenderCompany: lenderIdOf(req) })
      .sort({ createdAt: -1 })
      .limit(24)
      .select('createdAt amount currency method source periodEnd')
      .lean();
    res.json({
      success: true,
      data: rows.map((r) => ({
        date: r.createdAt,
        amount: r.amount,
        currency: r.currency,
        method: r.method,
        source: r.source,
        periodEnd: r.periodEnd
      }))
    });
  } catch (error) {
    serverError(res, 'history', error);
  }
});

module.exports = router;
