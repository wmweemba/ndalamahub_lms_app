const LipilaCollectionAttempt = require('../models/LipilaCollectionAttempt');
const { applySuccessfulAttempt, reconcileAttempt } = require('../utils/subscriptionCollection');

const MIN_MS = 60 * 1000;
const SUCCESS_MIN_AGE_MS = 2 * MIN_MS;
const PENDING_MIN_AGE_MS = 5 * MIN_MS;
const RECHECK_MIN_AGE_MS = 5 * MIN_MS;

function lipilaApiConfigured() {
  return Boolean(process.env.LIPILA_API_KEY && process.env.LIPILA_BASE_URL);
}

/**
 * Safety-net sweep for Lipila collection attempts (the webhook is the fast path).
 *  (a) status 'success' but never applied, settled >2 min ago -> applySuccessfulAttempt.
 *      Needs no provider call, so it always runs and is NOT gated on LIPILA_ENABLED:
 *      money that arrived must apply.
 *  (b) status 'pending', created >5 min ago, not checked in the last 5 min -> reconcileAttempt
 *      (check-status). Skipped when the Lipila API is not configured, because an
 *      unconfigured client reports 'unknown', which would eventually fail real attempts.
 * Each attempt has its own try/catch. Idempotent.
 */
async function reconcileLipilaAttempts({ now = new Date() } = {}) {
  const result = { applied: 0, resolvedSuccess: 0, resolvedFailed: 0, stillPending: 0, errors: 0 };
  const at = (ms) => new Date(now.getTime() - ms);

  // (a) settled successes that never got applied
  const successCut = at(SUCCESS_MIN_AGE_MS);
  const unapplied = await LipilaCollectionAttempt.find({
    status: 'success',
    appliedAt: null,
    $or: [
      { completedAt: { $lte: successCut } },
      { completedAt: null, updatedAt: { $lte: successCut } },
      { completedAt: null, updatedAt: null, createdAt: { $lte: successCut } }
    ]
  }).select('_id');

  for (const a of unapplied) {
    try {
      const r = await applySuccessfulAttempt(a._id);
      if (r && r.outcome === 'applied') result.applied += 1;
    } catch (err) {
      console.error('[reconcileLipila] apply failed', a._id, err);
      result.errors += 1;
    }
  }

  // (b) stale pendings
  if (!lipilaApiConfigured()) {
    console.log('[reconcileLipila] Lipila API not configured, skipping pending-attempt checks');
    return result;
  }

  const pendingCut = at(PENDING_MIN_AGE_MS);
  const recheckCut = at(RECHECK_MIN_AGE_MS);
  const pendings = await LipilaCollectionAttempt.find({
    status: 'pending',
    createdAt: { $lte: pendingCut },
    $or: [{ lastCheckedAt: null }, { lastCheckedAt: { $lte: recheckCut } }]
  }).select('_id');

  for (const a of pendings) {
    try {
      const r = await reconcileAttempt(a._id);
      const outcome = r && r.outcome;
      if (outcome === 'applied') {
        result.resolvedSuccess += 1;
        result.applied += 1;
      } else if (outcome === 'already_applied') {
        result.resolvedSuccess += 1;
      } else if (outcome === 'failed') {
        result.resolvedFailed += 1;
      } else if (outcome === 'pending') {
        result.stillPending += 1;
      }
    } catch (err) {
      console.error('[reconcileLipila] reconcile failed', a._id, err);
      result.errors += 1;
    }
  }

  return result;
}

module.exports = reconcileLipilaAttempts;
module.exports.lipilaApiConfigured = lipilaApiConfigured;
