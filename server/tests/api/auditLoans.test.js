// Audit log: loan events (routes and jobs) write one AuditLog row each.
const request = require('supertest');
const app = require('../../app');
const Loan = require('../../models/Loan');
const LoanProduct = require('../../models/LoanProduct');
const AuditLog = require('../../models/AuditLog');
const db = require('../helpers/db');
const { seedTwoTenants, createLoan, createUser } = require('../helpers/fixtures');
const { authHeader } = require('../helpers/tokens');
const rolloverLoans = require('../../jobs/rolloverLoans');
const markOverdueInstallments = require('../../jobs/markOverdueInstallments');
const closeRepaidRolledLoans = require('../../utils/closeRepaidRolledLoans');

describe('Audit log: loan events', () => {
  let fx;

  const mkLoan = (status) => createLoan({
    applicant: fx.borrowerA._id,
    company: fx.employerA._id,
    lenderCompany: fx.lenderA._id,
    status
  });
  const rows = (loanId, action) => AuditLog.find({ loan: loanId, action }).lean();

  beforeAll(async () => {
    await db.connect();
    fx = await seedTwoTenants();
  });

  afterAll(async () => {
    await db.disconnect();
  });

  it('loan.created: borrower creates a loan', async () => {
    // a fresh borrower: borrowerA already holds active loans
    const fresh = await createUser({ username: 'auditborrower1', role: 'borrower', company: fx.employerA._id });
    const res = await request(app)
      .post('/api/loans')
      .set(await authHeader(fresh))
      .send({ amount: 5000, term: 3, purpose: 'Audit test' });
    expect(res.status).toBe(201);
    const id = res.body.data.loan._id;
    const [row] = await rows(id, 'loan.created');
    expect(row).toBeDefined();
    expect(row.source).toBe('user');
    expect(String(row.performedBy)).toBe(String(fresh._id));
    expect(String(row.lenderCompany)).toBe(String(fx.lenderA._id));
    expect(row.before).toBeNull();
    expect(row.after.status).toBe('pending_approval');
  });

  it('loan.approved and loan.rejected record that a note was added, never its text', async () => {
    const res = await request(app)
      .put(`/api/loans/${fx.loanA_pending._id}/approve`)
      .set(await authHeader(fx.lenderAdminA))
      .send({ approvalNotes: 'Looks fine, NRC 123456/10/1' });
    expect(res.status).toBe(200);
    const [row] = await rows(fx.loanA_pending._id, 'loan.approved');
    expect(row.meta.noteAdded).toBe(true);
    expect(JSON.stringify(row)).not.toContain('Looks fine');
    expect(JSON.stringify(row)).not.toContain('123456/10/1');
    expect(String(row.performedBy)).toBe(String(fx.lenderAdminA._id));
    expect(String(row.lenderCompany)).toBe(String(fx.lenderA._id));
    expect(row.before.status).toBe('pending_approval');
    expect(row.after.status).toBe('approved');

    const pending = await mkLoan('pending_approval');
    const rej = await request(app)
      .put(`/api/loans/${pending._id}/reject`)
      .set(await authHeader(fx.lenderAdminA))
      .send({ approvalNotes: 'Too risky' });
    expect(rej.status).toBe(200);
    const [rrow] = await rows(pending._id, 'loan.rejected');
    expect(rrow.meta.noteAdded).toBe(true);
    expect(JSON.stringify(rrow)).not.toContain('Too risky');
    expect(rrow.before.status).toBe('pending_approval');
    expect(rrow.after.status).toBe('rejected');
  });

  it('loan.disbursed records the method', async () => {
    const loan = await mkLoan('approved');
    const res = await request(app)
      .put(`/api/loans/${loan._id}/disburse`)
      .set(await authHeader(fx.lenderAdminA))
      .send({ disbursementMethod: 'bank_transfer' });
    expect(res.status).toBe(200);
    const [row] = await rows(loan._id, 'loan.disbursed');
    expect(row.meta.disbursementMethod).toBe('bank_transfer');
    expect(row.before.status).toBe('approved');
    expect(row.after.status).toBe('active');
    expect(String(row.lenderCompany)).toBe(String(fx.lenderA._id));
  });

  it('loan.defaulted records that a reason was given, not its text', async () => {
    const loan = await mkLoan('active');
    const res = await request(app)
      .put(`/api/loans/${loan._id}/default`)
      .set(await authHeader(fx.lenderAdminA))
      .send({ reason: 'Borrower absconded' });
    expect(res.status).toBe(200);
    const [row] = await rows(loan._id, 'loan.defaulted');
    expect(row.meta.noteAdded).toBe(true);
    expect(JSON.stringify(row)).not.toContain('Borrower absconded');
    expect(row.before.status).toBe('active');
    expect(row.after.status).toBe('defaulted');
  });

  describe('repayment', () => {
    const body = (amount, extra = {}) => ({
      installmentNumber: 1,
      amount,
      paymentDate: new Date().toISOString(),
      paymentMethod: 'cash',
      referenceNumber: 'REF-1',
      ...extra
    });

    it('loan.repayment_recorded stores entered, applied and installment before and after', async () => {
      const loan = await mkLoan('active');
      const res = await request(app)
        .put(`/api/loans/${loan._id}/repayment`)
        .set(await authHeader(fx.lenderOfficerA))
        .send(body(100));
      expect(res.status).toBe(200);
      const [row] = await rows(loan._id, 'loan.repayment_recorded');
      expect(String(row.performedBy)).toBe(String(fx.lenderOfficerA._id));
      expect(row.performedByRole).toBe('lender_officer');
      expect(String(row.lenderCompany)).toBe(String(fx.lenderA._id));
      expect(row.meta.installmentNumber).toBe(1);
      expect(row.meta.amountEntered).toBe(100);
      expect(row.meta.amountApplied).toBe(100);
      expect(row.meta.paymentMethod).toBe('cash');
      expect(row.meta.referenceNumber).toBe('REF-1');
      expect(row.meta.installmentPaidBefore).toBe(0);
      expect(row.meta.installmentPaidAfter).toBe(100);
      expect(row.before.status).toBe('active');
      expect(row.after.status).toBe('active');
    });

    it('an overpayment shows entered and applied amounts differing', async () => {
      const loan = await mkLoan('active');
      const installmentAmount = loan.repaymentSchedule[0].amount;
      const entered = installmentAmount + 500;
      const res = await request(app)
        .put(`/api/loans/${loan._id}/repayment`)
        .set(await authHeader(fx.lenderAdminA))
        .send(body(entered));
      expect(res.status).toBe(200);
      const [row] = await rows(loan._id, 'loan.repayment_recorded');
      expect(row.meta.amountEntered).toBe(entered);
      expect(row.meta.amountApplied).toBeCloseTo(installmentAmount, 1);
      expect(row.meta.amountApplied).toBeLessThan(row.meta.amountEntered - 400);
    });

    it('rejected requests write nothing (403 cross-tenant, 400 missing fields)', async () => {
      const loan = await mkLoan('active');
      const forbidden = await request(app)
        .put(`/api/loans/${loan._id}/repayment`)
        .set(await authHeader(fx.lenderAdminB))
        .send(body(100));
      expect(forbidden.status).toBe(403);
      const bad = await request(app)
        .put(`/api/loans/${loan._id}/repayment`)
        .set(await authHeader(fx.lenderAdminA))
        .send({ installmentNumber: 1, amount: 100 });
      expect(bad.status).toBe(400);
      expect(await AuditLog.countDocuments({ loan: loan._id })).toBe(0);
    });

    it('a failing audit write still returns 200 and saves the repayment', async () => {
      const loan = await mkLoan('active');
      const spy = jest.spyOn(AuditLog, 'create').mockRejectedValue(new Error('db down'));
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const res = await request(app)
          .put(`/api/loans/${loan._id}/repayment`)
          .set(await authHeader(fx.lenderAdminA))
          .send(body(50));
        expect(res.status).toBe(200);
      } finally {
        spy.mockRestore();
        errSpy.mockRestore();
      }
      const fresh = await Loan.findById(loan._id);
      expect(fresh.repaymentSchedule[0].paidAmount).toBe(50);
      expect(await AuditLog.countDocuments({ loan: loan._id })).toBe(0);
    });
  });

  it('loan.prepayment_recorded records amount, strategy and installments', async () => {
    const loan = await mkLoan('active');
    const res = await request(app)
      .post(`/api/loans/${loan._id}/prepayment`)
      .set(await authHeader(fx.lenderAdminA))
      .send({ amount: 1000, allocationStrategy: 'reduce_term' });
    expect(res.status).toBe(200);
    const [row] = await rows(loan._id, 'loan.prepayment_recorded');
    expect(row.meta.amount).toBe(1000);
    expect(row.meta.allocationStrategy).toBe('reduce_term');
    expect(Array.isArray(row.meta.installmentsBefore)).toBe(true);
    expect(Array.isArray(row.meta.installmentsAfter)).toBe(true);
    expect(row.before.status).toBe('active');
    expect(String(row.lenderCompany)).toBe(String(fx.lenderA._id));
  });

  it('loan.settled_early records the settlement', async () => {
    const loan = await mkLoan('active');
    const res = await request(app)
      .post(`/api/loans/${loan._id}/early-settlement`)
      .set(await authHeader(fx.lenderAdminA))
      .send({ paymentReference: 'SETTLE-1' });
    expect(res.status).toBe(200);
    const [row] = await rows(loan._id, 'loan.settled_early');
    expect(row.meta.paymentReference).toBe('SETTLE-1');
    expect(typeof row.meta.settlementAmount).toBe('number');
    expect(row.before.status).toBe('active');
    expect(row.after.status).toBe('completed');
  });

  describe('system jobs', () => {
    const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d; };

    it('loan.marked_overdue is written only when something changed', async () => {
      const loan = await mkLoan('active');
      loan.repaymentSchedule[0].dueDate = daysAgo(3);
      loan.markModified('repaymentSchedule');
      await loan.save();
      await markOverdueInstallments();
      const found = await rows(loan._id, 'loan.marked_overdue');
      expect(found).toHaveLength(1);
      expect(found[0].source).toBe('system');
      expect(found[0].performedBy).toBeNull();
      expect(found[0].meta.installmentsMarked).toContain(1);
      expect(String(found[0].lenderCompany)).toBe(String(fx.lenderA._id));
      // second run: nothing new to mark
      await markOverdueInstallments();
      expect(await rows(loan._id, 'loan.marked_overdue')).toHaveLength(1);
    });

    const rolledLoan = async () => {
      const product = await LoanProduct.create({
        name: 'Payday 30', description: 'Audit rollover', category: 'payday', company: fx.lenderA._id,
        interestRate: { min: 25, max: 25, default: 25 },
        term: { min: 30, max: 30, default: 30, unit: 'days' },
        amount: { min: 500, max: 5000, currency: 'ZMW' },
        interestCalculation: { method: 'flat_rate', rateBasis: 'per_term', dayCountConvention: 'actual/365' },
        repaymentFrequency: ['monthly'],
        fees: { processingFee: { type: 'percentage', amount: 0 } },
        rollover: { enabled: true, graceDays: 14 }
      });
      const loan = new Loan({
        applicant: fx.borrowerA._id, company: fx.employerA._id, lenderCompany: fx.lenderA._id,
        product: product._id, amount: 1000, interestRate: 25, term: 30, termUnit: 'days',
        purpose: 'Audit rollover loan', status: 'pending_approval', disbursedAt: new Date(),
        repaymentFrequency: 'monthly',
        interestCalculation: { method: 'flat_rate', rateBasis: 'per_term', accrualBasis: 'actual/365', accrualFrequency: 'daily' }
      });
      await loan.save();
      loan.status = 'active';
      loan.repaymentSchedule[0].dueDate = daysAgo(15);
      loan.markModified('repaymentSchedule');
      await loan.save();
      return loan;
    };

    it('loan.rolled_over records the rollover entry', async () => {
      const loan = await rolledLoan();
      await rolloverLoans();
      const [row] = await rows(loan._id, 'loan.rolled_over');
      expect(row).toBeDefined();
      expect(row.source).toBe('system');
      expect(row.before.rolloverCount).toBe(0);
      expect(row.after.rolloverCount).toBe(1);
      expect(row.meta.rollover).toBeTruthy();
      expect(String(row.lenderCompany)).toBe(String(fx.lenderA._id));
    });

    it('loan.closed_by_repair is written only when a loan is actually closed', async () => {
      const loan = await rolledLoan();
      await rolloverLoans();
      // pay everything still owed on the loan, leaving it open
      const fresh = await Loan.findById(loan._id);
      fresh.repaymentSchedule.forEach((i) => {
        if (!['rolled', 'waived'].includes(i.status)) { i.paidAmount = i.amount; i.status = 'paid'; }
      });
      fresh.markModified('repaymentSchedule');
      await fresh.save();
      await Loan.updateOne({ _id: loan._id }, { $set: { status: 'active' } });

      await closeRepaidRolledLoans({ confirmed: false });
      expect(await rows(loan._id, 'loan.closed_by_repair')).toHaveLength(0);

      await closeRepaidRolledLoans({ confirmed: true });
      const found = await rows(loan._id, 'loan.closed_by_repair');
      expect(found).toHaveLength(1);
      expect(found[0].source).toBe('system');
      expect(found[0].after.status).toBe('completed');
    });
  });
});
