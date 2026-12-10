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
const BillingAuditLog = require('../../models/BillingAuditLog');
const { sendEmail } = require('../../utils/email');
const { sendTelegramMessage } = require('../../utils/telegram');
const { checkCollectionStatus } = require('../../utils/lipilaClient');
const { resolveAttempt, applySuccessfulAttempt, reconcileAttempt } = require('../../utils/subscriptionCollection');
const { addMonthsClamped } = require('../../utils/subscriptionBilling');
const db = require('../helpers/db');
const { createCompany } = require('../helpers/fixtures');

const DAY = 24 * 60 * 60 * 1000;
const daysFromNow = (n) => new Date(Date.now() + n * DAY);
const flush = () => new Promise((r) => setImmediate(r));
const MSISDN = '260971234567';

let seq = 0;
const makeLender = async (subscription) => {
  seq += 1;
  return createCompany({ name: `Test Lender ${seq}`, type: 'lender', subscription });
};
const makeAttempt = (company, overrides = {}) => {
  seq += 1;
  return LipilaCollectionAttempt.create({
    lenderCompany: company._id,
    initiatedBy: new mongoose.Types.ObjectId(),
    payerEmail: 'admin@example.com',
    paymentMethod: 'mobile_money',
    msisdn: MSISDN,
    amount: 300,
    interval: 'monthly',
    periodMonths: 1,
    reference: `NH-TEST-${seq}`,
    ...overrides
  });
};
const sub = async (company) => (await Company.findById(company._id).lean()).subscription;
const success = (attempt, extra = {}) => resolveAttempt(attempt._id, {
  status: 'success', amount: 300, externalId: 'ext-1', identifier: 'id-1', message: 'ok', raw: { status: 'Successful' }, ...extra
});
const near = (a, b, ms = 5000) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) < ms;

describe('Lipila subscription collection resolver (U5)', () => {
  beforeAll(async () => { await db.connect(); await SubscriptionPayment.init(); });
  afterAll(async () => { await db.disconnect(); });
  beforeEach(async () => {
    jest.clearAllMocks();
    delete process.env.OWNER_ALERT_EMAIL;
  });

  it('1. success extends exactly once across repeated resolves', async () => {
    process.env.OWNER_ALERT_EMAIL = 'owner@example.com';
    const oldEnd = daysFromNow(10);
    const co = await makeLender({ status: 'active', currentPeriodEnd: oldEnd });
    const at = await makeAttempt(co);
    const r1 = await success(at);
    const r2 = await success(at);
    const r3 = await success(at);
    await flush();
    expect(r1.outcome).toBe('applied');
    expect(r2.outcome).toBe('already_applied');
    expect(r3.outcome).toBe('already_applied');
    expect(await SubscriptionPayment.countDocuments({ lenderCompany: co._id })).toBe(1);
    const s = await sub(co);
    expect(s.currentPeriodEnd.getTime()).toBe(addMonthsClamped(oldEnd, 1).getTime());
    const audits = await BillingAuditLog.find({ lenderCompany: co._id });
    expect(audits).toHaveLength(1);
    expect(audits[0].source).toBe('lipila');
    expect(audits[0].action).toBe('subscription.payment_recorded');
    expect(audits[0].performedBy).toBeNull();
    expect(sendTelegramMessage).toHaveBeenCalledTimes(1);
    // owner email + payer receipt, once each
    expect(sendEmail).toHaveBeenCalledTimes(2);
    const fresh = await LipilaCollectionAttempt.findById(at._id);
    expect(fresh.appliedAt).toBeTruthy();
    expect(fresh.periodEndAfter.getTime()).toBe(s.currentPeriodEnd.getTime());
  });

  it('2. success after failed extends and flags late success', async () => {
    const co = await makeLender({ status: 'active', currentPeriodEnd: daysFromNow(10) });
    const at = await makeAttempt(co);
    await resolveAttempt(at._id, { status: 'failed', message: 'timeout' });
    const r = await success(at);
    expect(r.outcome).toBe('applied');
    const fresh = await LipilaCollectionAttempt.findById(at._id);
    expect(fresh.wasLateSuccess).toBe(true);
    const row = await SubscriptionPayment.findOne({ lenderCompany: co._id });
    expect(row.flags).toContain('late_success');
  });

  it('3. amount mismatch extends, flags and records the reported amount', async () => {
    const co = await makeLender({ status: 'active', currentPeriodEnd: daysFromNow(10) });
    const at = await makeAttempt(co);
    await success(at, { amount: 250 });
    const fresh = await LipilaCollectionAttempt.findById(at._id);
    expect(fresh.amountMismatch).toBe(true);
    const row = await SubscriptionPayment.findOne({ lenderCompany: co._id });
    expect(row.flags).toContain('amount_mismatch');
    expect(row.amount).toBe(250);
    expect(row.source).toBe('lipila');
    expect(String(row.lipilaAttempt)).toBe(String(at._id));
  });

  it('4. crash after step 2 (ledger row exists, company untouched) completes once', async () => {
    const oldEnd = daysFromNow(10);
    const co = await makeLender({ status: 'active', currentPeriodEnd: oldEnd });
    const at = await makeAttempt(co, { status: 'success', rawResponse: { amount: 300 } });
    await SubscriptionPayment.create({
      lenderCompany: co._id, amount: 300, method: 'mobile_money', reference: at.reference, periodMonths: 1,
      previousStatus: 'active', previousPeriodEnd: oldEnd, periodStart: oldEnd, periodEnd: addMonthsClamped(oldEnd, 1),
      source: 'lipila', lipilaAttempt: at._id, flags: []
    });
    const r1 = await applySuccessfulAttempt(at._id);
    const r2 = await applySuccessfulAttempt(at._id);
    expect(r1.outcome).toBe('applied');
    expect(r2.outcome).toBe('already_applied');
    expect((await sub(co)).currentPeriodEnd.getTime()).toBe(addMonthsClamped(oldEnd, 1).getTime());
    expect(await SubscriptionPayment.countDocuments({ lenderCompany: co._id })).toBe(1);
    expect(await BillingAuditLog.countDocuments({ lenderCompany: co._id })).toBe(1);
  });

  it('5. crash after step 3 (company already extended) completes without extending again', async () => {
    const oldEnd = daysFromNow(10);
    const newEnd = addMonthsClamped(oldEnd, 1);
    const co = await makeLender({ status: 'active', currentPeriodEnd: newEnd });
    const at = await makeAttempt(co, { status: 'success' });
    await SubscriptionPayment.create({
      lenderCompany: co._id, amount: 300, method: 'mobile_money', reference: at.reference, periodMonths: 1,
      previousStatus: 'active', previousPeriodEnd: oldEnd, periodStart: oldEnd, periodEnd: newEnd,
      source: 'lipila', lipilaAttempt: at._id, flags: []
    });
    const r = await applySuccessfulAttempt(at._id);
    expect(r.outcome).toBe('applied');
    expect((await sub(co)).currentPeriodEnd.getTime()).toBe(newEnd.getTime());
    expect(await BillingAuditLog.countDocuments({ lenderCompany: co._id })).toBe(1);
    expect((await applySuccessfulAttempt(at._id)).outcome).toBe('already_applied');
    expect(await BillingAuditLog.countDocuments({ lenderCompany: co._id })).toBe(1);
  });

  it('5b. crash after step 3, then a manual payment moved the date: re-run does not extend again', async () => {
    const P = daysFromNow(10);
    const lipilaEnd = addMonthsClamped(P, 1);
    const manualEnd = addMonthsClamped(lipilaEnd, 1);
    const co = await makeLender({ status: 'active', currentPeriodEnd: manualEnd });
    const at = await makeAttempt(co, { status: 'success' });
    const row = await SubscriptionPayment.create({
      lenderCompany: co._id, amount: 300, method: 'mobile_money', reference: at.reference, periodMonths: 1,
      previousStatus: 'active', previousPeriodEnd: P, periodStart: P, periodEnd: lipilaEnd,
      source: 'lipila', lipilaAttempt: at._id, flags: []
    });
    await SubscriptionPayment.create({
      lenderCompany: co._id, amount: 500, method: 'cash', reference: 'MANUAL-5B', periodMonths: 1,
      previousStatus: 'active', previousPeriodEnd: lipilaEnd, periodStart: lipilaEnd, periodEnd: manualEnd,
      source: 'manual', recordedBy: new mongoose.Types.ObjectId()
    });
    const r = await applySuccessfulAttempt(at._id);
    expect(r.outcome).toBe('applied');
    expect((await sub(co)).currentPeriodEnd.getTime()).toBe(manualEnd.getTime());
    const fresh = await SubscriptionPayment.findById(row._id);
    expect(fresh.previousPeriodEnd.getTime()).toBe(P.getTime());
    expect(fresh.periodEnd.getTime()).toBe(lipilaEnd.getTime());
    expect(await BillingAuditLog.countDocuments({ lenderCompany: co._id, source: 'lipila' })).toBe(1);
  });

  it('5c. same, evidenced only by an audit row', async () => {
    const P = daysFromNow(10);
    const lipilaEnd = addMonthsClamped(P, 1);
    const adjustedEnd = addMonthsClamped(lipilaEnd, 2);
    const co = await makeLender({ status: 'active', currentPeriodEnd: adjustedEnd });
    const at = await makeAttempt(co, { status: 'success' });
    await SubscriptionPayment.create({
      lenderCompany: co._id, amount: 300, method: 'mobile_money', reference: at.reference, periodMonths: 1,
      previousStatus: 'active', previousPeriodEnd: P, periodStart: P, periodEnd: lipilaEnd,
      source: 'lipila', lipilaAttempt: at._id, flags: []
    });
    await BillingAuditLog.create({
      lenderCompany: co._id, action: 'subscription.adjusted', source: 'admin',
      before: { status: 'active', currentPeriodEnd: lipilaEnd }, after: { status: 'active', currentPeriodEnd: adjustedEnd },
      changedFields: ['currentPeriodEnd']
    });
    expect((await applySuccessfulAttempt(at._id)).outcome).toBe('applied');
    expect((await sub(co)).currentPeriodEnd.getTime()).toBe(adjustedEnd.getTime());
  });

  it('6. concurrent manual payment between steps 2 and 3 recomputes from the new date', async () => {
    const staleEnd = daysFromNow(10);
    const manualEnd = daysFromNow(40);
    const co = await makeLender({ status: 'active', currentPeriodEnd: manualEnd });
    const at = await makeAttempt(co, { status: 'success' });
    await SubscriptionPayment.create({
      lenderCompany: co._id, amount: 300, method: 'mobile_money', reference: at.reference, periodMonths: 1,
      previousStatus: 'active', previousPeriodEnd: staleEnd, periodStart: staleEnd, periodEnd: addMonthsClamped(staleEnd, 1),
      source: 'lipila', lipilaAttempt: at._id, flags: []
    });
    const r = await applySuccessfulAttempt(at._id);
    expect(r.outcome).toBe('applied');
    const expected = addMonthsClamped(manualEnd, 1);
    expect((await sub(co)).currentPeriodEnd.getTime()).toBe(expected.getTime());
    const row = await SubscriptionPayment.findOne({ lenderCompany: co._id });
    expect(row.previousPeriodEnd.getTime()).toBe(manualEnd.getTime());
    expect(row.periodStart.getTime()).toBe(manualEnd.getTime());
    expect(row.periodEnd.getTime()).toBe(expected.getTime());
    expect(await SubscriptionPayment.countDocuments({ lenderCompany: co._id })).toBe(1);
  });

  it('6b. a manual payment landing on the same end date is not mistaken for this one', async () => {
    const P = daysFromNow(10);
    const E = addMonthsClamped(P, 1);
    const co = await makeLender({ status: 'active', currentPeriodEnd: E });
    const at = await makeAttempt(co, { status: 'success' });
    const row = await SubscriptionPayment.create({
      lenderCompany: co._id, amount: 300, method: 'mobile_money', reference: at.reference, periodMonths: 1,
      previousStatus: 'active', previousPeriodEnd: P, periodStart: P, periodEnd: E,
      source: 'lipila', lipilaAttempt: at._id, flags: []
    });
    await SubscriptionPayment.create({
      lenderCompany: co._id, amount: 300, method: 'cash', reference: 'MANUAL-6B', periodMonths: 1,
      previousStatus: 'active', previousPeriodEnd: P, periodStart: P, periodEnd: E,
      source: 'manual', recordedBy: new mongoose.Types.ObjectId()
    });
    expect((await applySuccessfulAttempt(at._id)).outcome).toBe('applied');
    const expected = addMonthsClamped(E, 1);
    expect((await sub(co)).currentPeriodEnd.getTime()).toBe(expected.getTime());
    const fresh = await SubscriptionPayment.findById(row._id);
    expect(fresh.previousPeriodEnd.getTime()).toBe(E.getTime());
    expect(fresh.periodEnd.getTime()).toBe(expected.getTime());
  });

  it('6c. a stale in-memory ledger row is re-read before deciding, so a recomputed row is not extended twice', async () => {
    const P = daysFromNow(10);
    const M = daysFromNow(40);
    const recomputedEnd = addMonthsClamped(M, 1);
    // A concurrent caller already recomputed the row from M and extended the company.
    const co = await makeLender({ status: 'active', currentPeriodEnd: recomputedEnd });
    const at = await makeAttempt(co, { status: 'success' });
    const row = await SubscriptionPayment.create({
      lenderCompany: co._id, amount: 300, method: 'mobile_money', reference: at.reference, periodMonths: 1,
      previousStatus: 'active', previousPeriodEnd: M, periodStart: M, periodEnd: recomputedEnd,
      source: 'lipila', lipilaAttempt: at._id, flags: []
    });
    // This caller still holds the pre-recompute copy (from P).
    const stale = SubscriptionPayment.hydrate({
      ...row.toObject(), previousPeriodEnd: P, periodStart: P, periodEnd: addMonthsClamped(P, 1)
    });
    const spy = jest.spyOn(SubscriptionPayment, 'findOne').mockResolvedValueOnce(stale);
    try {
      expect((await applySuccessfulAttempt(at._id)).outcome).toBe('applied');
    } finally {
      spy.mockRestore();
    }
    expect((await sub(co)).currentPeriodEnd.getTime()).toBe(recomputedEnd.getTime());
  });

  it('7. suspended company is reactivated from now', async () => {
    const co = await makeLender({ status: 'suspended', suspendedAt: daysFromNow(-20), currentPeriodEnd: daysFromNow(-60) });
    const at = await makeAttempt(co);
    const before = Date.now();
    await success(at);
    const s = await sub(co);
    expect(s.status).toBe('active');
    expect(s.suspendedAt).toBeUndefined();
    expect(near(s.currentPeriodEnd, addMonthsClamped(new Date(before), 1))).toBe(true);
  });

  it('8. trialing company with no currentPeriodEnd extends from trialEndsAt', async () => {
    const trialEnd = daysFromNow(5);
    const co = await makeLender({ status: 'trialing', trialEndsAt: trialEnd });
    await Company.collection.updateOne({ _id: co._id }, { $unset: { 'subscription.currentPeriodEnd': '' } });
    const at = await makeAttempt(co);
    expect((await success(at)).outcome).toBe('applied');
    const s = await sub(co);
    expect(s.status).toBe('active');
    expect(s.currentPeriodEnd.getTime()).toBe(addMonthsClamped(trialEnd, 1).getTime());
  });

  it('9. failed never extends; failed after success is ignored', async () => {
    const co = await makeLender({ status: 'active', currentPeriodEnd: daysFromNow(10) });
    const before = await sub(co);
    const at = await makeAttempt(co);
    const f = await resolveAttempt(at._id, { status: 'failed', message: 'Insufficient balance' });
    expect(f.outcome).toBe('failed');
    expect(await SubscriptionPayment.countDocuments({ lenderCompany: co._id })).toBe(0);
    expect((await sub(co)).currentPeriodEnd.getTime()).toBe(before.currentPeriodEnd.getTime());

    const co2 = await makeLender({ status: 'active', currentPeriodEnd: daysFromNow(10) });
    const at2 = await makeAttempt(co2);
    await success(at2);
    const f2 = await resolveAttempt(at2._id, { status: 'failed', message: 'late failure' });
    expect(f2.outcome).toBe('ignored');
    expect((await LipilaCollectionAttempt.findById(at2._id)).status).toBe('success');
    expect(await SubscriptionPayment.countDocuments({ lenderCompany: co2._id })).toBe(1);
    await expect(resolveAttempt(new mongoose.Types.ObjectId(), { status: 'failed' })).rejects.toThrow();
  });

  it('10. quarterly extends three months', async () => {
    const oldEnd = daysFromNow(10);
    const co = await makeLender({ status: 'active', currentPeriodEnd: oldEnd });
    const at = await makeAttempt(co, { interval: 'quarterly', periodMonths: 3, amount: 900 });
    await success(at, { amount: 900 });
    expect((await sub(co)).currentPeriodEnd.getTime()).toBe(addMonthsClamped(oldEnd, 3).getTime());
  });

  it('11. notifications mask the MSISDN, send a receipt, and never break resolve', async () => {
    const co = await makeLender({ status: 'active', currentPeriodEnd: daysFromNow(10) });
    const at = await makeAttempt(co);
    await success(at);
    await flush();
    expect(sendTelegramMessage).toHaveBeenCalledTimes(1);
    const text = sendTelegramMessage.mock.calls[0][0];
    expect(text).toContain('•••567');
    expect(text).not.toContain(MSISDN);
    expect(text).toContain(at.reference);
    const receipt = sendEmail.mock.calls.find((c) => c[0].to === 'admin@example.com');
    expect(receipt).toBeTruthy();
    expect(receipt[0].subject).toContain('Payment received');
    expect(JSON.stringify(sendEmail.mock.calls)).not.toContain(MSISDN);

    sendTelegramMessage.mockRejectedValueOnce(new Error('tg down'));
    sendEmail.mockRejectedValueOnce(new Error('mail down'));
    const co2 = await makeLender({ status: 'active', currentPeriodEnd: daysFromNow(10) });
    const at2 = await makeAttempt(co2);
    await expect(success(at2)).resolves.toMatchObject({ outcome: 'applied' });
    await flush();
  });

  it('12. concurrent success resolves extend once', async () => {
    const oldEnd = daysFromNow(10);
    const co = await makeLender({ status: 'active', currentPeriodEnd: oldEnd });
    const at = await makeAttempt(co);
    const results = await Promise.all([success(at), success(at), success(at)]);
    expect(results.filter((r) => r.outcome === 'applied')).toHaveLength(1);
    expect(await SubscriptionPayment.countDocuments({ lenderCompany: co._id })).toBe(1);
    expect((await sub(co)).currentPeriodEnd.getTime()).toBe(addMonthsClamped(oldEnd, 1).getTime());
    expect(await BillingAuditLog.countDocuments({ lenderCompany: co._id })).toBe(1);
  });

  describe('13. reconcileAttempt', () => {
    const ageAttempt = (at, minutes) => LipilaCollectionAttempt.collection.updateOne(
      { _id: at._id }, { $set: { createdAt: new Date(Date.now() - minutes * 60000) } }
    );

    it('Successful applies', async () => {
      const co = await makeLender({ status: 'active', currentPeriodEnd: daysFromNow(10) });
      const at = await makeAttempt(co);
      checkCollectionStatus.mockResolvedValue({ status: 'success', amount: 300, externalId: 'e1', identifier: 'i1', raw: { amount: 300 } });
      expect((await reconcileAttempt(at._id)).outcome).toBe('applied');
      const fresh = await LipilaCollectionAttempt.findById(at._id);
      expect(fresh.lastCheckedAt).toBeTruthy();
      expect(fresh.status).toBe('success');
    });

    it('Failed marks failed', async () => {
      const co = await makeLender({ status: 'active', currentPeriodEnd: daysFromNow(10) });
      const at = await makeAttempt(co);
      checkCollectionStatus.mockResolvedValue({ status: 'failed', message: 'declined', raw: {} });
      expect((await reconcileAttempt(at._id)).outcome).toBe('failed');
      expect((await LipilaCollectionAttempt.findById(at._id)).status).toBe('failed');
    });

    it('unknown (provider unreachable) over 30 minutes stays pending', async () => {
      const co = await makeLender({ status: 'active', currentPeriodEnd: daysFromNow(10) });
      const at = await makeAttempt(co);
      await ageAttempt(at, 120);
      checkCollectionStatus.mockResolvedValue({ status: 'unknown', raw: null });
      expect((await reconcileAttempt(at._id)).outcome).toBe('pending');
      expect((await LipilaCollectionAttempt.findById(at._id)).status).toBe('pending');
    });

    it('not_found under 30 minutes stays pending', async () => {
      const co = await makeLender({ status: 'active', currentPeriodEnd: daysFromNow(10) });
      const at = await makeAttempt(co);
      checkCollectionStatus.mockResolvedValue({ status: 'not_found', raw: null });
      expect((await reconcileAttempt(at._id)).outcome).toBe('pending');
    });

    it('unknown under 30 minutes stays pending', async () => {
      const co = await makeLender({ status: 'active', currentPeriodEnd: daysFromNow(10) });
      const at = await makeAttempt(co);
      checkCollectionStatus.mockResolvedValue({ status: 'unknown', raw: null });
      expect((await reconcileAttempt(at._id)).outcome).toBe('pending');
      const fresh = await LipilaCollectionAttempt.findById(at._id);
      expect(fresh.status).toBe('pending');
      expect(fresh.lastCheckedAt).toBeTruthy();
    });

    it('not_found over 30 minutes fails as not_found_at_provider', async () => {
      const co = await makeLender({ status: 'active', currentPeriodEnd: daysFromNow(10) });
      const at = await makeAttempt(co);
      await ageAttempt(at, 31);
      checkCollectionStatus.mockResolvedValue({ status: 'not_found', raw: null });
      expect((await reconcileAttempt(at._id)).outcome).toBe('failed');
      const fresh = await LipilaCollectionAttempt.findById(at._id);
      expect(fresh.status).toBe('failed');
      expect(fresh.failureReason).toBe('not_found_at_provider');
    });

    it('success without appliedAt is applied without calling the provider', async () => {
      const co = await makeLender({ status: 'active', currentPeriodEnd: daysFromNow(10) });
      const at = await makeAttempt(co, { status: 'success' });
      expect((await reconcileAttempt(at._id)).outcome).toBe('applied');
      expect(checkCollectionStatus).not.toHaveBeenCalled();
    });
  });
});
