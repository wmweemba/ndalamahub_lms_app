const mongoose = require('mongoose');

// Ledger of subscription payments: manual (recorded by a platform_admin) or automated
// Lipila collections. Append-only by convention (no update/delete routes). The only
// in-code update is the Lipila resolver's single period-field correction when a
// concurrent manual payment moved the access date (documented in .claude/rules/billing.md later).
const subscriptionPaymentSchema = new mongoose.Schema({
  lenderCompany: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    required: true,
    index: true
  },
  amount: { type: Number, required: true, min: 0.01 },
  currency: { type: String, default: 'ZMW' },
  method: {
    type: String,
    enum: ['mobile_money', 'bank_transfer', 'cash', 'other'],
    required: true
  },
  reference: { type: String, trim: true },
  periodMonths: {
    type: Number,
    default: null,
    min: 1,
    max: 36,
    validate: {
      validator: (v) => v === null || v === undefined || Number.isInteger(v),
      message: 'periodMonths must be an integer'
    }
  },
  customPeriodEnd: { type: Boolean, default: false },
  previousStatus: String,
  previousPeriodEnd: Date,
  periodStart: { type: Date, required: true },
  periodEnd: { type: Date, required: true },
  plan: String,
  note: { type: String, maxlength: 500 },
  recordedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: function () { return this.source !== 'lipila'; }
  },
  source: { type: String, enum: ['manual', 'lipila'], default: 'manual' },
  lipilaAttempt: { type: mongoose.Schema.Types.ObjectId, ref: 'LipilaCollectionAttempt' },
  flags: [String]
}, {
  timestamps: true
});

subscriptionPaymentSchema.index({ lenderCompany: 1, createdAt: -1 });
// Duplicate-reference guard (D8) at the DB level; only for non-empty references.
subscriptionPaymentSchema.index(
  { lenderCompany: 1, reference: 1 },
  { unique: true, partialFilterExpression: { reference: { $type: 'string', $gt: '' } } }
);

module.exports = mongoose.model('SubscriptionPayment', subscriptionPaymentSchema);
