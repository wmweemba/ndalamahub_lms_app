const mongoose = require('mongoose');
const db = require('../../tests/helpers/db');
const LipilaCollectionAttempt = require('../../models/LipilaCollectionAttempt');
const SubscriptionPayment = require('../../models/SubscriptionPayment');

beforeAll(async () => {
  await db.connect();
  await LipilaCollectionAttempt.init();
  await SubscriptionPayment.init();
});
afterAll(db.disconnect);
beforeEach(db.clear);

const oid = () => new mongoose.Types.ObjectId();
const attempt = (o = {}) => ({
  lenderCompany: oid(),
  initiatedBy: oid(),
  msisdn: '260971234567',
  amount: 100,
  interval: 'monthly',
  periodMonths: 1,
  reference: 'ndh-1700000000000-abcdef123456',
  ...o
});
const ledger = (o = {}) => ({
  lenderCompany: oid(),
  amount: 100,
  method: 'mobile_money',
  periodStart: new Date('2026-01-01'),
  periodEnd: new Date('2026-02-01'),
  ...o
});

describe('LipilaCollectionAttempt', () => {
  test('valid mobile money attempt saves with defaults', async () => {
    const a = await LipilaCollectionAttempt.create(attempt());
    expect(a.status).toBe('pending');
    expect(a.currency).toBe('ZMW');
    expect(a.paymentMethod).toBe('mobile_money');
    expect(a.isTestAmount).toBe(false);
  });

  test('mobile money without msisdn fails', async () => {
    await expect(LipilaCollectionAttempt.create(attempt({ msisdn: undefined })))
      .rejects.toThrow(/msisdn/);
  });

  test('card attempt without msisdn passes validation', async () => {
    const doc = new LipilaCollectionAttempt(attempt({ paymentMethod: 'card', msisdn: undefined }));
    await expect(doc.validate()).resolves.toBeUndefined();
  });

  test.each([
    ['interval', { interval: 'weekly' }],
    ['periodMonths 0', { periodMonths: 0 }],
    ['periodMonths 13', { periodMonths: 13 }],
    ['periodMonths 1.5', { periodMonths: 1.5 }]
  ])('invalid %s fails', async (_n, o) => {
    await expect(new LipilaCollectionAttempt(attempt(o)).validate()).rejects.toThrow();
  });

  test('duplicate reference rejected', async () => {
    await LipilaCollectionAttempt.create(attempt());
    await expect(LipilaCollectionAttempt.create(attempt({ msisdn: '260571234567' })))
      .rejects.toMatchObject({ code: 11000 });
  });
});

describe('SubscriptionPayment ledger additions', () => {
  test('lipila row without recordedBy saves', async () => {
    const p = await SubscriptionPayment.create(ledger({ source: 'lipila', lipilaAttempt: oid(), flags: ['x'] }));
    expect(p.source).toBe('lipila');
    expect(p.recordedBy).toBeUndefined();
  });

  test('default (manual) row without recordedBy is invalid', async () => {
    await expect(new SubscriptionPayment(ledger()).validate()).rejects.toThrow(/recordedBy/);
  });

  test('method card still rejected', async () => {
    await expect(new SubscriptionPayment(ledger({ method: 'card', recordedBy: oid() })).validate())
      .rejects.toThrow(/method/);
  });

  test('existing manual shape reads back as source manual', async () => {
    const p = await SubscriptionPayment.create(ledger({ recordedBy: oid() }));
    const raw = await SubscriptionPayment.collection.findOne({ _id: p._id });
    await SubscriptionPayment.collection.updateOne({ _id: p._id }, { $unset: { source: '' } });
    const found = await SubscriptionPayment.findById(p._id);
    expect(raw.source).toBe('manual');
    expect(found.source).toBe('manual');
  });

  test('duplicate lenderCompany+reference rejected for lipila row', async () => {
    const lenderCompany = oid();
    const base = { lenderCompany, source: 'lipila', reference: 'ndh-1700000000000-abcdef123456' };
    await SubscriptionPayment.create(ledger(base));
    await expect(SubscriptionPayment.create(ledger(base))).rejects.toMatchObject({ code: 11000 });
  });
});
