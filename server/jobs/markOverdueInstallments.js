const Loan = require('../models/Loan');
const { logAudit, snapshotLoan } = require('../utils/auditLog');

/**
 * Mark past-due pending/partial installments overdue and update each
 * affected loan's arrears status. Idempotent — safe to run repeatedly.
 * @returns {{loansChecked: number, loansUpdated: number, installmentsMarked: number}}
 */
async function markOverdueInstallments(asOf = new Date()) {
  const startOfDay = new Date(asOf);
  startOfDay.setHours(0, 0, 0, 0);

  const loans = await Loan.find({
    status: { $in: ['active', 'in_arrears'] },
    repaymentSchedule: {
      $elemMatch: { status: { $in: ['pending', 'partial'] }, dueDate: { $lt: startOfDay } }
    }
  });

  let loansUpdated = 0;
  let installmentsMarked = 0;

  for (const loan of loans) {
    let changed = false;
    const beforeSnapshot = snapshotLoan(loan);
    const marked = [];
    for (const installment of loan.repaymentSchedule) {
      if (['pending', 'partial'].includes(installment.status) && installment.dueDate < startOfDay) {
        installment.status = 'overdue';
        installmentsMarked += 1;
        marked.push(installment.installmentNumber);
        changed = true;
      }
    }
    if (changed) {
      // pre-save hook runs updatePaymentTracking() + checkArrearsStatus()
      await loan.save();
      loansUpdated += 1;

      await logAudit({
        source: 'system', action: 'loan.marked_overdue', entityType: 'loan', entityId: loan._id, loan: loan._id,
        lenderCompany: loan.lenderCompany, before: beforeSnapshot, after: snapshotLoan(loan),
        meta: { installmentsMarked: marked }
      });
    }
  }

  return { loansChecked: loans.length, loansUpdated, installmentsMarked };
}

module.exports = markOverdueInstallments;
