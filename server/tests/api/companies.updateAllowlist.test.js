const request = require('supertest');
const app = require('../../app');
const Company = require('../../models/Company');
const db = require('../helpers/db');
const { seedTwoTenants } = require('../helpers/fixtures');
const { authHeader } = require('../helpers/tokens');

// PUT /api/companies/:id for lender_admin is allow-list based.
describe('PUT /api/companies/:id lender_admin allow-lists', () => {
  let fx;
  const put = async (id, user, body) =>
    request(app).put(`/api/companies/${id}`).set(await authHeader(user)).send(body);

  beforeAll(async () => {
    await db.connect();
    fx = await seedTwoTenants();
  });
  afterAll(async () => { await db.disconnect(); });

  it('own lender: description, contactInfo, address update and persist', async () => {
    const res = await put(fx.lenderA._id, fx.lenderAdminA, {
      description: 'new desc',
      contactInfo: { phone: '0970000000', website: 'https://x.test', junk: 'no' },
      address: { city: 'Ndola', country: 'Zambia' }
    });
    expect(res.status).toBe(200);
    const after = (await Company.findById(fx.lenderA._id)).toObject();
    expect(after.description).toBe('new desc');
    expect(after.contactInfo.phone).toBe('0970000000');
    expect(after.contactInfo.website).toBe('https://x.test');
    expect(after.contactInfo.junk).toBeUndefined();
    expect(after.address.city).toBe('Ndola');
    expect(after.address.country).toBeUndefined();
  });

  it('own lender: platform-managed fields are ignored', async () => {
    const before = (await Company.findById(fx.lenderA._id)).toObject();
    const farFuture = new Date('2099-01-01T00:00:00Z');
    const bodies = [
      { description: 'ok', name: 'Hacked', isActive: false, registrationNumber: 'HACK-1', taxNumber: 'T1' },
      { description: 'ok', settings: { maxLoanAmount: -5 } },
      { description: 'ok', 'settings.maxLoanAmount': -5 },
      { description: 'ok', subscription: { status: 'active', currentPeriodEnd: farFuture }, 'subscription.status': 'active' },
      { description: 'ok', lendingModel: 'direct', publicIntake: { enabled: true }, type: 'corporate' }
    ];
    for (const body of bodies) {
      const res = await put(fx.lenderA._id, fx.lenderAdminA, body);
      expect(res.status).toBe(200);
    }
    const after = (await Company.findById(fx.lenderA._id)).toObject();
    expect(after.name).toBe(before.name);
    expect(after.isActive).toBe(before.isActive);
    expect(after.registrationNumber).toBe(before.registrationNumber);
    expect(after.taxNumber).toBe(before.taxNumber);
    expect(after.settings?.maxLoanAmount).toBe(before.settings?.maxLoanAmount);
    expect(after.subscription?.status).toBe(before.subscription?.status);
    expect(after.lendingModel).toBe(before.lendingModel);
    expect(after.type).toBe('lender');
  });

  it('own lender: only-disallowed body is 400', async () => {
    const res = await put(fx.lenderA._id, fx.lenderAdminA, { name: 'x' });
    expect(res.status).toBe(400);
  });

  it('operator injection is rejected or ignored', async () => {
    const before = await Company.findById(fx.lenderA._id);
    const r1 = await put(fx.lenderA._id, fx.lenderAdminA, { contactInfo: { $gt: '' } });
    expect(r1.status).toBe(400);
    const r2 = await put(fx.lenderA._id, fx.lenderAdminA, { $set: { name: 'x' } });
    expect(r2.status).toBe(400);
    const r3 = await put(fx.lenderA._id, fx.lenderAdminA, { contactInfo: ['a'] });
    expect(r3.status).toBe(400);
    const r4 = await put(fx.lenderA._id, fx.lenderAdminA, { contactInfo: null });
    expect(r4.status).toBe(400);
    const r5 = await put(fx.lenderA._id, fx.lenderAdminA, { description: { $gt: '' } });
    expect(r5.status).toBe(400);
    const after = await Company.findById(fx.lenderA._id);
    expect(after.name).toBe(before.name);
    expect(after.description).toBe(before.description);
  });

  it('linked employer client: name and isActive update', async () => {
    const res = await put(fx.employerA._id, fx.lenderAdminA, {
      name: 'Renamed Employer', isActive: false, settings: { maxLoanAmount: -1 }, lenderCompany: fx.lenderB._id
    });
    expect(res.status).toBe(200);
    const after = (await Company.findById(fx.employerA._id)).toObject();
    expect(after.name).toBe('Renamed Employer');
    expect(after.isActive).toBe(false);
    expect(String(after.lenderCompany)).toBe(String(fx.lenderA._id));
    expect(after.settings?.maxLoanAmount).not.toBe(-1);
    const bad = await put(fx.employerA._id, fx.lenderAdminA, { isActive: 'false' });
    expect(bad.status).toBe(400);
  });

  it('unlinked company -> 403', async () => {
    const res = await put(fx.employerB._id, fx.lenderAdminA, { name: 'x' });
    expect(res.status).toBe(403);
    const res2 = await put(fx.lenderB._id, fx.lenderAdminA, { description: 'x' });
    expect(res2.status).toBe(403);
  });
});
