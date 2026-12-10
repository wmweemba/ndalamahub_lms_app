jest.mock('../../utils/email', () => ({ sendEmail: jest.fn().mockResolvedValue({ sent: true }) }));
jest.mock('../../utils/telegram', () => ({ sendTelegramMessage: jest.fn().mockResolvedValue({ skipped: false, ok: true }) }));
jest.mock('../../utils/lipilaClient', () => ({
  ...jest.requireActual('../../utils/lipilaClient'),
  checkCollectionStatus: jest.fn()
}));

const mongoose = require('mongoose');
const Company = require('../../models/Company');
const SubscriptionPayment = require('../../models/SubscriptionPayment');
const LipilaCollectionAttempt = require('../../models/LipilaCollectionAttempt');
const { checkCollectionStatus } = require('../../utils/lipilaClient');
const { addMonthsClamped } = require('../../utils/subscriptionBilling');
const reconcileLipilaAttempts = require('../../jobs/reconcileLipilaAttempts');
const db = require('../helpers/db');
const { createCompany } = require('../helpers/fixtures');

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const flush = () => new Promise((r) => setImmediate(r));
const agoMs = (ms) => new Date(Date.now() - ms);

let seq = 0;
const makeLender = (subscription) => {
  seq += 1;
  return createCompany({ name: `Sweep Lender ${seq}`, type: 'lender', subscription });
};
// Timestamps are managed by mongoose, so age an attempt through the raw collection.
const makeAttempt = async (company, { createdAgo = 0, completedAgo, ...overrides } = {}) => {
  seq += 1;
  const doc = await LipilaCollectionAttempt.create({
    lenderCompany: company._id,
    initiatedBy: new mongoose.Types.ObjectId(),
    payerEmail: 'admin@example.test',
    paymentMethod: 'mobile_money',
    msisdn: seq % 2 ? '260971234567' : '260571234567',
    amount: 300,
    interval: 'monthly',
    periodMonths: 1,
    reference: `NH-SWEEP-${seq}`,
    ...overrides
  });
  const set = { createdAt: agoMs(createdAgo), updatedAt: agoMs(completedAgo !== undefined ? completedAgo : createdAgo) };
  if (completedAgo !== undefined) set.completedAt = agoMs(completedAgo);
  await LipilaCollectionAttempt.collection.updateOne({ _id: doc._id }, { $set: set });
  return doc;
};
const fresh = (a) => LipilaCollectionAttempt.findById(a._id);
const ledgerCount = (co) => SubscriptionPayment.countDocuments({ lenderCompany: co._id });

describe('Lipila reconcile sweep (U8)', () => {
  beforeAll(async () => { await db.connect(); await SubscriptionPayment.init(); });
  afterAll(async () => { await db.disconnect(); });
  beforeEach(async () => {
    jest.clearAllMocks();
    checkCollectionStatus.mockReset();
    await LipilaCollectionAttempt.deleteMany({});
    process.env.LIPILA_API_KEY = 'test-key';
    process.env.LIPILA_BASE_URL = 'https://lipila.example.test';
  });
  afterEach(() => {
    delete process.env.LIPILA_API_KEY;
    delete process.env.LIPILA_BASE_URL;
  });

  it('applies an unapplied success older than 2 min exactly once', async () => {
    const oldEnd = new Date(Date.now() + 10 * DAY);
    const co = await makeLender({ status: 'active', currentPeriodEnd: oldEnd });
    const at = await makeAttempt(co, { status: 'success', createdAgo: 10 * MIN, completedAgo: 3 * MIN });

    const r1 = await reconcileLipilaAttempts();
    const r2 = await reconcileLipilaAttempts();
    await flush();

    expect(r1.applied).toBe(1);
    expect(r2.applied).toBe(0);
    expect(r1.errors).toBe(0);
    expect(await ledgerCount(co)).toBe(1);
    const s = (await Company.findById(co._id).lean()).subscription;
    expect(s.currentPeriodEnd.getTime()).toBe(addMonthsClamped(oldEnd, 1).getTime());
    expect((await fresh(at)).appliedAt).toBeTruthy();
    expect(checkCollectionStatus).not.toHaveBeenCalled();
  });

  it('applies a success even when the Lipila API is not configured', async () => {
    delete process.env.LIPILA_API_KEY;
    delete process.env.LIPILA_BASE_URL;
    const co = await makeLender({ status: 'active', currentPeriodEnd: new Date(Date.now() + 5 * DAY) });
    await makeAttempt(co, { status: 'success', createdAgo: 10 * MIN, completedAgo: 5 * MIN });
    const r = await reconcileLipilaAttempts();
    await flush();
    expect(r.applied).toBe(1);
  });

  it('skips pending checks when the Lipila API is not configured', async () => {
    delete process.env.LIPILA_API_KEY;
    const co = await makeLender({ status: 'active', currentPeriodEnd: new Date(Date.now() + 5 * DAY) });
    const at = await makeAttempt(co, { createdAgo: 40 * MIN });
    const r = await reconcileLipilaAttempts();
    expect(r).toEqual({ applied: 0, resolvedSuccess: 0, resolvedFailed: 0, stillPending: 0, errors: 0 });
    expect(checkCollectionStatus).not.toHaveBeenCalled();
    expect((await fresh(at)).status).toBe('pending');
  });

  it('leaves a success younger than 2 min alone', async () => {
    const co = await makeLender({ status: 'active', currentPeriodEnd: new Date(Date.now() + 10 * DAY) });
    const at = await makeAttempt(co, { status: 'success', createdAgo: 3 * MIN, completedAgo: 30 * 1000 });
    const r = await reconcileLipilaAttempts();
    expect(r.applied).toBe(0);
    expect(await ledgerCount(co)).toBe(0);
    expect((await fresh(at)).appliedAt).toBeFalsy();
  });

  it('leaves a fresh pending (under 5 min) alone and does not call check-status', async () => {
    const co = await makeLender({ status: 'active', currentPeriodEnd: new Date(Date.now() + 10 * DAY) });
    const at = await makeAttempt(co, { createdAgo: 2 * MIN });
    const r = await reconcileLipilaAttempts();
    expect(checkCollectionStatus).not.toHaveBeenCalled();
    expect(r.stillPending).toBe(0);
    expect((await fresh(at)).status).toBe('pending');
  });

  it('leaves a pending checked less than 5 min ago alone', async () => {
    const co = await makeLender({ status: 'active', currentPeriodEnd: new Date(Date.now() + 10 * DAY) });
    const at = await makeAttempt(co, { createdAgo: 20 * MIN, lastCheckedAt: agoMs(1 * MIN) });
    await reconcileLipilaAttempts();
    expect(checkCollectionStatus).not.toHaveBeenCalled();
    expect((await fresh(at)).status).toBe('pending');
  });

  it('counts a still-pending attempt and stamps lastCheckedAt', async () => {
    const co = await makeLender({ status: 'active', currentPeriodEnd: new Date(Date.now() + 10 * DAY) });
    const at = await makeAttempt(co, { createdAgo: 10 * MIN });
    checkCollectionStatus.mockResolvedValueOnce({ status: 'pending', raw: { status: 'Pending' } });
    const r = await reconcileLipilaAttempts();
    expect(r.stillPending).toBe(1);
    expect((await fresh(at)).lastCheckedAt).toBeTruthy();
  });

  it('applies an old pending that check-status reports success', async () => {
    const oldEnd = new Date(Date.now() + 10 * DAY);
    const co = await makeLender({ status: 'active', currentPeriodEnd: oldEnd });
    const at = await makeAttempt(co, { createdAgo: 10 * MIN });
    checkCollectionStatus.mockResolvedValueOnce({
      status: 'success', amount: 300, externalId: 'ext-1', identifier: 'id-1', message: 'Successful', raw: { status: 'Successful' }
    });
    const r = await reconcileLipilaAttempts();
    await flush();
    expect(r.resolvedSuccess).toBe(1);
    expect(r.applied).toBe(1);
    expect((await fresh(at)).status).toBe('success');
    expect(await ledgerCount(co)).toBe(1);
    const s = (await Company.findById(co._id).lean()).subscription;
    expect(s.currentPeriodEnd.getTime()).toBe(addMonthsClamped(oldEnd, 1).getTime());
  });

  it('marks an old pending failed when check-status reports failed', async () => {
    const co = await makeLender({ status: 'active', currentPeriodEnd: new Date(Date.now() + 10 * DAY) });
    const at = await makeAttempt(co, { createdAgo: 10 * MIN });
    checkCollectionStatus.mockResolvedValueOnce({ status: 'failed', message: 'Insufficient balance', raw: { status: 'Failed' } });
    const r = await reconcileLipilaAttempts();
    expect(r.resolvedFailed).toBe(1);
    expect((await fresh(at)).status).toBe('failed');
    expect(await ledgerCount(co)).toBe(0);
  });

  it('keeps a pending older than 30 min pending when Lipila cannot be reached (unknown)', async () => {
    const co = await makeLender({ status: 'active', currentPeriodEnd: new Date(Date.now() + 10 * DAY) });
    const at = await makeAttempt(co, { createdAgo: 45 * MIN });
    checkCollectionStatus.mockResolvedValueOnce({ status: 'unknown', raw: null });
    const r = await reconcileLipilaAttempts();
    expect(r.stillPending).toBe(1);
    expect(r.resolvedFailed).toBe(0);
    expect((await fresh(at)).status).toBe('pending');
  });

  it('marks a pending older than 30 min failed when check-status reports not_found', async () => {
    const co = await makeLender({ status: 'active', currentPeriodEnd: new Date(Date.now() + 10 * DAY) });
    const at = await makeAttempt(co, { createdAgo: 31 * MIN });
    checkCollectionStatus.mockResolvedValueOnce({ status: 'not_found', raw: null });
    const r = await reconcileLipilaAttempts();
    expect(r.resolvedFailed).toBe(1);
    const f = await fresh(at);
    expect(f.status).toBe('failed');
    expect(f.failureReason).toBe('not_found_at_provider');
  });

  it('keeps a pending younger than 30 min pending when check-status reports unknown', async () => {
    const co = await makeLender({ status: 'active', currentPeriodEnd: new Date(Date.now() + 10 * DAY) });
    const at = await makeAttempt(co, { createdAgo: 10 * MIN });
    checkCollectionStatus.mockResolvedValueOnce({ status: 'unknown', raw: null });
    const r = await reconcileLipilaAttempts();
    expect(r.stillPending).toBe(1);
    expect((await fresh(at)).status).toBe('pending');
  });

  it('one attempt throwing does not stop the others', async () => {
    const co = await makeLender({ status: 'active', currentPeriodEnd: new Date(Date.now() + 10 * DAY) });
    const a1 = await makeAttempt(co, { createdAgo: 12 * MIN });
    const a2 = await makeAttempt(co, { createdAgo: 11 * MIN });
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    checkCollectionStatus.mockImplementation(async ({ reference }) => {
      if (reference === a1.reference) throw new Error('boom');
      return { status: 'failed', message: 'declined', raw: { status: 'Failed' } };
    });
    const r = await reconcileLipilaAttempts();
    errSpy.mockRestore();
    checkCollectionStatus.mockReset();
    expect(r.errors).toBe(1);
    expect(r.resolvedFailed).toBe(1);
    expect((await fresh(a1)).status).toBe('pending');
    expect((await fresh(a2)).status).toBe('failed');
  });
});
