// Resolves Lipila collection attempts and applies successful ones to the lender's
// subscription. No Mongo transactions: every step is idempotent and re-runnable, and
// the only "exactly once" gate is the conditional appliedAt update in step 4.
//
// Steps (D5): 1 mark attempt success; 2 ledger row (unique on lender+reference);
// 3 conditional company extension; 4 mark applied (+ audit and notifications, only
// by the call whose update matched). DB errors propagate; only notifications are swallowed.
const LipilaCollectionAttempt = require('../models/LipilaCollectionAttempt');
const SubscriptionPayment = require('../models/SubscriptionPayment');
const BillingAuditLog = require('../models/BillingAuditLog');
const Company = require('../models/Company');
const { computePeriodExtension } = require('./subscriptionBilling');
const { snapshotSubscription, logBillingChange } = require('./billingAudit');
const { checkCollectionStatus } = require('./lipilaClient');
const { maskMsisdn } = require('./msisdn');
const { notifyLipilaPayment } = require('./notifyBilling');

const STALE_NOT_FOUND_MS = 30 * 60 * 1000;
const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

async function loadAttempt(attemptId) {
  const attempt = await LipilaCollectionAttempt.findById(attemptId);
  if (!attempt) throw new Error(`Lipila attempt not found: ${attemptId}`);
  return attempt;
}

// Keep the Lipila-reported amount readable on a re-run without a schema change.
function buildRaw(raw, amount) {
  const base = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
  if (isFiniteNumber(amount) && !isFiniteNumber(base.amount)) base.amount = amount;
  return Object.keys(base).length ? base : (raw === undefined ? undefined : raw);
}

// Crash-then-manual-change scenario: step 3 extended the company to row.periodEnd, the
// process died before step 4, and then a manual payment / Adjust / daily job moved the
// date on. The current date no longer equals row.periodEnd, but the company DID hold it
// after this ledger row was created, and every such change writes either a ledger row with
// previousPeriodEnd or an audit row with before.currentPeriodEnd. Finding that evidence
// means our extension already happened, so we must not recompute and extend again.
async function wasAlreadyApplied(companyId, row) {
  const [ledger, audit] = await Promise.all([
    SubscriptionPayment.exists({
      lenderCompany: companyId,
      _id: { $ne: row._id },
      previousPeriodEnd: row.periodEnd,
      createdAt: { $gte: row.createdAt }
    }),
    BillingAuditLog.exists({
      lenderCompany: companyId,
      'before.currentPeriodEnd': row.periodEnd,
      createdAt: { $gte: row.createdAt }
    })
  ]);
  return !!(ledger || audit);
}

// The company's date equals row.periodEnd, but that can be a coincidence: a manual
// payment of the same length, taken from the same starting date, lands on the same day.
// If another ledger row, made since this attempt started, moved the company from our
// starting date to our end date, that row explains the date and ours is not applied yet.
// (Bounded by the attempt, not our row: the manual row may land between our read of the
// subscription and our ledger insert, so it can be slightly older than our row.)
async function otherRowExplainsDate(companyId, row, attempt) {
  const prevFilter = row.previousPeriodEnd ? row.previousPeriodEnd : { $in: [null] };
  return !!await SubscriptionPayment.exists({
    lenderCompany: companyId,
    _id: { $ne: row._id },
    previousPeriodEnd: prevFilter,
    periodEnd: row.periodEnd,
    createdAt: { $gte: attempt.createdAt }
  });
}

async function resolveAttempt(attemptId, { status, amount, externalId, identifier, message, raw } = {}) {
  if (status !== 'success' && status !== 'failed') throw new Error(`Invalid resolve status: ${status}`);
  const now = new Date();
  let attempt = await loadAttempt(attemptId);

  if (status === 'failed') {
    const updated = await LipilaCollectionAttempt.findOneAndUpdate(
      { _id: attempt._id, status: 'pending' },
      {
        $set: {
          status: 'failed',
          failureReason: message || 'Failed',
          providerIdentifier: identifier,
          providerExternalId: externalId,
          rawResponse: raw,
          completedAt: now
        }
      },
      { returnDocument: 'after' }
    );
    if (!updated) return { outcome: 'ignored', attempt: await loadAttempt(attemptId) };
    return { outcome: 'failed', attempt: updated };
  }

  // Success, step 1. Conditional on the status we read so wasLateSuccess is accurate.
  for (let i = 0; i < 3 && attempt.status !== 'success'; i += 1) {
    const priorStatus = attempt.status;
    const mismatch = isFiniteNumber(amount) && Math.abs(amount - attempt.amount) > 0.005;
    const updated = await LipilaCollectionAttempt.findOneAndUpdate(
      { _id: attempt._id, status: priorStatus },
      {
        $set: {
          status: 'success',
          providerExternalId: externalId,
          providerIdentifier: identifier,
          rawResponse: buildRaw(raw, amount),
          completedAt: now,
          wasLateSuccess: priorStatus === 'failed',
          amountMismatch: mismatch
        }
      },
      { returnDocument: 'after' }
    );
    attempt = updated || await loadAttempt(attemptId);
  }
  if (attempt.status !== 'success') throw new Error('LIPILA_RESOLVE_CONFLICT');

  return applySuccessfulAttempt(attempt._id);
}

async function applySuccessfulAttempt(attemptId) {
  const now = new Date();
  const attempt = await loadAttempt(attemptId);
  if (attempt.status !== 'success') throw new Error('applySuccessfulAttempt called on a non-success attempt');
  if (attempt.appliedAt) return { outcome: 'already_applied', attempt };

  const company = await Company.findById(attempt.lenderCompany).select('name type subscription').lean();
  if (!company) throw new Error(`Lender company not found for attempt ${attemptId}`);
  const storedSub = company.subscription || {};

  // Step 2: ledger row.
  const reported = attempt.rawResponse && attempt.rawResponse.amount;
  const ledgerAmount = isFiniteNumber(reported) && reported > 0 ? reported : attempt.amount;
  const flags = [];
  if (attempt.wasLateSuccess) flags.push('late_success');
  if (attempt.amountMismatch) flags.push('amount_mismatch');

  let row = await SubscriptionPayment.findOne({ lenderCompany: company._id, reference: attempt.reference });
  if (!row) {
    const ext = computePeriodExtension(storedSub, { periodMonths: attempt.periodMonths }, now);
    try {
      row = await SubscriptionPayment.create({
        lenderCompany: company._id,
        amount: ledgerAmount,
        currency: attempt.currency,
        method: attempt.paymentMethod,
        reference: attempt.reference,
        periodMonths: attempt.periodMonths,
        customPeriodEnd: false,
        previousStatus: storedSub.status,
        previousPeriodEnd: storedSub.currentPeriodEnd,
        periodStart: ext.periodStart,
        periodEnd: ext.periodEnd,
        plan: storedSub.plan,
        source: 'lipila',
        lipilaAttempt: attempt._id,
        flags,
        note: `Automated Lipila collection (mobile money) · ref ${attempt.providerExternalId || attempt.reference}`
      });
    } catch (err) {
      if (!(err && err.code === 11000)) throw err;
      row = await SubscriptionPayment.findOne({ lenderCompany: company._id, reference: attempt.reference });
      if (!row) throw err;
    }
  }
  if (row.source !== 'lipila' || !row.lipilaAttempt || String(row.lipilaAttempt) !== String(attempt._id)) {
    throw new Error('LIPILA_LEDGER_ANOMALY: existing ledger row for this reference is not this Lipila attempt');
  }

  // Step 3: conditional company extension. Filter on currentPeriodEnd only, so a status
  // change by the daily job between steps cannot block money that has arrived.
  const extendCompany = () => Company.updateOne(
    {
      _id: company._id,
      'subscription.currentPeriodEnd': row.previousPeriodEnd ? row.previousPeriodEnd : { $in: [null] }
    },
    {
      $set: { 'subscription.status': 'active', 'subscription.currentPeriodEnd': row.periodEnd },
      $unset: { 'subscription.suspendedAt': '' }
    }
  );

  let result = await extendCompany();
  if (result.matchedCount === 0) {
    // Re-read the row: a concurrent caller may have recomputed it since we loaded it, and
    // deciding from a stale copy could extend the lender a second time.
    row = await SubscriptionPayment.findById(row._id);
    const current = await Company.findById(company._id).select('subscription').lean();
    const currentSub = (current && current.subscription) || {};
    const currentEnd = currentSub.currentPeriodEnd ? new Date(currentSub.currentPeriodEnd).getTime() : null;
    const datesMatch = currentEnd !== null && currentEnd === new Date(row.periodEnd).getTime();
    if ((datesMatch && !await otherRowExplainsDate(company._id, row, attempt))
      || await wasAlreadyApplied(company._id, row)) {
      // Already applied (crash after step 3, or a concurrent caller got there first).
    } else {
      // A concurrent manual payment or Adjust moved the date. Recompute from the current
      // subscription. This SubscriptionPayment.updateOne is the single documented in-code
      // ledger correction; a Lipila ledger row is never deleted.
      const ext = computePeriodExtension(currentSub, { periodMonths: attempt.periodMonths }, now);
      row = await SubscriptionPayment.findOneAndUpdate(
        { _id: row._id },
        {
          $set: {
            previousStatus: currentSub.status,
            previousPeriodEnd: currentSub.currentPeriodEnd,
            periodStart: ext.periodStart,
            periodEnd: ext.periodEnd
          }
        },
        { returnDocument: 'after' }
      );
      result = await extendCompany();
      if (result.matchedCount === 0) throw new Error('LIPILA_APPLY_CONFLICT');
    }
  }

  // Step 4: mark applied exactly once. Only the matching call audits and notifies.
  const applied = await LipilaCollectionAttempt.findOneAndUpdate(
    { _id: attempt._id, appliedAt: null },
    { $set: { appliedAt: now, ledgerPaymentId: row._id, periodEndAfter: row.periodEnd } },
    { returnDocument: 'after' }
  );
  if (!applied) return { outcome: 'already_applied', attempt: await loadAttempt(attemptId) };

  const after = await Company.findById(company._id).select('subscription').lean();
  await logBillingChange({
    companyId: company._id,
    action: 'subscription.payment_recorded',
    source: 'lipila',
    performedBy: null,
    before: snapshotSubscription({ ...storedSub, status: row.previousStatus, currentPeriodEnd: row.previousPeriodEnd }),
    after: snapshotSubscription((after && after.subscription) || {}),
    meta: {
      paymentId: row._id,
      attemptId: attempt._id,
      amount: row.amount,
      currency: row.currency,
      method: row.method,
      reference: row.reference,
      flags: row.flags
    }
  });

  // Fire and forget; notifyLipilaPayment never rejects, the catch is belt and braces.
  void Promise.resolve()
    .then(() => notifyLipilaPayment({
      companyName: company.name,
      amount: row.amount,
      currency: row.currency,
      method: row.method,
      interval: attempt.interval,
      accessUntil: row.periodEnd,
      maskedMsisdn: maskMsisdn(attempt.msisdn),
      flags: row.flags,
      reference: row.reference,
      payerEmail: attempt.payerEmail
    }))
    .catch(() => {});

  return { outcome: 'applied', attempt: applied };
}

async function reconcileAttempt(attemptId) {
  const attempt = await loadAttempt(attemptId);
  if (attempt.status === 'success') {
    if (!attempt.appliedAt) return applySuccessfulAttempt(attempt._id);
    return { outcome: 'already_applied', attempt };
  }
  if (attempt.status === 'failed') return { outcome: 'ignored', attempt };

  const r = await checkCollectionStatus({ reference: attempt.reference });
  await LipilaCollectionAttempt.updateOne({ _id: attempt._id }, { $set: { lastCheckedAt: new Date() } });

  if (r.status === 'success') {
    return resolveAttempt(attempt._id, {
      status: 'success', amount: r.amount, externalId: r.externalId, identifier: r.identifier, message: r.message, raw: r.raw
    });
  }
  if (r.status === 'failed') {
    return resolveAttempt(attempt._id, {
      status: 'failed', amount: r.amount, externalId: r.externalId, identifier: r.identifier, message: r.message, raw: r.raw
    });
  }
  // Only a definite 404 from Lipila may fail an attempt, and only once it is old enough
  // that Lipila should have registered it. 'unknown' (outage, timeout, 5xx) stays pending
  // and the next sweep asks again.
  if (r.status === 'not_found' && Date.now() - new Date(attempt.createdAt).getTime() > STALE_NOT_FOUND_MS) {
    return resolveAttempt(attempt._id, { status: 'failed', message: 'not_found_at_provider', raw: r.raw });
  }
  return { outcome: 'pending', attempt: await loadAttempt(attemptId) };
}

module.exports = { resolveAttempt, applySuccessfulAttempt, reconcileAttempt };
