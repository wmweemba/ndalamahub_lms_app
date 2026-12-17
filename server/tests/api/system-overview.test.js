const request = require('supertest');
const app = require('../../app');
const Company = require('../../models/Company');
const SubscriptionPayment = require('../../models/SubscriptionPayment');
const db = require('../helpers/db');
const { seedTwoTenants, createCompany } = require('../helpers/fixtures');
const { authHeader } = require('../helpers/tokens');

describe('GET /api/system/overview', () => {
  let fx;
  const get = async (user) => {
    const r = request(app).get('/api/system/overview');
    return user ? r.set(await authHeader(user)) : r;
  };

  beforeAll(async () => {
    await db.connect();
    fx = await seedTwoTenants();
  });
  afterAll(async () => { await db.disconnect(); });

  it('401 unauthenticated, 403 lender_admin', async () => {
    expect((await get()).status).toBe(401);
    expect((await get(fx.lenderAdminA)).status).toBe(403);
  });

  it('platform_admin gets expected keys', async () => {
    const res = await get(fx.platformAdmin);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Object.keys(res.body.data).sort()).toEqual(['health', 'lenders', 'recentBillingActivity', 'revenue', 'totals']);
    expect(res.body.data.revenue.currency).toBe('ZMW');
    expect(typeof res.body.data.health.appVersion).toBe('string');
    expect(Array.isArray(res.body.data.lenders.attention)).toBe(true);
  });

  it('counts lenders by status and excludes the platform owner company', async () => {
    // lenderA is the platform_admin's company; lenderB is a real tenant (trialing by default)
    await Company.updateOne({ _id: fx.lenderB._id }, { 'subscription.status': 'active', 'subscription.currentPeriodEnd': new Date(Date.now() + 30 * 86400000) });
    const c = await createCompany({ name: 'Lender C', type: 'lender' });
    await Company.updateOne({ _id: c._id }, { 'subscription.status': 'past_due', 'subscription.currentPeriodEnd': new Date(Date.now() - 86400000) });
    const res = await get(fx.platformAdmin);
    const l = res.body.data.lenders;
    expect(l.total).toBe(2);
    expect(l.active).toBe(1);
    expect(l.past_due).toBe(1);
    expect(l.trialing).toBe(0);
    expect(l.attention.map((a) => a.name)).toEqual(['Lender C']);
  });

  it('counts a lender with no stored subscription status as trialing (legacy records)', async () => {
    const before = (await get(fx.platformAdmin)).body.data.lenders;
    const legacy = await createCompany({ name: 'Legacy Lender', type: 'lender' });
    // Raw unset, bypassing schema defaults, to mimic a record created before subscriptions existed.
    await Company.collection.updateOne({ _id: legacy._id }, { $unset: { 'subscription.status': '', 'subscription.trialEndsAt': '' } });
    const after = (await get(fx.platformAdmin)).body.data.lenders;
    expect(after.total).toBe(before.total + 1);
    expect(after.trialing).toBe(before.trialing + 1);
    const buckets = ['trialing', 'active', 'past_due', 'read_only', 'suspended', 'cancelled'];
    expect(buckets.reduce((n, k) => n + after[k], 0)).toBe(after.total);
    await Company.deleteOne({ _id: legacy._id });
  });

  it('normalises MRR and counts only this month payments', async () => {
    await Company.updateOne({ _id: fx.lenderB._id }, { 'subscription.billing': { amount: 300, interval: 'monthly' } });
    const c = await Company.findOne({ name: 'Lender C' });
    await Company.updateOne({ _id: c._id }, { 'subscription.billing': { amount: 900, interval: 'quarterly' } });
    // owner company billing must be ignored
    await Company.updateOne({ _id: fx.lenderA._id }, { 'subscription.billing': { amount: 5000, interval: 'monthly' } });

    const base = { currency: 'ZMW', method: 'cash', periodStart: new Date(), periodEnd: new Date(), recordedBy: fx.platformAdmin._id };
    await SubscriptionPayment.create({ ...base, lenderCompany: fx.lenderB._id, amount: 300 });
    await SubscriptionPayment.create({ ...base, lenderCompany: fx.lenderA._id, amount: 777 });
    const old = await SubscriptionPayment.create({ ...base, lenderCompany: c._id, amount: 900 });
    await SubscriptionPayment.collection.updateOne({ _id: old._id }, { $set: { createdAt: new Date(Date.now() - 70 * 86400000) } });

    const res = await get(fx.platformAdmin);
    expect(res.body.data.revenue.mrr).toBe(600);
    expect(res.body.data.revenue.paymentsThisMonth).toEqual({ count: 1, total: 300 });
  });

  it('integrations are booleans and no env values leak', async () => {
    const keys = ['RESEND_API_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'LIPILA_API_KEY', 'LIPILA_BASE_URL'];
    const saved = {};
    keys.forEach((k) => { saved[k] = process.env[k]; process.env[k] = 'sk_test_SENTINEL'; });
    try {
      const res = await get(fx.platformAdmin);
      const i = res.body.data.health.integrations;
      Object.values(i).forEach((v) => expect(typeof v).toBe('boolean'));
      expect(i.email).toBe(true);
      expect(i.lipilaConfigured).toBe(true);
      expect(JSON.stringify(res.body)).not.toContain('sk_test_SENTINEL');
    } finally {
      keys.forEach((k) => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });
    }
  });

  it('removed placeholder settings route is 404', async () => {
    const res = await request(app).get('/api/system/settings').set(await authHeader(fx.platformAdmin));
    expect(res.status).toBe(404);
  });
});
