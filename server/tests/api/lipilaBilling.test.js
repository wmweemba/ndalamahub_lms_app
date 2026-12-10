jest.mock('../../utils/email', () => ({ sendEmail: jest.fn().mockResolvedValue({ sent: true }) }));
jest.mock('../../utils/telegram', () => ({ sendTelegramMessage: jest.fn().mockResolvedValue({ skipped: false, ok: true }) }));
jest.mock('../../utils/lipilaClient', () => ({
  ...jest.requireActual('../../utils/lipilaClient'),
  initiateCollection: jest.fn(),
  checkCollectionStatus: jest.fn()
}));

const request = require('supertest');
const mongoose = require('mongoose');
const app = require('../../app');
const Company = require('../../models/Company');
const SubscriptionPayment = require('../../models/SubscriptionPayment');
const LipilaCollectionAttempt = require('../../models/LipilaCollectionAttempt');
const { initiateCollection, checkCollectionStatus } = require('../../utils/lipilaClient');
const db = require('../helpers/db');
const { seedTwoTenants } = require('../helpers/fixtures');
const { authHeader } = require('../helpers/tokens');

const DAY = 24 * 60 * 60 * 1000;
const RAW = '260571234567';
const BASE = '/api/billing/lipila';
const ENV_KEYS = ['LIPILA_ENABLED', 'LIPILA_TEST_AMOUNT', 'LIPILA_BASE_URL'];

describe('Lipila self-serve billing routes (mobile money)', () => {
  let fx;
  let savedEnv;
  const post = async (user, body) => request(app).post(`${BASE}/initiate`).set(await authHeader(user)).send(body);
  const get = async (user, path) => request(app).get(`${BASE}${path}`).set(await authHeader(user));
  const noLeaks = (res) => {
    const s = JSON.stringify(res.body);
    expect(s).not.toContain(RAW);
    expect(s).not.toContain('failureReason');
  };

  const resetLender = async (sub = {}) => {
    await LipilaCollectionAttempt.deleteMany({});
    await SubscriptionPayment.deleteMany({});
    await Company.findByIdAndUpdate(fx.lenderA._id, {
      subscription: {
        status: 'active',
        currentPeriodEnd: new Date(Date.now() + 10 * DAY),
        billing: { amount: 300, currency: 'ZMW', interval: 'monthly', selfServeEnabled: true },
        ...sub
      }
    });
  };
  const seedAttempt = (overrides = {}) => LipilaCollectionAttempt.create({
    lenderCompany: fx.lenderA._id,
    initiatedBy: fx.lenderAdminA._id,
    paymentMethod: 'mobile_money',
    msisdn: RAW,
    amount: 300,
    interval: 'monthly',
    periodMonths: 1,
    reference: 'ndh-seed-' + new mongoose.Types.ObjectId().toString(),
    ...overrides
  });
  const backdate = (id, ms) => LipilaCollectionAttempt.collection.updateOne(
    { _id: id }, { $set: { createdAt: new Date(Date.now() - ms) } }
  );

  beforeAll(async () => {
    await db.connect();
    fx = await seedTwoTenants();
  });
  afterAll(async () => { await db.disconnect(); });

  beforeEach(async () => {
    savedEnv = {};
    ENV_KEYS.forEach((k) => { savedEnv[k] = process.env[k]; });
    process.env.LIPILA_ENABLED = 'true';
    delete process.env.LIPILA_TEST_AMOUNT;
    delete process.env.LIPILA_BASE_URL;
    jest.resetAllMocks();
    initiateCollection.mockResolvedValue({ outcome: 'pending', raw: { ok: true } });
    await resetLender();
  });
  afterEach(() => {
    ENV_KEYS.forEach((k) => {
      if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
    });
  });

  it('initiates: 201, Lipila called once with normalised msisdn and config amount', async () => {
    const res = await post(fx.lenderAdminA, { msisdn: '0571234567' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ status: 'pending', amount: 300, currency: 'ZMW', maskedMsisdn: '•••567' });
    noLeaks(res);
    expect(initiateCollection).toHaveBeenCalledTimes(1);
    expect(initiateCollection.mock.calls[0][0]).toMatchObject({ msisdn: RAW, amount: 300, currency: 'ZMW' });
    const rows = await LipilaCollectionAttempt.find({});
    expect(rows).toHaveLength(1);
    expect(rows[0].reference).toMatch(/^ndh-/);
    expect(rows[0].initiatedBy.toString()).toBe(fx.lenderAdminA._id.toString());
    expect(rows[0].payerEmail).toBe(fx.lenderAdminA.email);
  });

  it('ignores a body amount', async () => {
    const res = await post(fx.lenderAdminA, { msisdn: '0571234567', amount: 1 });
    expect(res.status).toBe(201);
    expect(initiateCollection.mock.calls[0][0].amount).toBe(300);
  });

  it.each(['lenderOfficerA', 'employerAdminA', 'borrowerA', 'platformAdmin'])('%s gets 403 on every route', async (name) => {
    const u = fx[name];
    expect((await post(u, { msisdn: '0571234567' })).status).toBe(403);
    for (const p of ['/config', '/latest', '/history', `/attempts/${new mongoose.Types.ObjectId()}`]) {
      expect((await get(u, p)).status).toBe(403);
    }
    expect(initiateCollection).not.toHaveBeenCalled();
  });

  it("404s on another lender's attempt and invalid ids", async () => {
    const other = await LipilaCollectionAttempt.create({
      lenderCompany: fx.lenderB._id, initiatedBy: fx.lenderAdminB._id, paymentMethod: 'mobile_money',
      msisdn: RAW, amount: 300, interval: 'monthly', periodMonths: 1, reference: 'ndh-other'
    });
    expect((await get(fx.lenderAdminA, `/attempts/${other._id}`)).status).toBe(404);
    expect((await get(fx.lenderAdminA, '/attempts/nope')).status).toBe(404);
  });

  it('suspended lender can use /config and /initiate (exempt) but POST /api/loans is 402', async () => {
    await resetLender({ status: 'active', currentPeriodEnd: new Date(Date.now() - 20 * DAY) });
    expect((await get(fx.lenderAdminA, '/config')).status).toBe(200);
    expect((await post(fx.lenderAdminA, { msisdn: '0571234567' })).status).toBe(201);
    const loan = await request(app).post('/api/loans').set(await authHeader(fx.lenderAdminA)).send({});
    expect(loan.status).toBe(402);
  });

  it('read_only lender can POST /initiate', async () => {
    await resetLender({ status: 'active', currentPeriodEnd: new Date(Date.now() - 10 * DAY) });
    expect((await post(fx.lenderAdminA, { msisdn: '0571234567' })).status).toBe(201);
  });

  describe('guards', () => {
    it.each([[undefined], ['false']])('LIPILA_ENABLED=%s -> 503', async (v) => {
      if (v === undefined) delete process.env.LIPILA_ENABLED; else process.env.LIPILA_ENABLED = v;
      const res = await post(fx.lenderAdminA, { msisdn: '0571234567' });
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('UNAVAILABLE');
    });
    it('card -> 400 INVALID_METHOD', async () => {
      const res = await post(fx.lenderAdminA, { msisdn: '0571234567', paymentMethod: 'card' });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_METHOD');
    });
    it('selfServeEnabled false -> 409', async () => {
      await resetLender({ billing: { amount: 300, interval: 'monthly', selfServeEnabled: false } });
      const res = await post(fx.lenderAdminA, { msisdn: '0571234567' });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('SELF_SERVE_DISABLED');
    });
    it('cancelled -> 409 CONTACT_SUPPORT', async () => {
      await resetLender({ status: 'cancelled' });
      const res = await post(fx.lenderAdminA, { msisdn: '0571234567' });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('CONTACT_SUPPORT');
    });
    it('premium-range number -> 400 INVALID_MSISDN', async () => {
      const res = await post(fx.lenderAdminA, { msisdn: '0901234567' });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_MSISDN');
    });
  });

  it('resumes the same number within 90s, rejects a different one', async () => {
    expect((await post(fx.lenderAdminA, { msisdn: '0571234567' })).status).toBe(201);
    const again = await post(fx.lenderAdminA, { msisdn: '0571234567' });
    expect(again.status).toBe(200);
    expect(again.body.data.resumed).toBe(true);
    noLeaks(again);
    const other = await post(fx.lenderAdminA, { msisdn: '0971234567' });
    expect(other.status).toBe(409);
    expect(other.body.code).toBe('ATTEMPT_IN_PROGRESS');
    expect(initiateCollection).toHaveBeenCalledTimes(1);
  });

  it('concurrent double initiate: one 201, one 409, one row', async () => {
    const h = await authHeader(fx.lenderAdminA);
    const [a, b] = await Promise.all([
      request(app).post(`${BASE}/initiate`).set(h).send({ msisdn: '0571234567' }),
      request(app).post(`${BASE}/initiate`).set(h).send({ msisdn: '0971234567' })
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await LipilaCollectionAttempt.countDocuments({})).toBe(1);
  });

  it('throttles: 5 attempts this hour for the lender -> 429', async () => {
    for (let i = 0; i < 5; i += 1) {
      const a = await seedAttempt({ status: 'failed', msisdn: '26097000000' + i });
      await backdate(a._id, 5 * 60 * 1000);
    }
    const res = await post(fx.lenderAdminA, { msisdn: '0571234567' });
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('TOO_MANY_ATTEMPTS');
    expect(initiateCollection).not.toHaveBeenCalled();
  });

  it('throttles: 3 attempts this hour for the msisdn (other lender) -> 429', async () => {
    for (let i = 0; i < 3; i += 1) {
      const a = await LipilaCollectionAttempt.create({
        lenderCompany: fx.lenderB._id, initiatedBy: fx.lenderAdminB._id, paymentMethod: 'mobile_money',
        msisdn: RAW, amount: 300, interval: 'monthly', periodMonths: 1, status: 'failed', reference: 'ndh-b-' + i
      });
      await backdate(a._id, 5 * 60 * 1000);
    }
    const res = await post(fx.lenderAdminA, { msisdn: '0571234567' });
    expect(res.status).toBe(429);
  });

  it('Lipila rejected -> 502, attempt failed, no failureReason in response', async () => {
    initiateCollection.mockResolvedValue({ outcome: 'failed', reason: 'PIN verification timeout', raw: { x: 1 } });
    const res = await post(fx.lenderAdminA, { msisdn: '0571234567' });
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('COLLECTION_REJECTED');
    expect(res.body.data.failureKind).toBe('timeout');
    noLeaks(res);
    const row = await LipilaCollectionAttempt.findOne({});
    expect(row.status).toBe('failed');
    expect(row.failureReason).toBe('PIN verification timeout');
  });

  it('ambiguous -> 201 pending', async () => {
    initiateCollection.mockResolvedValue({ outcome: 'ambiguous', reason: 'http_500', raw: null });
    const res = await post(fx.lenderAdminA, { msisdn: '0571234567' });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('pending');
    noLeaks(res);
    expect((await LipilaCollectionAttempt.findOne({})).status).toBe('pending');
  });

  it('test amount only on a lipila.dev base URL', async () => {
    process.env.LIPILA_TEST_AMOUNT = '1';
    process.env.LIPILA_BASE_URL = 'https://api.lipila.dev';
    const res = await post(fx.lenderAdminA, { msisdn: '0571234567' });
    expect(res.status).toBe(201);
    expect(initiateCollection.mock.calls[0][0].amount).toBe(1);
    expect((await LipilaCollectionAttempt.findOne({})).isTestAmount).toBe(true);

    await resetLender();
    initiateCollection.mockClear();
    process.env.LIPILA_BASE_URL = 'https://blz.lipila.io';
    const res2 = await post(fx.lenderAdminA, { msisdn: '0571234567' });
    expect(res2.status).toBe(201);
    expect(initiateCollection.mock.calls[0][0].amount).toBe(300);
    expect((await LipilaCollectionAttempt.findOne({})).isTestAmount).toBe(false);
  });

  it('/attempts/:id reconciles on read and extends the company', async () => {
    const a = await seedAttempt({ lastCheckedAt: undefined });
    await backdate(a._id, 30 * 1000);
    checkCollectionStatus.mockResolvedValue({ status: 'success', amount: 300, externalId: 'x1', identifier: 'i1', message: 'ok', raw: { amount: 300 } });
    const before = (await Company.findById(fx.lenderA._id)).subscription.currentPeriodEnd;
    const res = await get(fx.lenderAdminA, `/attempts/${a._id}`);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('success');
    noLeaks(res);
    const after = (await Company.findById(fx.lenderA._id)).subscription.currentPeriodEnd;
    expect(after.getTime()).toBeGreaterThan(before.getTime());
    expect(new Date(res.body.data.accessUntil).getTime()).toBe(after.getTime());
  });

  it('/attempts/:id reports a confirmed but unapplied success as pending, then finishes applying it', async () => {
    const a = await seedAttempt({ status: 'success', completedAt: new Date() });
    expect((await LipilaCollectionAttempt.findById(a._id)).appliedAt).toBeFalsy();
    const before = (await Company.findById(fx.lenderA._id)).subscription.currentPeriodEnd;
    const res = await get(fx.lenderAdminA, `/attempts/${a._id}`);
    expect(res.status).toBe(200);
    expect(checkCollectionStatus).not.toHaveBeenCalled();
    expect(res.body.data.status).toBe('success');
    const after = (await Company.findById(fx.lenderA._id)).subscription.currentPeriodEnd;
    expect(after.getTime()).toBeGreaterThan(before.getTime());
    expect(new Date(res.body.data.accessUntil).getTime()).toBe(after.getTime());
  });

  it('/latest reports an unapplied success as pending', async () => {
    await seedAttempt({ status: 'success', completedAt: new Date() });
    const res = await get(fx.lenderAdminA, '/latest');
    expect(res.body.data.status).toBe('pending');
  });

  it('/attempts/:id does not reconcile a fresh attempt', async () => {
    const a = await seedAttempt();
    const res = await get(fx.lenderAdminA, `/attempts/${a._id}`);
    expect(res.body.data.status).toBe('pending');
    expect(checkCollectionStatus).not.toHaveBeenCalled();
  });

  it('/latest returns the newest recent attempt or null', async () => {
    expect((await get(fx.lenderAdminA, '/latest')).body.data).toBeNull();
    await seedAttempt({ status: 'failed', failureReason: 'Insufficient balance' });
    const res = await get(fx.lenderAdminA, '/latest');
    expect(res.body.data).toMatchObject({ status: 'failed', failureKind: 'other' });
    noLeaks(res);
  });

  it('/config previews nextAccessUntil without writing', async () => {
    const before = await Company.findById(fx.lenderA._id).lean();
    const res = await get(fx.lenderAdminA, '/config');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ enabled: true, amount: 300, currency: 'ZMW', interval: 'monthly', periodMonths: 1 });
    expect(new Date(res.body.data.nextAccessUntil).getTime()).toBeGreaterThan(new Date(res.body.data.accessUntil).getTime());
    expect(res.body.data).not.toHaveProperty('cardEnabled');
    const after = await Company.findById(fx.lenderA._id).lean();
    expect(after.subscription).toEqual(before.subscription);
  });

  it('/history returns only safe fields', async () => {
    await SubscriptionPayment.create({
      lenderCompany: fx.lenderA._id, amount: 300, method: 'cash', reference: 'r1', note: 'secret note',
      periodStart: new Date(), periodEnd: new Date(Date.now() + DAY), recordedBy: fx.platformAdmin._id, flags: ['x']
    });
    const res = await get(fx.lenderAdminA, '/history');
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(Object.keys(res.body.data[0]).sort()).toEqual(['amount', 'currency', 'date', 'method', 'periodEnd', 'source']);
    const s = JSON.stringify(res.body);
    expect(s).not.toContain('recordedBy');
    expect(s).not.toContain('secret note');
  });
});
