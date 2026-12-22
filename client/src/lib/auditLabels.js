import { formatCurrency } from '@/lib/format';

// Plain-words phrase for every audit action (verb phrase, follows the person's name).
export const ACTION_LABELS = {
  'loan.created': 'created a loan',
  'loan.approved': 'approved a loan',
  'loan.rejected': 'rejected a loan',
  'loan.disbursed': 'disbursed a loan',
  'loan.defaulted': 'marked a loan as defaulted',
  'loan.repayment_recorded': 'recorded a repayment',
  'loan.prepayment_recorded': 'recorded a prepayment',
  'loan.settled_early': 'settled a loan early',
  'loan.rolled_over': 'rolled over a loan',
  'loan.marked_overdue': 'marked a loan overdue',
  'loan.closed_by_repair': 'closed a loan by data repair',
  'product.created': 'created a loan product',
  'product.updated': 'updated a loan product',
  'product.deactivated': 'deactivated a loan product',
  'collateral.added': 'added collateral',
  'collateral.updated': 'updated collateral',
  'collateral.verified': 'verified collateral',
  'collateral.rejected': 'rejected collateral',
  'collateral.letter_of_sale': 'recorded a letter of sale for collateral',
  'application.approved': 'approved a customer application',
  'application.rejected': 'rejected a customer application',
  'user.created': 'created a user',
  'user.updated': 'updated a user',
  'user.role_changed': 'changed a user role',
  'user.status_changed': 'changed a user status',
  'user.deleted': 'deleted a user',
  'user.invited': 'invited a user',
  'user.password_changed': 'changed a password',
  'user.password_reset': 'reset a password',
  'user.two_factor_enabled': 'turned on two-step sign-in',
  'user.two_factor_disabled': 'turned off two-step sign-in',
  'user.two_factor_reset': 'reset two-step sign-in for a user',
  'user.recovery_code_used': 'used a recovery code',
  'user.recovery_codes_regenerated': 'made new recovery codes',
  'auth.signed_in': 'signed in',
  'auth.sign_in_failed': 'had a failed sign-in',
  'company.lending_rules_changed': 'changed the lending rules',
  'company.security_changed': 'changed the security settings',
};

export const ACTIVITY_TYPE_OPTIONS = [
  { value: 'loan', label: 'Loans' },
  { value: 'product', label: 'Products' },
  { value: 'collateral', label: 'Collateral' },
  { value: 'user', label: 'Users and sign-in' },
  { value: 'application', label: 'Applications' },
  { value: 'company', label: 'Company settings' },
];

// An unknown action falls back to its code, never a blank.
export function actionLabel(action) {
  return ACTION_LABELS[action] || action || 'Unknown activity';
}

export function actorName(entry) {
  if (entry.source === 'system') return 'Automatic';
  const p = entry.performedBy;
  if (p && typeof p === 'object') {
    const full = [p.firstName, p.lastName].filter(Boolean).join(' ');
    return full || p.username || 'Someone';
  }
  return 'Someone';
}

export function entryAmount(entry) {
  const m = entry.meta || {};
  const raw = m.amountEntered ?? m.amount ?? m.settlementAmount;
  const n = Number(raw);
  return raw === undefined || raw === null || Number.isNaN(n) ? null : n;
}

// "Mary Banda recorded a repayment of K500.00 on LN20260001"
export function describeEntry(entry) {
  const amount = entryAmount(entry);
  const loanNumber = entry.loan && typeof entry.loan === 'object' ? entry.loan.loanNumber : null;
  const parts = [actorName(entry), actionLabel(entry.action)];
  if (amount !== null) parts.push(`of ${formatCurrency(amount)}`);
  if (loanNumber) parts.push(`on ${loanNumber}`);
  return parts.join(' ');
}

export function formatActivityTime(date) {
  if (!date) return '';
  return new Date(date).toLocaleString('en-GB', {
    timeZone: 'Africa/Lusaka',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
