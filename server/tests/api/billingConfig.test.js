const request = require('supertest');
const mongoose = require('mongoose');
const app = require('../../app');
const Company = require('../../models/Company');
const BillingAuditLog = require('../../models/BillingAuditLog');
const db = require('../helpers/db');
const { seedTwoTenants } = require('../helpers/fixtures');
const { authHeader } = require('../helpers/tokens');

describe('PUT /api/subscriptions/:companyId/billing-config', () => {
  let fx;
  const url = (id) => `/api/subscriptions/${id}/billing-config`;
  const put = async (id, body, user = fx.platformAdmin) =>
    request(app).put(url(id)).set(await authHeader(user)).send(body);

  beforeAll(async () => {
    await db.connect();
    fx = await seedTwoTenants();
  });
  afterAll(async () => { await db.disconnect(); });

  it('sets K300 monthly and writes one audit row', async () => {
    const res = await put(fx.lenderA._id, { amount: 300, interval: 'monthly', selfServeEnabled: true });
    expect(res.status).toBe(200);
    const c = await Company.findById(fx.lenderA._id).lean();
    expect(c.subscription.billing).toMatchObject({ amount: 300, interval: 'monthly', currency: 'ZMW', selfServeEnabled: true });
    const rows = await BillingAuditLog.find({ lenderCompany: fx.lenderA._id, action: 'subscription.billing_config_changed' });
    expect(rows).toHaveLength(1);
    expect(rows[0].source).toBe('admin');
    expect(String(rows[0].performedBy)).toBe(String(fx.platformAdmin._id));
    expect(rows[0].before.billing == null).toBe(true);
    expect(rows[0].after.billing.amount).toBe(300);
    expect(rows[0].changedFields).toContain('billing.amount');
    expect(rows[0].changedFields).not.toContain('billing.updatedAt');
  });

  it('rounds amount to 2 dp', async () => {
    const res = await put(fx.lenderA._id, { amount: 300.456, interval: 'monthly' });
    expect(res.status).toBe(200);
    const c = await Company.findById(fx.lenderA._id).lean();
    expect(c.subscription.billing.amount).toBe(300.46);
    expect(c.subscription.billing.selfServeEnabled).toBe(false);
  });

  it.each([['lenderAdminA'], ['lenderOfficerA']])('%s gets 403', async (name) => {
    const res = await put(fx.lenderA._id, { amount: 300, interval: 'monthly' }, fx[name]);
    expect(res.status).toBe(403);
  });

  it.each([
    ['invalid interval', { amount: 300, interval: 'weekly' }],
    ['missing interval', { amount: 300 }],
    ['zero', { amount: 0, interval: 'monthly' }],
    ['negative', { amount: -5, interval: 'monthly' }],
    ['string amount', { amount: '300', interval: 'monthly' }],
    ['too large', { amount: 1000001, interval: 'monthly' }],
    ['non-boolean selfServe', { amount: 300, interval: 'monthly', selfServeEnabled: 'yes' }],
    ['selfServe without amount', { interval: 'monthly', selfServeEnabled: true }],
  ])('rejects %s with 400', async (_n, body) => {
    const res = await put(fx.lenderA._id, body);
    expect(res.status).toBe(400);
    expect(res.body.message).toBeTruthy();
  });

  it('rejects a non-lender company with 400', async () => {
    const res = await put(fx.employerA._id, { amount: 300, interval: 'monthly' });
    expect(res.status).toBe(400);
  });

  it('404s for unknown and malformed ids', async () => {
    expect((await put(new mongoose.Types.ObjectId(), { amount: 300, interval: 'monthly' })).status).toBe(404);
    expect((await put('nope', { amount: 300, interval: 'monthly' })).status).toBe(404);
  });

  it('status shows billing to lender_admin only', async () => {
    await put(fx.lenderA._id, { amount: 300, interval: 'quarterly', selfServeEnabled: true });
    const admin = await request(app).get('/api/subscriptions/status').set(await authHeader(fx.lenderAdminA));
    expect(admin.body.data.billing).toEqual({ amount: 300, currency: 'ZMW', interval: 'quarterly', selfServeEnabled: true });
    for (const u of [fx.lenderOfficerA, fx.employerHrA, fx.borrowerA]) {
      const r = await request(app).get('/api/subscriptions/status').set(await authHeader(u));
      expect(r.body.data).not.toHaveProperty('billing');
    }
  });

  it('status billing is null when not configured', async () => {
    const res = await request(app).get('/api/subscriptions/status').set(await authHeader(fx.lenderAdminB));
    expect(res.status).toBe(200);
    expect(res.body.data.billing).toBeNull();
  });

  it('platform list includes billing', async () => {
    const res = await request(app).get('/api/subscriptions').set(await authHeader(fx.platformAdmin));
    const l = res.body.data.lenders.find((x) => String(x._id) === String(fx.lenderA._id));
    expect(l.subscription.billing.amount).toBe(300);
  });

  it('lender_admin cannot change billing via PUT /api/companies/:id', async () => {
    const res = await request(app).put(`/api/companies/${fx.lenderA._id}`).set(await authHeader(fx.lenderAdminA))
      .send({ description: 'x', subscription: { billing: { amount: 1, interval: 'annual' } }, 'subscription.billing.amount': 1 });
    expect(res.status).toBeLessThan(500);
    const c = await Company.findById(fx.lenderA._id).lean();
    expect(c.subscription.billing.amount).toBe(300);
    expect(c.subscription.billing.interval).toBe('quarterly');
  });
});
