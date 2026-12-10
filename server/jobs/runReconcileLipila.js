require('dotenv').config();
const mongoose = require('mongoose');
// Standalone runner does not load app.js: register every model touched or populated.
const LipilaCollectionAttempt = require('../models/LipilaCollectionAttempt');
require('../models/Company');
require('../models/SubscriptionPayment');
require('../models/BillingAuditLog');
require('../models/User');
const { maskMsisdn } = require('../utils/msisdn');
const reconcileLipilaAttempts = require('./reconcileLipilaAttempts');

async function listAttempts() {
  const attempts = await LipilaCollectionAttempt.find({
    $or: [{ status: 'pending' }, { status: 'success', appliedAt: null }]
  }).populate('lenderCompany', 'name').sort({ createdAt: 1 });

  if (!attempts.length) {
    console.log('[job:lipila] no pending or unapplied attempts');
    return;
  }
  for (const a of attempts) {
    const ageMin = Math.floor((Date.now() - new Date(a.createdAt).getTime()) / 60000);
    const company = a.lenderCompany;
    console.log([
      `ref=${a.reference}`,
      `company=${company ? `${company._id} (${company.name})` : 'missing'}`,
      `amount=${a.amount} ${a.currency}`,
      `status=${a.status}${a.status === 'success' ? ' (unapplied)' : ''}`,
      `age=${ageMin}m`,
      `msisdn=${maskMsisdn(a.msisdn)}`
    ].join(' | '));
  }
  console.log(`[job:lipila] ${attempts.length} attempt(s) listed`);
}

async function run() {
  await mongoose.connect(process.env.MONGODB_URI);
  try {
    if (process.argv.includes('--list')) {
      await listAttempts();
    } else {
      const result = await reconcileLipilaAttempts();
      console.log('[job:lipila] result:', result);
    }
  } finally {
    await mongoose.disconnect();
  }
}

run().catch((error) => {
  console.error('[job:lipila] failed:', error);
  process.exit(1);
});
