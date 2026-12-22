const crypto = require('crypto');
process.env.TWO_FACTOR_ENC_KEY = crypto.randomBytes(32).toString('base64');
process.env.RESEND_API_KEY = 'test-key-not-real';

jest.mock('../../utils/email', () => ({ sendEmail: jest.fn() }));

// Several tests run 20+ bcrypt logins; under a loaded full-suite run they need more than the default.
jest.setTimeout(90000);

const request = require('supertest');
const app = require('../../app');
const db = require('../helpers/db');
const { seedTwoTenants, createUser, PASSWORD } = require('../helpers/fixtures');
const { authHeader } = require('../helpers/tokens');
const User = require('../../models/User');
const AuditLog = require('../../models/AuditLog');
const { sendEmail } = require('../../utils/email');

let ipCounter = 0;
const nextIp = () => `10.7.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

describe('email case-only edits, per-account login limit, password-check throttles', () => {
  let fx;
  beforeAll(async () => {
    await db.connect();
    fx = await seedTwoTenants();
  });
  afterAll(async () => {
    await db.disconnect();
  });
  beforeEach(() => sendEmail.mockClear());

  const withEmailMethod = (u) =>
    User.updateOne({ _id: u._id }, { $set: { 'twoFactor.enabled': true, 'twoFactor.email.enabled': true, 'twoFactor.preferredMethod': 'email' } });

  it('admin case-only email edit keeps the email method, writes no 2FA audit row, sends no notice', async () => {
    const admin = await createUser({ username: 'case_admin', role: 'lender_admin', company: fx.lenderA._id });
    const officer = await createUser({ username: 'case_officer', role: 'lender_officer', company: fx.lenderA._id });
    await withEmailMethod(officer);
    const res = await request(app)
      .put(`/api/users/${officer._id}`)
      .set(await authHeader(admin))
      .send({ email: officer.email.toUpperCase() });
    expect(res.status).toBe(200);
    const after = await User.findById(officer._id);
    expect(after.email).toBe(officer.email);
    expect(after.twoFactor.email.enabled).toBe(true);
    expect(await AuditLog.countDocuments({ entityId: officer._id, action: 'user.two_factor_disabled' })).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('self case-only email edit needs no password', async () => {
    const me = await createUser({ username: 'case_self', role: 'lender_admin', company: fx.lenderA._id });
    const res = await request(app)
      .put(`/api/users/${me._id}`)
      .set(await authHeader(me))
      .send({ email: `  ${me.email.toUpperCase()} ` });
    expect(res.status).toBe(200);
    expect((await User.findById(me._id)).email).toBe(me.email);
  });

  it('refuses the 21st login for an account across IPs, even with the right password, until reset', async () => {
    await createUser({ username: 'limit_user', role: 'lender_officer', company: fx.lenderA._id });
    const attempt = (password, username = 'limit_user') =>
      request(app).post('/api/auth/login').set('X-Forwarded-For', nextIp()).send({ username, password });
    for (let i = 0; i < 20; i += 1) {
      expect((await attempt('wrong-password-xx')).status).toBe(401);
    }
    const blocked = await attempt(PASSWORD);
    expect(blocked.status).toBe(429);
    expect(blocked.body.message).toMatch(/Too many login attempts/);
  });

  it('a success clears the failure count', async () => {
    await createUser({ username: 'clear_user', role: 'lender_officer', company: fx.lenderA._id });
    const attempt = (password) =>
      request(app).post('/api/auth/login').set('X-Forwarded-For', nextIp()).send({ username: 'clear_user', password });
    for (let i = 0; i < 19; i += 1) await attempt('wrong-password-xx');
    expect((await attempt(PASSWORD)).status).toBe(200);
    for (let i = 0; i < 19; i += 1) expect((await attempt('wrong-password-xx')).status).toBe(401);
    expect((await attempt(PASSWORD)).status).toBe(200);
  });

  it('PUT /users/:id/password: 6th wrong current password is 429', async () => {
    const me = await createUser({ username: 'thr_put', role: 'lender_admin', company: fx.lenderA._id });
    const header = await authHeader(me);
    const body = { currentPassword: 'Wrong-Passw0rd!xx', newPassword: 'Brand-New-Passw0rd!x' };
    for (let i = 0; i < 5; i += 1) {
      expect((await request(app).put(`/api/users/${me._id}/password`).set(header).send(body)).status).toBe(400);
    }
    expect((await request(app).put(`/api/users/${me._id}/password`).set(header).send(body)).status).toBe(429);
  });

  it('POST /auth/change-password: 6th wrong current password is 429', async () => {
    const me = await createUser({ username: 'thr_post', role: 'lender_admin', company: fx.lenderA._id });
    const header = await authHeader(me);
    const body = { currentPassword: 'Wrong-Passw0rd!xx', newPassword: 'Brand-New-Passw0rd!x' };
    const send = () => request(app).post('/api/auth/change-password').set(header).set('X-Forwarded-For', nextIp()).send(body);
    for (let i = 0; i < 5; i += 1) expect((await send()).status).toBe(400);
    expect((await send()).status).toBe(429);
  });
});
