const AuditLog = require('../models/AuditLog');
const { sendTelegramMessage } = require('./telegram');

const plain = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
const toObj = (doc) => (doc && typeof doc.toObject === 'function' ? doc.toObject({ virtuals: false }) : doc);

function omitMeta(doc) {
  if (!doc) return null;
  const { __v, createdAt, updatedAt, ...rest } = toObj(doc);
  return plain(rest);
}

function snapshotLoan(loan) {
  if (!loan) return null;
  let remainingBalance = null;
  try {
    const v = loan.calculateRemainingBalance();
    remainingBalance = Number.isFinite(v) ? v : null;
  } catch (e) {
    remainingBalance = null;
  }
  return plain({
    loanNumber: loan.loanNumber,
    status: loan.status,
    amount: loan.amount,
    interestRate: loan.interestRate,
    term: loan.term,
    termUnit: loan.termUnit,
    totalAmount: loan.totalAmount,
    rolloverCount: loan.rolloverCount,
    remainingBalance
  });
}

const snapshotProduct = (product) => omitMeta(product);

// Typed free text on a collateral record can hold personal data (an NRC, a
// phone number) and the log is append-only, so it never enters a snapshot.
const COLLATERAL_TEXT_FIELDS = ['description', 'otherDescription', 'vettingNotes', 'letterOfSale.reference'];

function snapshotCollateral(collateral) {
  const snap = omitMeta(collateral);
  if (!snap) return null;
  delete snap.description;
  delete snap.otherDescription;
  delete snap.vettingNotes;
  if (snap.letterOfSale && typeof snap.letterOfSale === 'object') delete snap.letterOfSale.reference;
  return snap;
}

/** Current text values, for in-memory comparison only. Never write these to the log. */
function collateralTextValues(collateral) {
  const obj = (collateral && toObj(collateral)) || {};
  return {
    description: obj.description || '',
    otherDescription: obj.otherDescription || '',
    vettingNotes: obj.vettingNotes || '',
    'letterOfSale.reference': (obj.letterOfSale && obj.letterOfSale.reference) || ''
  };
}

/** Names of text fields that differ between two collateralTextValues results. */
function changedCollateralTextFields(beforeValues, afterValues) {
  return COLLATERAL_TEXT_FIELDS.filter((k) => (beforeValues || {})[k] !== (afterValues || {})[k]);
}

/** Names of text fields that currently hold something. */
function filledCollateralTextFields(collateral) {
  const v = collateralTextValues(collateral);
  return COLLATERAL_TEXT_FIELDS.filter((k) => v[k]);
}

function snapshotLendingRules(company) {
  if (!company) return null;
  const settings = toObj(company).settings || {};
  return plain(settings);
}

function snapshotUser(user) {
  if (!user) return null;
  return plain({ role: user.role, isActive: user.isActive, company: user.company });
}

function changedKeys(before, after) {
  const a = before || {};
  const b = after || {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys]
    .filter((k) => JSON.stringify(a[k] === undefined ? null : a[k]) !== JSON.stringify(b[k] === undefined ? null : b[k]))
    .sort();
}

let lastAlertAt = 0;
const ALERT_INTERVAL_MS = 10 * 60 * 1000;

async function logAudit({
  req, source, performedBy, performedByRole, lenderCompany, action, entityType, entityId,
  loan, before, after, changedFields, reason, meta
} = {}) {
  try {
    let actor = performedBy;
    let role = performedByRole;
    let src = source;
    if (req && req.user) {
      actor = req.user.id;
      role = req.user.role;
      src = 'user';
    }
    const row = await AuditLog.create({
      lenderCompany: lenderCompany || null,
      action,
      source: src,
      performedBy: actor || null,
      performedByRole: role,
      entityType,
      entityId,
      loan: loan || null,
      before: before === undefined ? null : before,
      after: after === undefined ? null : after,
      changedFields: changedFields || changedKeys(before, after),
      // Typed notes can hold personal data and the log is append-only: record
      // only that a note was added, never its text.
      meta: reason && String(reason).trim() ? { ...(meta || {}), noteAdded: true } : (meta || {})
    });
    return row;
  } catch (error) {
    console.error(`[audit] failed to write ${action} for ${entityId}:`, error.message);
    const now = Date.now();
    if (now - lastAlertAt >= ALERT_INTERVAL_MS) {
      lastAlertAt = now;
      // Never awaited: an alert must not slow or fail the request.
      try {
        void Promise.resolve(sendTelegramMessage(`Audit log write failed: ${action} for ${entityId}`))
          .catch((e) => console.error('[audit] alert failed:', e.message));
      } catch (e) {
        console.error('[audit] alert failed:', e.message);
      }
    }
    return null;
  }
}

module.exports = {
  snapshotLoan, snapshotProduct, snapshotCollateral, snapshotLendingRules, snapshotUser,
  changedKeys, logAudit,
  collateralTextValues, changedCollateralTextFields, filledCollateralTextFields
};
