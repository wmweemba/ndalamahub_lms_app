// server/utils/closeRepaidRolledLoans.js
//
// One-off repair: before the 2026-12-21 fix, a loan that had rolled over stayed
// 'active' after it was fully repaid. This lists those loans and, when
// confirmed, marks them 'completed'. Only the status changes; no amount,
// payment or schedule entry is touched.
//
// Safe by default: runs as a DRY RUN unless CONFIRM=yes is set.
//
// Usage:
//   node utils/closeRepaidRolledLoans.js
//   CONFIRM=yes node utils/closeRepaidRolledLoans.js

const mongoose = require('mongoose');
const Loan = require('../models/Loan');
const { logAudit, snapshotLoan } = require('./auditLog');

const OPEN_STATUSES = ['active', 'in_arrears'];

async function closeRepaidRolledLoans({ confirmed = false } = {}) {
  const candidates = await Loan.find({
    status: { $in: OPEN_STATUSES },
    'repaymentSchedule.status': 'rolled'
  });
  const affected = candidates.filter(loan => loan.isFullyRepaid());

  let closed = 0;
  if (confirmed) {
    for (const loan of affected) {
      // Match on updatedAt so a loan changed since it was read is left alone.
      const result = await Loan.updateOne(
        { _id: loan._id, status: loan.status, updatedAt: loan.updatedAt },
        { $set: { status: 'completed' } }
      );
      closed += result.modifiedCount;
      if (result.modifiedCount === 1) {
        await logAudit({
          source: 'system', action: 'loan.closed_by_repair', entityType: 'loan', entityId: loan._id, loan: loan._id,
          lenderCompany: loan.lenderCompany, before: snapshotLoan(loan),
          after: { ...snapshotLoan(loan), status: 'completed' }
        });
      }
    }
  }

  return { affected, closed };
}

async function run() {
  require('dotenv').config();
  const confirmed = process.env.CONFIRM === 'yes';
  try {
    await mongoose.connect(process.env.MONGODB_URI);
    const { affected, closed } = await closeRepaidRolledLoans({ confirmed });

    console.log(`Repaid loans still open after a rollover: ${affected.length}`);
    affected.forEach(loan => {
      const paid = loan.repaymentSchedule.reduce((sum, i) => sum + (i.paidAmount || 0), 0);
      console.log(`- ${loan.loanNumber} | ${loan.status} | lender ${loan.lenderCompany} | lent K${loan.amount.toFixed(2)} | installments paid K${paid.toFixed(2)} | rollovers ${loan.rolloverCount}`);
    });

    if (confirmed) {
      console.log(`Marked completed: ${closed}`);
    } else {
      console.log('Dry run only, nothing changed. Re-run with CONFIRM=yes to mark these completed.');
    }
  } catch (error) {
    console.error('Error:', error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) run();

module.exports = closeRepaidRolledLoans;
