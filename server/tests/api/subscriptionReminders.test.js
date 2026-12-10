jest.mock('../../utils/email', () => ({ sendEmail: jest.fn().mockResolvedValue({ sent: true }) }));

const Company = require('../../models/Company');
const BillingAuditLog = require('../../models/BillingAuditLog');
const db = require('../helpers/db');
const { seedTwoTenants } = require('../helpers/fixtures');
const { sendEmail } = require('../../utils/email');
const expireSubscriptions = require('../../jobs/expireSubscriptions');

const DAY = 24 * 60 * 60 * 1000;
const at = (base, n) => new Date(base.getTime() + n * DAY);

describe('Subscription reminders and transition audit (U4)', () => {
  let fx;
  const asOf = new Date('2026-11-10T08:00:00Z');

  beforeAll(async () => {
    await db.connect();
    fx = await seedTwoTenants();
  });

  afterAll(async () => {
    await db.disconnect();
  });

  const setSub = (id, subscription) => Company.findByIdAndUpdate(id, { subscription });
  const getSub = async () => (await Company.findById(fx.lenderA._id)).subscription;

  beforeEach(async () => {
    jest.clearAllMocks();
    await BillingAuditLog.collection.deleteMany({});
    await setSub(fx.lenderB._id, { status: 'cancelled' });
    await setSub(fx.lenderA._id, { status: 'cancelled' });
  });

  it('active lender 5 days out gets one reminder, a stamp, and no audit row; rerun is idempotent', async () => {
    const end = at(asOf, 5);
    await setSub(fx.lenderA._id, { status: 'active', currentPeriodEnd: end });

    const result = await expireSubscriptions(asOf);
    expect(result.renewalReminders).toBe(1);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const mail = sendEmail.mock.calls[0][0];
    expect(mail.to).toBe(fx.lenderAdminA.email);
    expect(mail.subject).toBe(`Lender A: your NdalamaHub subscription renews on ${end.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Lusaka' })}`);
    expect((await getSub()).reminderSentFor.getTime()).toBe(end.getTime());
    expect(await BillingAuditLog.countDocuments({})).toBe(0);

    sendEmail.mockClear();
    const again = await expireSubscriptions(asOf);
    expect(again.renewalReminders).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('re-arms after the period is extended', async () => {
    await setSub(fx.lenderA._id, { status: 'active', currentPeriodEnd: at(asOf, 5) });
    await expireSubscriptions(asOf);
    sendEmail.mockClear();

    const newEnd = at(asOf, 35);
    await Company.findByIdAndUpdate(fx.lenderA._id, { 'subscription.currentPeriodEnd': newEnd });
    const later = at(asOf, 30);
    const result = await expireSubscriptions(later);
    expect(result.renewalReminders).toBe(1);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect((await getSub()).reminderSentFor.getTime()).toBe(newEnd.getTime());
  });

  it('10 days out sends nothing', async () => {
    await setSub(fx.lenderA._id, { status: 'active', currentPeriodEnd: at(asOf, 10) });
    const result = await expireSubscriptions(asOf);
    expect(result.renewalReminders).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('trialing 3 days out gets trial_ending', async () => {
    await setSub(fx.lenderA._id, { status: 'trialing', trialEndsAt: at(asOf, 3) });
    const result = await expireSubscriptions(asOf);
    expect(result.renewalReminders).toBe(1);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0].subject).toMatch(/your NdalamaHub trial ends on/);
  });

  it('suspended and past_due lenders get no reminder', async () => {
    await setSub(fx.lenderA._id, { status: 'suspended', currentPeriodEnd: at(asOf, 3), suspendedAt: asOf });
    expect((await expireSubscriptions(asOf)).renewalReminders).toBe(0);
    await setSub(fx.lenderA._id, { status: 'past_due', currentPeriodEnd: at(asOf, 3) });
    expect((await expireSubscriptions(asOf)).renewalReminders).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('existing transitions keep their counts', async () => {
    await setSub(fx.lenderA._id, { status: 'trialing', trialEndsAt: at(asOf, -1) });
    await setSub(fx.lenderB._id, { status: 'past_due', currentPeriodEnd: at(asOf, -10) });
    const result = await expireSubscriptions(asOf);
    expect(result).toEqual({
      trialToPastDue: 1, activeToPastDue: 0, pastDueToReadOnly: 1, readOnlyToSuspended: 0, renewalReminders: 0, errors: 0, auditWriteFailures: 0
    });
  });

  it('active -> past_due writes one system audit row and no reminder; second sweep writes none', async () => {
    await setSub(fx.lenderA._id, { status: 'active', currentPeriodEnd: at(asOf, -1) });
    const result = await expireSubscriptions(asOf);
    expect(result.activeToPastDue).toBe(1);
    expect(result.renewalReminders).toBe(0);
    expect(sendEmail).toHaveBeenCalledTimes(1);

    const rows = await BillingAuditLog.find({});
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe('subscription.status_changed');
    expect(rows[0].source).toBe('system');
    expect(rows[0].performedBy).toBeNull();
    expect(rows[0].meta.kind).toBe('renewal_due');
    expect(rows[0].changedFields).toContain('status');

    await expireSubscriptions(asOf);
    expect(await BillingAuditLog.countDocuments({})).toBe(1);
  });

  it('does not stamp when the email send fails, and retries next run', async () => {
    const end = at(asOf, 5);
    await setSub(fx.lenderA._id, { status: 'active', currentPeriodEnd: end });
    sendEmail.mockResolvedValueOnce({ sent: false, reason: 'rejected' });

    const first = await expireSubscriptions(asOf);
    expect(first.renewalReminders).toBe(0);
    expect((await getSub()).reminderSentFor).toBeUndefined();

    const second = await expireSubscriptions(asOf);
    expect(second.renewalReminders).toBe(1);
    expect((await getSub()).reminderSentFor.getTime()).toBe(end.getTime());
  });

  it('one lender failing does not stop the next lender', async () => {
    await setSub(fx.lenderA._id, { status: 'active', currentPeriodEnd: at(asOf, -1) });
    await setSub(fx.lenderB._id, { status: 'active', currentPeriodEnd: at(asOf, -1) });
    const origUpdate = Company.updateOne;
    const spy = jest.spyOn(Company, 'updateOne').mockImplementationOnce(() => Promise.reject(new Error('boom')));
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const result = await expireSubscriptions(asOf);
    spy.mockRestore();
    errSpy.mockRestore();
    expect(Company.updateOne).toBe(origUpdate);
    expect(result.errors).toBe(1);
    expect(result.activeToPastDue).toBe(2);
    const statuses = [(await Company.findById(fx.lenderA._id)).subscription.status, (await Company.findById(fx.lenderB._id)).subscription.status];
    expect(statuses.filter((x) => x === 'past_due')).toHaveLength(1);
  });
  it('a payment recorded mid-sweep is not overwritten, and gets no email or audit row', async () => {
    await setSub(fx.lenderA._id, { status: 'active', currentPeriodEnd: at(asOf, -1) });
    const newEnd = at(asOf, 30);
    const origUpdate = Company.updateOne.bind(Company);
    const spy = jest.spyOn(Company, 'updateOne').mockImplementationOnce(async (...args) => {
      // Simulate the admin recording a payment between the job's read and write.
      await Company.collection.updateOne({ _id: fx.lenderA._id }, { $set: { 'subscription.currentPeriodEnd': newEnd } });
      return origUpdate(...args);
    });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await expireSubscriptions(asOf);
    spy.mockRestore();
    warn.mockRestore();

    const sub = await getSub();
    expect(sub.status).toBe('active');
    expect(sub.currentPeriodEnd.getTime()).toBe(newEnd.getTime());
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await BillingAuditLog.countDocuments({})).toBe(0);
  });

  it('a trialing lender with a later paid period end is reminded on that end, not the old trial date', async () => {
    await setSub(fx.lenderA._id, { status: 'trialing', trialEndsAt: at(asOf, 3), currentPeriodEnd: at(asOf, 40) });
    const result = await expireSubscriptions(asOf);
    expect(result.renewalReminders).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });
  it('a legacy lender with no stored status still transitions (schema default is not persisted)', async () => {
    await setSub(fx.lenderA._id, { status: 'trialing', trialEndsAt: at(asOf, -3) });
    await Company.collection.updateOne({ _id: fx.lenderA._id }, { $unset: { 'subscription.status': '' } });

    const result = await expireSubscriptions(asOf);
    expect(result.trialToPastDue).toBe(1);
    expect((await getSub()).status).toBe('past_due');
    expect(await BillingAuditLog.countDocuments({ lenderCompany: fx.lenderA._id, action: 'subscription.status_changed' })).toBe(1);
  });
  it('access includes the whole last day: the job waits a full day past the end date, matching the gate', async () => {
    const HOUR = 60 * 60 * 1000;
    for (const [status, field, key] of [['active', 'currentPeriodEnd', 'activeToPastDue'], ['trialing', 'trialEndsAt', 'trialToPastDue']]) {
      // The job runs at 02:00 Lusaka on the end date itself: still the paid/trial day.
      await setSub(fx.lenderA._id, { status, [field]: new Date(asOf.getTime() - HOUR) });
      let result = await expireSubscriptions(asOf);
      expect(result[key]).toBe(0);
      expect((await getSub()).status).toBe(status);

      // A full day later the lender moves to past due.
      await setSub(fx.lenderA._id, { status, [field]: new Date(asOf.getTime() - 25 * HOUR) });
      result = await expireSubscriptions(asOf);
      expect(result[key]).toBe(1);
      expect((await getSub()).status).toBe('past_due');
    }
  });
});

describe('Subscription reminder pay link (U11)', () => {
  const emailTemplates = require('../../utils/emailTemplates');
  const admin = { firstName: 'Admin', email: 'admin@example.test' };
  const DAY_MS = 24 * 60 * 60 * 1000;
  const future = new Date(Date.now() + 3 * DAY_MS);
  const LINK = '/settings?tab=subscription';
  const LABEL = 'Settings → Subscription';
  const companyWith = (billing) => ({
    name: 'Test Lender',
    subscription: { status: 'active', currentPeriodEnd: future, trialEndsAt: future, ...(billing === undefined ? {} : { billing }) }
  });
  const prevAppUrl = process.env.APP_URL;
  beforeAll(() => { process.env.APP_URL = 'https://app.example.test'; });
  afterAll(() => { process.env.APP_URL = prevAppUrl; });

  it('renewal_upcoming with selfServeEnabled true includes the pay link', () => {
    const { html } = emailTemplates.subscriptionNotice(admin, companyWith({ selfServeEnabled: true }), 'renewal_upcoming');
    expect(html).toContain(LINK);
    expect(html).toContain(LABEL);
    expect(html).toContain(`href="https://app.example.test${LINK}"`);
  });

  it('trial_ending with selfServeEnabled true includes the pay link', () => {
    const { html } = emailTemplates.subscriptionNotice(admin, companyWith({ selfServeEnabled: true }), 'trial_ending');
    expect(html).toContain(LINK);
    expect(html).toContain(LABEL);
  });

  it('selfServeEnabled false or absent: no pay link, and output matches the no-billing version', () => {
    for (const kind of ['renewal_upcoming', 'trial_ending']) {
      const absent = emailTemplates.subscriptionNotice(admin, companyWith(undefined), kind).html;
      const off = emailTemplates.subscriptionNotice(admin, companyWith({ selfServeEnabled: false }), kind).html;
      expect(absent).not.toContain(LINK);
      expect(absent).not.toContain(LABEL);
      expect(off).toBe(absent);
    }
  });

  it('other notice kinds never get the pay link even with selfServeEnabled true', () => {
    const { html } = emailTemplates.subscriptionNotice(admin, companyWith({ selfServeEnabled: true }), 'read_only');
    expect(html).not.toContain(LINK);
  });
});
