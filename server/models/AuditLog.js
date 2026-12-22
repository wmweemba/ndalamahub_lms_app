const mongoose = require('mongoose');

// Append-only audit trail of who changed what (loans, products, collateral, users, lending rules).
// Billing changes stay in BillingAuditLog.
const ACTIONS = [
  'loan.created', 'loan.approved', 'loan.rejected', 'loan.disbursed', 'loan.defaulted',
  'loan.repayment_recorded', 'loan.prepayment_recorded', 'loan.settled_early', 'loan.rolled_over',
  'loan.marked_overdue', 'loan.closed_by_repair',
  'product.created', 'product.updated', 'product.deactivated',
  'collateral.added', 'collateral.updated', 'collateral.verified', 'collateral.rejected', 'collateral.letter_of_sale',
  'application.approved', 'application.rejected',
  'user.created', 'user.updated', 'user.role_changed', 'user.status_changed', 'user.deleted', 'user.invited',
  'user.password_changed', 'user.password_reset', 'user.two_factor_enabled', 'user.two_factor_disabled',
  'user.two_factor_reset', 'user.recovery_code_used', 'user.recovery_codes_regenerated',
  'auth.signed_in', 'auth.sign_in_failed',
  'company.lending_rules_changed', 'company.security_changed'
];

const auditLogSchema = new mongoose.Schema(
  {
    lenderCompany: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', default: null },
    action: { type: String, enum: ACTIONS, required: true },
    source: { type: String, enum: ['user', 'system'], required: true },
    performedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    performedByRole: String,
    entityType: {
      type: String,
      enum: ['loan', 'product', 'collateral', 'user', 'company', 'application'],
      required: true
    },
    entityId: { type: mongoose.Schema.Types.ObjectId, required: true },
    loan: { type: mongoose.Schema.Types.ObjectId, ref: 'Loan', default: null },
    before: { type: mongoose.Schema.Types.Mixed, default: null },
    after: { type: mongoose.Schema.Types.Mixed, default: null },
    changedFields: [String],
    reason: { type: String, maxlength: 1000 },
    meta: { type: mongoose.Schema.Types.Mixed, default: {} }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

auditLogSchema.index({ lenderCompany: 1, createdAt: -1, _id: -1 });
auditLogSchema.index({ loan: 1, createdAt: -1, _id: -1 });
auditLogSchema.index({ createdAt: -1, _id: -1 });

// Mongoose 9: pre hooks get no `next`; throwing aborts the operation.
const reject = function () {
  throw new Error('AuditLog is append-only: updates and deletes are not allowed');
};
['updateOne', 'findOneAndUpdate', 'updateMany', 'deleteOne', 'deleteMany', 'findOneAndDelete', 'findOneAndReplace', 'replaceOne']
  .forEach((op) => auditLogSchema.pre(op, { document: false, query: true }, reject));
auditLogSchema.pre('updateOne', { document: true, query: false }, reject);
auditLogSchema.pre('deleteOne', { document: true, query: false }, reject);
auditLogSchema.pre('bulkWrite', reject);
auditLogSchema.pre('insertMany', reject);
// Block re-saving an existing row
auditLogSchema.pre('save', function () {
  if (!this.isNew) throw new Error('AuditLog is append-only: updates and deletes are not allowed');
});

const AuditLog = mongoose.model('AuditLog', auditLogSchema);
AuditLog.ACTIONS = ACTIONS;
module.exports = AuditLog;
