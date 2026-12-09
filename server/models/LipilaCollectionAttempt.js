const mongoose = require('mongoose');
const { INTERVALS } = require('../utils/subscriptionBilling');

// Provider-state tracker for self-serve Lipila collections. The ledger
// (SubscriptionPayment) stays the financial record; this collection only records
// what the provider reported and how far we got in applying it.
const lipilaCollectionAttemptSchema = new mongoose.Schema({
  lenderCompany: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    required: true,
    index: true
  },
  initiatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  payerEmail: String,
  // 'card' is kept so it can be added later without a migration; nothing creates card attempts now.
  paymentMethod: {
    type: String,
    enum: ['mobile_money', 'card'],
    required: true,
    default: 'mobile_money'
  },
  // Stored as 260XXXXXXXXX.
  msisdn: {
    type: String,
    required: function () { return this.paymentMethod === 'mobile_money'; }
  },
  amount: { type: Number, required: true, min: 0.01 },
  currency: { type: String, default: 'ZMW' },
  isTestAmount: { type: Boolean, default: false },
  interval: { type: String, required: true, enum: INTERVALS },
  periodMonths: {
    type: Number,
    required: true,
    min: 1,
    max: 12,
    validate: {
      validator: Number.isInteger,
      message: 'periodMonths must be an integer'
    }
  },
  reference: { type: String, required: true, unique: true, trim: true },
  status: {
    type: String,
    enum: ['pending', 'success', 'failed'],
    default: 'pending',
    index: true
  },
  providerIdentifier: String,
  providerExternalId: String,
  // Admin-only. Must never be sent to the browser.
  failureReason: String,
  amountMismatch: { type: Boolean, default: false },
  wasLateSuccess: { type: Boolean, default: false },
  rawResponse: mongoose.Schema.Types.Mixed,
  ledgerPaymentId: { type: mongoose.Schema.Types.ObjectId, ref: 'SubscriptionPayment' },
  appliedAt: Date,
  periodEndAfter: Date,
  lastCheckedAt: Date,
  completedAt: Date
}, {
  timestamps: true
});

lipilaCollectionAttemptSchema.index({ lenderCompany: 1, createdAt: -1 });
lipilaCollectionAttemptSchema.index({ msisdn: 1, createdAt: -1 });
lipilaCollectionAttemptSchema.index({ status: 1, createdAt: 1 });

module.exports = mongoose.model('LipilaCollectionAttempt', lipilaCollectionAttemptSchema);
