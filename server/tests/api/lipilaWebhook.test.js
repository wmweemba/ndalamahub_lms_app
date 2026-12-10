jest.mock('../../utils/email', () => ({ sendEmail: jest.fn().mockResolvedValue({ sent: true }) }));
jest.mock('../../utils/telegram', () => ({ sendTelegramMessage: jest.fn().mockResolvedValue({ skipped: false, ok: true }) }));
jest.mock('../../utils/lipilaClient', () => ({
  ...jest.requireActual('../../utils/lipilaClient'),
  checkCollectionStatus: jest.fn()
}));

const crypto = require('crypto');
const request = require('supertest');
const mongoose = require('mongoose');
const app = require('../../app');
const Company = require('../../models/Company');
const SubscriptionPayment = require('../../models/SubscriptionPayment');
const LipilaCollectionAttempt = require('../../models/LipilaCollectionAttempt');
const BillingAuditLog = require('../../models/BillingAuditLog');
const { checkCollectionStatus } = require('../../utils/lipilaClient');
const { addMonthsClamped } = require('../../utils/subscriptionBilling');
const db = require('../helpers/db');
const { createCompany, createUser, PASSWORD } = require('../helpers/fixtures');

const DAY = 24 * 60 * 60 * 1000;
const URL = '/api/webhooks/lipila/subscriptions';
const SECRET_BYTES = crypto.randomBytes(24);
const SECRET = `whsec_${SECRET_BYTES.toString('base64')}`;

const sign = (rawBody, { id = 'msg_1', timestamp = Math.floor(Date.now() / 1000) } = {}) => {
  const mac = crypto.createHmac('sha256', SECRET_BYTES).update(`${id}.${timestamp}.${rawBody}`).digest('base64');
  return { 'webhook-id': id, 'webhook-timestamp': String(timestamp), 'webhook-signature': `v1,${mac}` };
};
const post = (payload, headerOpts, { raw } = {}) => {
  const body = raw !== undefined ? raw : JSON.stringify(payload);
  return request(app).post(URL).set('Content-Type', 'application/json').set(sign(body, headerOpts)).send(body);
};

let seq = 0;
const makeAttempt = async (overrides = {}) => {
  seq += 1;
  const co = await createCompany({
    name: `Webhook Lender ${seq}`,
    type: 'lender',
    subscription: { status: 'active', currentPeriodEnd: new Date(Date.now() + 10 * DAY) }
  });
  const attempt = await LipilaCollectionAttempt.create({
    lenderCompany: co._id,
    initiatedBy: new mongoose.Types.ObjectId(),
    payerEmail: 'admin@example.test',
    paymentMethod: 'mobile_money',
    msisdn: '260971234567',
    amount: 300,
    interval: 'monthly',
    periodMonths: 1,
    reference: `NH-WH-${seq}`,
    ...overrides
  });
  return { co, attempt };
};
const payloadFor = (attempt, status, extra = {}) => ({
  type: 'Collection', referenceId: attempt.reference, status, amount: 300, currency: 'ZMW', ...extra
});
const confirmedSuccess = { status: 'success', amount: 300, currency: 'ZMW', externalId: 'ext-1', identifier: 'id-1', message: 'ok', raw: { status: 'Successful', amount: 300 } };

describe('Lipila subscription webhook (U7)', () => {
  const prevSecret = process.env.LIPILA_WEBHOOK_SECRET;
  beforeAll(async () => {
    process.env.LIPILA_WEBHOOK_SECRET = SECRET;
    await db.connect();
    await SubscriptionPayment.init();
  });
  afterAll(async () => {
    if (prevSecret === undefined) delete process.env.LIPILA_WEBHOOK_SECRET; else process.env.LIPILA_WEBHOOK_SECRET = prevSecret;
    await db.disconnect();
  });
  beforeEach(() => { jest.clearAllMocks(); });

  it('valid signed success (confirmed) extends once and sets no cookie', async () => {
    const { co, attempt } = await makeAttempt();
    const oldEnd = co.subscription.currentPeriodEnd;
    checkCollectionStatus.mockResolvedValue(confirmedSuccess);
    const res = await post(payloadFor(attempt, 'Successful'));
    expect(res.status).toBe(200);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(checkCollectionStatus).toHaveBeenCalledWith({ reference: attempt.reference });
    const fresh = await Company.findById(co._id).lean();
    expect(fresh.subscription.currentPeriodEnd.getTime()).toBe(addMonthsClamped(oldEnd, 1).getTime());
    expect((await LipilaCollectionAttempt.findById(attempt._id)).status).toBe('success');
  });

  it('same webhook replayed 3 times extends once', async () => {
    const { co, attempt } = await makeAttempt();
    const oldEnd = co.subscription.currentPeriodEnd;
    checkCollectionStatus.mockResolvedValue(confirmedSuccess);
    for (let i = 0; i < 3; i += 1) {
      const res = await post(payloadFor(attempt, 'Successful'));
      expect(res.status).toBe(200);
    }
    expect(await SubscriptionPayment.countDocuments({ lenderCompany: co._id })).toBe(1);
    expect(await BillingAuditLog.countDocuments({ lenderCompany: co._id })).toBe(1);
    const fresh = await Company.findById(co._id).lean();
    expect(fresh.subscription.currentPeriodEnd.getTime()).toBe(addMonthsClamped(oldEnd, 1).getTime());
  });

  it('bad signature returns 401 and changes nothing', async () => {
    const { co, attempt } = await makeAttempt();
    const body = JSON.stringify(payloadFor(attempt, 'Successful'));
    const headers = sign(body);
    headers['webhook-signature'] = `v1,${crypto.randomBytes(32).toString('base64')}`;
    const res = await request(app).post(URL).set('Content-Type', 'application/json').set(headers).send(body);
    expect(res.status).toBe(401);
    expect(checkCollectionStatus).not.toHaveBeenCalled();
    expect(await SubscriptionPayment.countDocuments({ lenderCompany: co._id })).toBe(0);
  });

  it('missing signature headers return 401', async () => {
    const { attempt } = await makeAttempt();
    const res = await request(app).post(URL).set('Content-Type', 'application/json').send(JSON.stringify(payloadFor(attempt, 'Successful')));
    expect(res.status).toBe(401);
  });

  it('stale timestamp (over 300 s) returns 401', async () => {
    const { attempt } = await makeAttempt();
    const res = await post(payloadFor(attempt, 'Successful'), { timestamp: Math.floor(Date.now() / 1000) - 400 });
    expect(res.status).toBe(401);
    expect(checkCollectionStatus).not.toHaveBeenCalled();
  });

  it('signed but invalid JSON returns 400', async () => {
    const res = await post(null, undefined, { raw: '{not json' });
    expect(res.status).toBe(400);
  });

  it('success that check-status reports pending returns 503 with no extension', async () => {
    const { co, attempt } = await makeAttempt();
    checkCollectionStatus.mockResolvedValue({ status: 'pending', raw: {} });
    const res = await post(payloadFor(attempt, 'Successful'));
    expect(res.status).toBe(503);
    expect(await SubscriptionPayment.countDocuments({ lenderCompany: co._id })).toBe(0);
    expect((await LipilaCollectionAttempt.findById(attempt._id)).status).toBe('pending');
  });

  it('success that check-status cannot determine returns 503', async () => {
    const { co, attempt } = await makeAttempt();
    checkCollectionStatus.mockResolvedValue({ status: 'unknown', raw: null });
    const res = await post(payloadFor(attempt, 'Successful'));
    expect(res.status).toBe(503);
    expect(await SubscriptionPayment.countDocuments({ lenderCompany: co._id })).toBe(0);
  });

  it('success whose confirmation is failed marks the attempt failed', async () => {
    const { co, attempt } = await makeAttempt();
    checkCollectionStatus.mockResolvedValue({ status: 'failed', message: 'declined', raw: {} });
    const res = await post(payloadFor(attempt, 'Successful'));
    expect(res.status).toBe(200);
    expect((await LipilaCollectionAttempt.findById(attempt._id)).status).toBe('failed');
    expect(await SubscriptionPayment.countDocuments({ lenderCompany: co._id })).toBe(0);
  });

  it('failed payload marks the attempt failed without calling check-status', async () => {
    const { co, attempt } = await makeAttempt();
    const res = await post(payloadFor(attempt, 'Failed', { message: 'Insufficient balance' }));
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toMatch(/Insufficient|2609/);
    expect(checkCollectionStatus).not.toHaveBeenCalled();
    expect((await LipilaCollectionAttempt.findById(attempt._id)).status).toBe('failed');
    expect(await SubscriptionPayment.countDocuments({ lenderCompany: co._id })).toBe(0);
  });

  it('pending payload is a 200 no-op', async () => {
    const { attempt } = await makeAttempt();
    const res = await post(payloadFor(attempt, 'Pending'));
    expect(res.status).toBe(200);
    expect(checkCollectionStatus).not.toHaveBeenCalled();
    expect((await LipilaCollectionAttempt.findById(attempt._id)).status).toBe('pending');
  });

  it('unknown reference returns 200', async () => {
    const res = await post({ type: 'Collection', referenceId: 'NH-NOPE-1', status: 'Successful' });
    expect(res.status).toBe(200);
    expect(checkCollectionStatus).not.toHaveBeenCalled();
  });

  it('non-Collection type returns 200 and is ignored', async () => {
    const { attempt } = await makeAttempt();
    const res = await post({ ...payloadFor(attempt, 'Successful'), type: 'Disbursement' });
    expect(res.status).toBe(200);
    expect(checkCollectionStatus).not.toHaveBeenCalled();
    expect((await LipilaCollectionAttempt.findById(attempt._id)).status).toBe('pending');
  });

  it('resolver/provider errors return 500, not 200', async () => {
    const { attempt } = await makeAttempt();
    checkCollectionStatus.mockRejectedValue(new Error('boom'));
    const res = await post(payloadFor(attempt, 'Successful'));
    expect(res.status).toBe(500);
  });

  it('body-parser ordering: JSON routes still parse their body', async () => {
    const company = await createCompany({ name: 'Webhook Parser Lender', type: 'lender' });
    await createUser({ username: 'webhookparseruser', role: 'lender_admin', company: company._id });
    const res = await request(app).post('/api/auth/login').send({ username: 'webhookparseruser', password: PASSWORD });
    expect(res.status).toBe(200);
  });
});
