const request = require('supertest');
const mongoose = require('mongoose');
const app = require('../../app');
const Company = require('../../models/Company');
const db = require('../helpers/db');
const { seedTwoTenants } = require('../helpers/fixtures');
const { authHeader } = require('../helpers/tokens');

describe('PUT /api/companies/:id/settings', () => {
  let fx;
  const put = async (id, user, body) => {
    const req = request(app).put(`/api/companies/${id}/settings`);
    if (user) req.set(await authHeader(user));
    return req.send(body);
  };

  beforeAll(async () => {
    await db.connect();
    fx = await seedTwoTenants();
  });
  afterAll(async () => { await db.disconnect(); });

  it('lender_admin saves own lender settings and they persist', async () => {
    const res = await put(fx.lenderA._id, fx.lenderAdminA, { settings: { maxLoanAmount: 75000, allowMultipleLoans: true } });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.settings.maxLoanAmount).toBe(75000);
    expect(res.body.data.settings.allowMultipleLoans).toBe(true);
    const doc = await Company.findById(fx.lenderA._id);
    expect(doc.settings.maxLoanAmount).toBe(75000);
    expect(doc.settings.allowMultipleLoans).toBe(true);
  });

  it('accepts the fields at the top level and a single field alone', async () => {
    const res = await put(fx.lenderA._id, fx.lenderAdminA, { allowMultipleLoans: false });
    expect(res.status).toBe(200);
    const doc = await Company.findById(fx.lenderA._id);
    expect(doc.settings.allowMultipleLoans).toBe(false);
    expect(doc.settings.maxLoanAmount).toBe(75000);
  });

  it('lender_admin on another lender -> 403, unchanged', async () => {
    const before = await Company.findById(fx.lenderB._id);
    const res = await put(fx.lenderB._id, fx.lenderAdminA, { settings: { maxLoanAmount: 1 } });
    expect(res.status).toBe(403);
    const after = await Company.findById(fx.lenderB._id);
    expect(after.settings.maxLoanAmount).toBe(before.settings.maxLoanAmount);
  });

  it('lender_admin on own linked employer company -> 403 (not a lender they own as a lender)', async () => {
    const before = await Company.findById(fx.employerA._id);
    const res = await put(fx.employerA._id, fx.lenderAdminA, { settings: { maxLoanAmount: 1 } });
    expect(res.status).toBe(403);
    const after = await Company.findById(fx.employerA._id);
    expect(after.settings.maxLoanAmount).toBe(before.settings.maxLoanAmount);
  });

  it('lender_officer, employer_admin and borrower -> 403', async () => {
    for (const u of [fx.lenderOfficerA, fx.employerAdminA, fx.borrowerA]) {
      const res = await put(fx.lenderA._id, u, { settings: { maxLoanAmount: 5 } });
      expect(res.status).toBe(403);
    }
  });

  it('platform_admin can save any lender -> 200', async () => {
    const res = await put(fx.lenderB._id, fx.platformAdmin, { settings: { maxLoanAmount: 123456 } });
    expect(res.status).toBe(200);
    expect((await Company.findById(fx.lenderB._id)).settings.maxLoanAmount).toBe(123456);
  });

  it('bad types -> 400', async () => {
    const bodies = [
      { settings: { maxLoanAmount: '5000' } },
      { settings: { maxLoanAmount: 0 } },
      { settings: { maxLoanAmount: -5 } },
      { settings: { maxLoanAmount: null } },
      { settings: { allowMultipleLoans: 'yes' } },
      { settings: { allowMultipleLoans: 1 } },
      { settings: {} },
      {}
    ];
    for (const b of bodies) {
      const res = await put(fx.lenderA._id, fx.lenderAdminA, b);
      expect(res.status).toBe(400);
      expect(res.body.message).toBeTruthy();
    }
    expect((await Company.findById(fx.lenderA._id)).settings.maxLoanAmount).toBe(75000);
  });

  it('ignores unknown keys (interestRate, subscription, lendingModel)', async () => {
    const before = await Company.findById(fx.lenderA._id);
    const res = await put(fx.lenderA._id, fx.lenderAdminA, {
      settings: { maxLoanAmount: 80000, interestRate: 99, requireGuarantor: true },
      subscription: { status: 'active' },
      lendingModel: 'direct'
    });
    expect(res.status).toBe(200);
    const after = await Company.findById(fx.lenderA._id);
    expect(after.settings.maxLoanAmount).toBe(80000);
    expect(after.settings.interestRate).toBe(before.settings.interestRate);
    expect(after.settings.requireGuarantor).toBe(before.settings.requireGuarantor);
    expect(after.subscription.status).toBe(before.subscription.status);
    expect(after.lendingModel).toBe(before.lendingModel);
  });

  it('platform_admin on a non-lender company -> 400', async () => {
    const res = await put(fx.employerA._id, fx.platformAdmin, { settings: { maxLoanAmount: 5 } });
    expect(res.status).toBe(400);
  });

  it('nonexistent or malformed id -> 404', async () => {
    expect((await put(new mongoose.Types.ObjectId(), fx.platformAdmin, { settings: { maxLoanAmount: 5 } })).status).toBe(404);
    expect((await put('not-an-id', fx.platformAdmin, { settings: { maxLoanAmount: 5 } })).status).toBe(404);
  });

  it('unauthenticated -> 401', async () => {
    const res = await put(fx.lenderA._id, null, { settings: { maxLoanAmount: 5 } });
    expect(res.status).toBe(401);
  });

  it('is subject to subscription gating like other writes (suspended lender -> 402)', async () => {
    await Company.findByIdAndUpdate(fx.lenderB._id, { subscription: { status: 'suspended', suspendedAt: new Date() } });
    const res = await put(fx.lenderB._id, fx.lenderAdminB, { settings: { maxLoanAmount: 5 } });
    expect(res.status).toBe(402);
    expect(res.body.code).toBe('SUBSCRIPTION_LOCKED');
    const ok = await put(fx.lenderB._id, fx.platformAdmin, { settings: { maxLoanAmount: 5 } });
    expect(ok.status).toBe(200);
  });
});
