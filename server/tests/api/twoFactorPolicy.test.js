const crypto = require('crypto');

const TEST_KEY = crypto.randomBytes(32).toString('base64');
process.env.TWO_FACTOR_ENC_KEY = TEST_KEY;
process.env.RESEND_API_KEY = 'test-key-not-real';

jest.mock('../../utils/email', () => ({ sendEmail: jest.fn() }));

const request = require('supertest');
const app = require('../../app');
const db = require('../helpers/db');
const { seedTwoTenants, createUser, PASSWORD } = require('../helpers/fixtures');
const { authHeader } = require('../helpers/tokens');
const User = require('../../models/User');
const Company = require('../../models/Company');
const AuditLog = require('../../models/AuditLog');
const { sendEmail } = require('../../utils/email');
const totp = require('../../utils/totp');
const { clearTwoFactorCache } = require('../../middleware/auth');

const BASE = '/api/auth';
const TF = `${BASE}/two-factor`;
let ipCounter = 0;
const nextIp = () => `10.2.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;
const post = (agent, url, body) => agent.post(url).set('X-Forwarded-For', nextIp()).send(body);
const put = (agent, url, body) => agent.put(url).set('X-Forwarded-For', nextIp()).send(body);
const get = (agent, url) => agent.get(url).set('X-Forwarded-For', nextIp());

const codeNow = (secret) => totp.codeAt(secret, Math.floor(Date.now() / 1000 / 30));
const emailsTo = (address) => sendEmail.mock.calls.map((c) => c[0]).filter((m) => m.to === address);

describe('Two-factor policy, admin reset and email change (B4)', () => {
  let fx;
  let n = 0;
  const newUser = (role = 'lender_officer', extra = {}) => {
    n += 1;
    return createUser({ username: `pol${n}`, role, company: fx.lenderA._id, ...extra });
  };
  const setSwitch = (on) => {
    clearTwoFactorCache(); // the policy lookup is cached for 60 seconds; direct writes bypass the route that clears it
    return Company.collection.updateOne({ _id: fx.lenderA._id }, { $set: { 'security.requireTwoFactor': on } });
  };

  const login = async (user) => {
    const agent = request.agent(app);
    const res = await post(agent, `${BASE}/login`, { username: user.username, password: PASSWORD });
    expect(res.status).toBe(200);
    return agent;
  };
  // Enrol the authenticator app over HTTP; returns the signed-in agent, secret and recovery codes.
  async function enrolApp(user, agent) {
    const a = agent || (await login(user));
    const setup = await post(a, `${TF}/app/setup`, { password: PASSWORD });
    expect(setup.status).toBe(200);
    const enable = await post(a, `${TF}/app/enable`, { code: codeNow(setup.body.secret) });
    expect(enable.status).toBe(200);
    return { agent: a, secret: setup.body.secret, recoveryCodes: enable.body.recoveryCodes };
  }
  const seedEmailOn = (user) =>
    User.updateOne({ _id: user._id }, { $set: { 'twoFactor.enabled': true, 'twoFactor.email.enabled': true } });

  beforeAll(async () => {
    await db.connect();
    fx = await seedTwoTenants();
  });
  afterAll(async () => {
    await db.disconnect();
  });
  beforeEach(async () => {
    process.env.TWO_FACTOR_ENC_KEY = TEST_KEY;
    delete process.env.TWO_FACTOR_ENFORCED;
    sendEmail.mockReset();
    sendEmail.mockResolvedValue({ sent: true });
    await setSwitch(false);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('enforcement', () => {
    it('changes nothing while TWO_FACTOR_ENFORCED is unset, even with the switch and a platform_admin', async () => {
      await setSwitch(true);
      const officer = await login(await newUser());
      const admin = await login(await newUser('platform_admin'));
      expect((await get(officer, '/api/loans')).status).toBe(200);
      expect((await get(admin, '/api/loans')).status).toBe(200);
      expect((await get(officer, `${TF}/status`)).body.required).toBe(false);
      process.env.TWO_FACTOR_ENFORCED = 'false';
      expect((await get(officer, '/api/loans')).status).toBe(200);
    });

    it('changes nothing for lender staff when the lender switch is off', async () => {
      process.env.TWO_FACTOR_ENFORCED = 'true';
      const officer = await login(await newUser());
      expect((await get(officer, '/api/loans')).status).toBe(200);
      expect((await get(officer, `${TF}/status`)).body.required).toBe(false);
    });

    it('is not enforced when the key is missing', async () => {
      await setSwitch(true);
      process.env.TWO_FACTOR_ENFORCED = 'true';
      const officer = await login(await newUser());
      delete process.env.TWO_FACTOR_ENC_KEY;
      expect((await get(officer, '/api/loans')).status).toBe(200);
    });

    it('blocks a required, unenrolled officer except for setup, then lets them in once enrolled', async () => {
      await setSwitch(true);
      process.env.TWO_FACTOR_ENFORCED = 'true';
      const user = await newUser();
      const agent = await login(user);

      const blocked = await get(agent, '/api/loans');
      expect(blocked.status).toBe(403);
      expect(blocked.body.code).toBe('TWO_FACTOR_SETUP_REQUIRED');
      expect((await get(agent, '/api/users')).status).toBe(403);
      expect((await get(agent, '/api/dashboard/lender-stats')).status).toBe(403);

      // Reachable: profile, status, health, public, enrolment
      expect((await get(agent, `${BASE}/me`)).status).toBe(200);
      const status = await get(agent, `${TF}/status`);
      expect(status.status).toBe(200);
      expect(status.body).toMatchObject({ required: true, enabled: false });
      expect((await get(agent, '/api/health')).status).toBe(200);

      await enrolApp(user, agent);
      expect((await get(agent, '/api/loans')).status).toBe(200);
      expect((await get(agent, `${TF}/status`)).body).toMatchObject({ required: true, enabled: true });
    });

    it('accepts the email method for required lender staff', async () => {
      await setSwitch(true);
      process.env.TWO_FACTOR_ENFORCED = 'true';
      const user = await newUser();
      const agent = await login(user);
      expect((await get(agent, '/api/loans')).status).toBe(403);
      await seedEmailOn(user);
      expect((await get(agent, '/api/loans')).status).toBe(200);
    });

    it('never affects employer roles or borrowers, even with the switch on', async () => {
      await setSwitch(true);
      process.env.TWO_FACTOR_ENFORCED = 'true';
      for (const u of [fx.employerAdminA, fx.employerHrA, fx.borrowerA]) {
        const agent = await login(u);
        expect((await get(agent, '/api/loans')).status).toBe(200);
        expect((await get(agent, `${TF}/status`)).body.required !== true).toBe(true);
      }
    });

    it('requires platform_admin to use the app: none or email-only is sent to setup', async () => {
      process.env.TWO_FACTOR_ENFORCED = 'true';
      const user = await newUser('platform_admin');
      const agent = await login(user);
      expect((await get(agent, '/api/loans')).body.code).toBe('TWO_FACTOR_SETUP_REQUIRED');
      expect((await get(agent, `${TF}/status`)).body.required).toBe(true);

      await seedEmailOn(user); // email alone doesn't count (D16)
      const still = await get(agent, '/api/loans');
      expect(still.status).toBe(403);
      expect(still.body.code).toBe('TWO_FACTOR_SETUP_REQUIRED');

      await User.updateOne({ _id: user._id }, { $set: { 'twoFactor.app.enabled': true } });
      expect((await get(agent, '/api/loans')).status).toBe(200);
    });

    it('refuses when the lender company cannot be read', async () => {
      await setSwitch(true);
      process.env.TWO_FACTOR_ENFORCED = 'true';
      const agent = await login(await newUser());
      clearTwoFactorCache();
      jest.spyOn(Company, 'findById').mockImplementationOnce(() => ({
        select: () => ({ lean: () => Promise.reject(new Error('db down')) })
      }));
      const res = await get(agent, '/api/loans');
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('TWO_FACTOR_CHECK_FAILED');
    });

    it('does not let a role change skip enforcement', async () => {
      await setSwitch(true);
      process.env.TWO_FACTOR_ENFORCED = 'true';
      // An employer-side user is promoted to lender staff in the lender company: required from the next request
      const user = await createUser({ username: `polpromo`, role: 'employer_admin', company: fx.lenderA._id });
      const agent = await login(user);
      expect((await get(agent, '/api/loans')).status).toBe(200);
      await User.updateOne({ _id: user._id }, { $set: { role: 'lender_officer' } });
      expect((await get(agent, '/api/loans')).status).toBe(403);
    });

    it('lender_admin cannot set the lender switch through any company route', async () => {
      const admin = await authHeader(fx.lenderAdminA);
      const viaSecurity = await request(app).put(`/api/companies/${fx.lenderA._id}/security`).set(admin).send({ requireTwoFactor: true });
      expect(viaSecurity.status).toBe(403);
      const viaProfile = await request(app).put(`/api/companies/${fx.lenderA._id}`).set(admin)
        .send({ description: 'Updated', security: { requireTwoFactor: true }, 'security.requireTwoFactor': true });
      expect(viaProfile.status).toBe(200);
      const viaClient = await request(app).put(`/api/companies/${fx.employerA._id}`).set(admin)
        .send({ description: 'Client', security: { requireTwoFactor: true } });
      expect(viaClient.status).toBe(200);
      const viaCreate = await request(app).post('/api/companies').set(admin).send({
        name: 'Created Client', type: 'corporate', registrationNumber: 'COR-SEC-1',
        address: { street: '1 St', city: 'Lusaka', province: 'Lusaka' },
        contactInfo: { phone: '+260970000009', email: 'created@example.com' },
        security: { requireTwoFactor: true }
      });
      expect(viaCreate.status).toBe(201);
      for (const id of [fx.lenderA._id, fx.employerA._id, viaCreate.body._id]) {
        const raw = await Company.collection.findOne({ _id: new (require('mongoose').Types.ObjectId)(String(id)) });
        expect(raw.security && raw.security.requireTwoFactor).not.toBe(true);
      }
      expect(await AuditLog.countDocuments({ action: 'company.security_changed' })).toBe(0);
    });

    it('platform_admin strips security from the general update and create routes too', async () => {
      const platform = await authHeader(fx.platformAdmin);
      const upd = await request(app).put(`/api/companies/${fx.lenderB._id}`).set(platform)
        .send({ description: 'Platform edit', security: { requireTwoFactor: true }, 'security.requireTwoFactor': true });
      expect(upd.status).toBe(200);
      const created = await request(app).post('/api/companies').set(platform).send({
        name: 'Platform Lender', type: 'lender', registrationNumber: 'LEN-SEC-1',
        address: { street: '1 St', city: 'Lusaka', province: 'Lusaka' },
        contactInfo: { phone: '+260970000008', email: 'platformlender@example.com' },
        security: { requireTwoFactor: true }
      });
      expect(created.status).toBe(201);
      for (const id of [fx.lenderB._id, created.body._id]) {
        const raw = await Company.collection.findOne({ _id: new (require('mongoose').Types.ObjectId)(String(id)) });
        expect(raw.security && raw.security.requireTwoFactor).not.toBe(true);
      }
    });

    it('only platform_admin sets the switch, on lender companies, and it is audited', async () => {
      const platform = await authHeader(fx.platformAdmin);
      const put = (id, body, h = platform) => request(app).put(`/api/companies/${id}/security`).set(h).send(body);

      expect((await put(fx.lenderA._id, { requireTwoFactor: true }, await authHeader(fx.lenderOfficerA))).status).toBe(403);
      expect((await put(fx.lenderA._id, { requireTwoFactor: true }, await authHeader(fx.employerAdminA))).status).toBe(403);
      expect((await put(fx.employerA._id, { requireTwoFactor: true })).status).toBe(400);
      expect((await put(fx.lenderA._id, { requireTwoFactor: 'yes' })).status).toBe(400);
      expect((await put('64b000000000000000000000', { requireTwoFactor: true })).status).toBe(404);
      expect((await put('nope', { requireTwoFactor: true })).status).toBe(404);

      const on = await put(fx.lenderA._id, { requireTwoFactor: true });
      expect(on.status).toBe(200);
      expect(on.body.data.security).toEqual({ requireTwoFactor: true });
      const row = await AuditLog.findOne({ entityId: fx.lenderA._id, action: 'company.security_changed' });
      expect(row.before).toEqual({ requireTwoFactor: false });
      expect(row.after).toEqual({ requireTwoFactor: true });
      expect(row.lenderCompany.toString()).toBe(fx.lenderA._id.toString());

      // Unchanged value writes no second row
      await put(fx.lenderA._id, { requireTwoFactor: true });
      expect(await AuditLog.countDocuments({ entityId: fx.lenderA._id, action: 'company.security_changed' })).toBe(1);

      // It really drives enforcement
      process.env.TWO_FACTOR_ENFORCED = 'true';
      const agent = await login(await newUser());
      expect((await get(agent, '/api/loans')).body.code).toBe('TWO_FACTOR_SETUP_REQUIRED');
      // The (unenrolled) platform_admin is itself blocked while enforced, so switch enforcement off to turn it off
      process.env.TWO_FACTOR_ENFORCED = 'false';
      expect((await put(fx.lenderA._id, { requireTwoFactor: false })).status).toBe(200);
      process.env.TWO_FACTOR_ENFORCED = 'true';
      expect((await get(agent, '/api/loans')).status).toBe(200);
    });
  });

  describe('lockout CLI core', () => {
    const { resetTwoFactorForUsername } = require('../../utils/resetTwoFactor');

    it('dry run changes nothing; CONFIRM clears methods, ends sessions, audits as system and leaves the password', async () => {
      const user = await newUser('platform_admin');
      const { agent, secret } = await enrolApp(user);
      const before = await User.findById(user._id);

      const dry = await resetTwoFactorForUsername(user.username, { confirm: false });
      expect(dry).toMatchObject({ ok: true, applied: false, found: { app: true, email: false } });
      expect((await User.findById(user._id)).twoFactor.app.enabled).toBe(true);
      expect((await get(agent, `${BASE}/me`)).status).toBe(200);

      const done = await resetTwoFactorForUsername(user.username, { confirm: true });
      expect(done).toMatchObject({ ok: true, applied: true });
      expect(JSON.stringify(done)).not.toContain(secret);
      const after = await User.findById(user._id).select('+twoFactor.recoveryCodes +twoFactor.app.secret');
      expect(after.twoFactor.enabled).toBe(false);
      expect(after.twoFactor.app.secret).toBeUndefined();
      expect(after.twoFactor.recoveryCodes).toHaveLength(0);
      expect(after.sessionVersion).toBe(before.sessionVersion + 1);
      expect(after.password).toBe(before.password);
      expect((await get(agent, `${BASE}/me`)).status).toBe(401);
      const row = await AuditLog.findOne({ entityId: user._id, source: 'system', action: 'user.two_factor_reset' });
      expect(row).toBeTruthy();
      expect(row.meta).toEqual({ method: 'all', by: 'system' });
      expect(row.performedBy).toBeNull();
      expect(JSON.stringify(row.toObject())).not.toContain(secret);
    });

    it('refuses other roles and unknown users', async () => {
      const officer = await newUser();
      expect((await resetTwoFactorForUsername(officer.username, { confirm: true })).ok).toBe(false);
      expect((await resetTwoFactorForUsername('nobody_here', { confirm: true })).ok).toBe(false);
      expect((await resetTwoFactorForUsername('', { confirm: true })).ok).toBe(false);
    });
  });

  describe('turning off the last method', () => {
    it('is refused for a required officer but allowed with a second method', async () => {
      await setSwitch(true);
      process.env.TWO_FACTOR_ENFORCED = 'true';
      const user = await newUser();
      const { agent, recoveryCodes } = await enrolApp(user);

      const refused = await post(agent, `${TF}/disable`, { password: PASSWORD, method: 'app', code: recoveryCodes[0] });
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('TWO_FACTOR_REQUIRED');
      expect((await User.findById(user._id)).twoFactor.app.enabled).toBe(true);

      await seedEmailOn(user);
      const ok = await post(agent, `${TF}/disable`, { password: PASSWORD, method: 'app', code: recoveryCodes[1] });
      expect(ok.status).toBe(200);
      // Now email is the last one
      const again = await post(agent, `${TF}/disable`, { password: PASSWORD, method: 'email', code: recoveryCodes[2] });
      expect(again.status).toBe(403);
    });

    it('a required platform_admin cannot turn off the app even with email on, but can turn off email', async () => {
      process.env.TWO_FACTOR_ENFORCED = 'true';
      const user = await newUser('platform_admin');
      const { agent, recoveryCodes } = await enrolApp(user);
      await seedEmailOn(user);
      const refused = await post(agent, `${TF}/disable`, { password: PASSWORD, method: 'app', code: recoveryCodes[0] });
      expect(refused.status).toBe(403);
      const ok = await post(agent, `${TF}/disable`, { password: PASSWORD, method: 'email', code: recoveryCodes[1] });
      expect(ok.status).toBe(200);
    });

    it('is allowed when nothing requires two-factor', async () => {
      const user = await newUser();
      const { agent, recoveryCodes } = await enrolApp(user);
      const ok = await post(agent, `${TF}/disable`, { password: PASSWORD, method: 'app', code: recoveryCodes[0] });
      expect(ok.status).toBe(200);
    });
  });

  describe('admin reset', () => {
    const reset = (asHeader, target) =>
      request(app).post(`/api/users/${target._id}/two-factor/reset`).set('X-Forwarded-For', nextIp()).set(asHeader).send({});

    it('lets a lender_admin reset an officer: methods cleared, sessions ended, audited, emailed, password kept', async () => {
      const user = await newUser();
      const { agent, secret } = await enrolApp(user);
      await User.updateOne({ _id: user._id }, { $set: { 'twoFactor.app.pendingSecret': 'x', 'twoFactor.email.codeHash': 'y' } });
      const before = await User.findById(user._id);

      const res = await reset(await authHeader(fx.lenderAdminA), user);
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain(secret);

      const after = await User.findById(user._id).select('+twoFactor.recoveryCodes +twoFactor.app.secret +twoFactor.app.pendingSecret +twoFactor.email.codeHash');
      expect(after.twoFactor.enabled).toBe(false);
      expect(after.twoFactor.app.enabled).toBe(false);
      expect(after.twoFactor.email.enabled).toBe(false);
      expect(after.twoFactor.app.secret).toBeUndefined();
      expect(after.twoFactor.app.pendingSecret).toBeUndefined();
      expect(after.twoFactor.email.codeHash).toBeUndefined();
      expect(after.twoFactor.recoveryCodes).toHaveLength(0);
      expect(after.twoFactor.preferredMethod).toBeUndefined();
      expect(after.sessionVersion).toBe(before.sessionVersion + 1);
      expect(after.password).toBe(before.password);

      expect((await get(agent, `${BASE}/me`)).status).toBe(401);
      const row = await AuditLog.findOne({ entityId: user._id, action: 'user.two_factor_reset', 'meta.by': 'admin' });
      expect(row).toBeTruthy();
      expect(row.meta).toEqual({ method: 'all', by: 'admin' });
      expect(row.performedBy.toString()).toBe(fx.lenderAdminA._id.toString());
      expect(JSON.stringify(row.toObject())).not.toContain(secret);
      expect(emailsTo(user.email).filter((m) => m.subject.includes('reset'))).toHaveLength(1);

      // Signs in with the password alone now
      const signIn = await post(request.agent(app), `${BASE}/login`, { username: user.username, password: PASSWORD });
      expect(signIn.status).toBe(200);
      expect(signIn.body.twoFactorRequired).toBeUndefined();
    });

    it('lets a platform_admin reset a lender_admin', async () => {
      const target = await newUser('lender_admin');
      expect((await reset(await authHeader(fx.platformAdmin), target)).status).toBe(200);
    });

    it('refuses peers, seniors, oneself, other tenants and unauthorised roles', async () => {
      const peerAdmin = await newUser('lender_admin');
      const otherPlatform = await newUser('platform_admin');
      const adminHeader = await authHeader(fx.lenderAdminA);
      expect((await reset(adminHeader, peerAdmin)).status).toBe(403);
      expect((await reset(adminHeader, otherPlatform)).status).toBe(403);
      expect((await reset(adminHeader, fx.lenderAdminA)).status).toBe(403);
      expect((await reset(adminHeader, fx.lenderOfficerB)).status).toBe(403);
      expect((await reset(adminHeader, fx.employerAdminB)).status).toBe(403);
      const platformHeader = await authHeader(fx.platformAdmin);
      expect((await reset(platformHeader, otherPlatform)).status).toBe(403);
      expect((await reset(platformHeader, fx.platformAdmin)).status).toBe(403);

      const target = await newUser();
      expect((await reset(await authHeader(fx.lenderOfficerA), target)).status).toBe(403);
      expect((await reset(await authHeader(fx.employerAdminA), target)).status).toBe(403);
      expect((await reset(await authHeader(fx.borrowerA), target)).status).toBe(403);
      // An in-tenant employer client is within reach and junior
      expect((await reset(adminHeader, fx.employerAdminA)).status).toBe(200);
    });

    it('returns 400 for a malformed id and 404 for an unknown one', async () => {
      const header = await authHeader(fx.lenderAdminA);
      const bad = await request(app).post('/api/users/not-an-id/two-factor/reset').set('X-Forwarded-For', nextIp()).set(header).send({});
      expect(bad.status).toBe(400);
      const missing = await request(app).post('/api/users/64b000000000000000000000/two-factor/reset').set('X-Forwarded-For', nextIp()).set(header).send({});
      expect(missing.status).toBe(404);
    });

    it('sends a required user to setup after the reset', async () => {
      await setSwitch(true);
      process.env.TWO_FACTOR_ENFORCED = 'true';
      const user = await newUser();
      await enrolApp(user);
      process.env.TWO_FACTOR_ENFORCED = 'false'; // the admin cookie below is cached; keep it unaffected
      expect((await reset(await authHeader(fx.lenderAdminA), user)).status).toBe(200);
      process.env.TWO_FACTOR_ENFORCED = 'true';
      const agent = await login(user);
      expect((await get(agent, '/api/loans')).body.code).toBe('TWO_FACTOR_SETUP_REQUIRED');
    });
  });

  describe('changing the email address (D18)', () => {
    const adminPut = async (target, body) =>
      request(app).put(`/api/users/${target._id}`).set('X-Forwarded-For', nextIp()).set(await authHeader(fx.lenderAdminA)).send(body);

    it('turns email off, tells the old address and leaves the app on', async () => {
      const user = await newUser();
      await enrolApp(user);
      await seedEmailOn(user);
      await User.updateOne({ _id: user._id }, { $set: { 'twoFactor.email.codeHash': 'h', 'twoFactor.email.codePurpose': 'manage', 'twoFactor.email.codeExpiresAt': new Date(Date.now() + 60000) } });
      const oldAddress = user.email;

      const res = await adminPut(user, { email: 'moved1@example.com' });
      expect(res.status).toBe(200);
      expect(res.body.data.user.twoFactor).toMatchObject({ enabled: true, preferredMethod: 'app', email: { enabled: false }, app: { enabled: true } });

      const after = await User.findById(user._id).select('+twoFactor.email.codeHash +twoFactor.recoveryCodes');
      expect(after.email).toBe('moved1@example.com');
      expect(after.twoFactor.email.enabled).toBe(false);
      expect(after.twoFactor.email.codeHash).toBeUndefined();
      expect(after.twoFactor.app.enabled).toBe(true);
      expect(after.twoFactor.recoveryCodes.length).toBe(10);
      expect(emailsTo(oldAddress).filter((m) => m.subject.includes('email address'))).toHaveLength(1);
      expect(emailsTo('moved1@example.com')).toHaveLength(0);
      const row = await AuditLog.findOne({ entityId: user._id, action: 'user.two_factor_disabled', 'meta.reason': 'email_changed' });
      expect(row.meta).toEqual({ method: 'email', reason: 'email_changed' });
      expect(JSON.stringify(row.toObject())).not.toContain('moved1@example.com');
    });

    it('clears the recovery codes when email was the only method', async () => {
      const user = await newUser();
      await seedEmailOn(user);
      await User.updateOne({ _id: user._id }, { $set: { 'twoFactor.preferredMethod': 'email', 'twoFactor.recoveryCodes': ['a', 'b'] } });
      expect((await adminPut(user, { email: 'moved2@example.com' })).status).toBe(200);
      const after = await User.findById(user._id).select('+twoFactor.recoveryCodes');
      expect(after.twoFactor.enabled).toBe(false);
      expect(after.twoFactor.preferredMethod).toBeUndefined();
      expect(after.twoFactor.recoveryCodes).toHaveLength(0);
    });

    it('sends a required user with no method left to setup', async () => {
      await setSwitch(true);
      process.env.TWO_FACTOR_ENFORCED = 'true';
      const user = await newUser();
      const agent = await login(user);
      await seedEmailOn(user);
      expect((await get(agent, '/api/loans')).status).toBe(200);
      process.env.TWO_FACTOR_ENFORCED = 'false';
      expect((await adminPut(user, { email: 'moved3@example.com' })).status).toBe(200);
      process.env.TWO_FACTOR_ENFORCED = 'true';
      expect((await get(agent, '/api/loans')).body.code).toBe('TWO_FACTOR_SETUP_REQUIRED');
    });

    it('drops a pending enable code even when the method is off, and leaves the method alone when the email is unchanged', async () => {
      const pending = await newUser();
      await User.updateOne({ _id: pending._id }, { $set: { 'twoFactor.email.codeHash': 'h', 'twoFactor.email.codePurpose': 'enable', 'twoFactor.email.codeExpiresAt': new Date(Date.now() + 60000) } });
      expect((await adminPut(pending, { email: 'moved4@example.com' })).status).toBe(200);
      const raw = await User.collection.findOne({ _id: pending._id });
      expect(raw.twoFactor.email.codeHash).toBeUndefined();
      expect(sendEmail).not.toHaveBeenCalled();

      const keeper = await newUser();
      await seedEmailOn(keeper);
      expect((await adminPut(keeper, { firstName: 'Renamed' })).status).toBe(200);
      expect((await User.findById(keeper._id)).twoFactor.email.enabled).toBe(true);
    });

    it('turns the email method off when a user becomes platform_admin', async () => {
      const user = await newUser();
      await seedEmailOn(user);
      const res = await request(app).put(`/api/users/${user._id}`).set('X-Forwarded-For', nextIp())
        .set(await authHeader(fx.platformAdmin)).send({ role: 'platform_admin' });
      expect(res.status).toBe(200);
      expect((await User.findById(user._id)).twoFactor.email.enabled).toBe(false);
    });
  });

  describe('changing your own email', () => {
    it('needs the current password', async () => {
      const user = await newUser();
      const agent = await login(user);
      const none = await put(agent, `/api/users/${user._id}`, { email: 'selfmove1@example.com' });
      expect(none.status).toBe(400);
      expect(none.body.code).toBe('PASSWORD_INCORRECT');
      const wrong = await put(agent, `/api/users/${user._id}`, { email: 'selfmove1@example.com', currentPassword: 'Wrong123!Wrong' });
      expect(wrong.status).toBe(400);
      expect(wrong.body.code).toBe('PASSWORD_INCORRECT');
      expect((await User.findById(user._id)).email).toBe(user.email);

      const ok = await put(agent, `/api/users/${user._id}`, { email: 'selfmove1@example.com', currentPassword: PASSWORD });
      expect(ok.status).toBe(200);
      expect((await User.findById(user._id)).email).toBe('selfmove1@example.com');
    });

    it('does not ask for the password when the email is not changing', async () => {
      const user = await newUser();
      const agent = await login(user);
      expect((await put(agent, `/api/users/${user._id}`, { firstName: 'Same' })).status).toBe(200);
    });

    it('limits password guesses on the email change', async () => {
      const user = await newUser();
      const agent = await login(user);
      for (let i = 0; i < 5; i += 1) {
        expect((await put(agent, `/api/users/${user._id}`, { email: 'selfmove2@example.com', currentPassword: 'Nope123!Nope1' })).status).toBe(400);
      }
      const locked = await put(agent, `/api/users/${user._id}`, { email: 'selfmove2@example.com', currentPassword: PASSWORD });
      expect(locked.status).toBe(429);
    });

    it('also turns the email method off', async () => {
      const user = await newUser();
      const { agent } = await enrolApp(user);
      await seedEmailOn(user);
      const res = await put(agent, `/api/users/${user._id}`, { email: 'selfmove3@example.com', currentPassword: PASSWORD });
      expect(res.status).toBe(200);
      const after = await User.findById(user._id);
      expect(after.twoFactor.email.enabled).toBe(false);
      expect(after.twoFactor.app.enabled).toBe(true);
    });
  });

  describe('after the B4 security review', () => {
    const adminPut = async (target, body, who = fx.lenderAdminA) =>
      request(app).put(`/api/users/${target._id}`).set('X-Forwarded-For', nextIp()).set(await authHeader(who)).send(body);

    it('a failed save leaves the email address and the email method as they were, with no audit or notice', async () => {
      const user = await newUser();
      await enrolApp(user);
      await seedEmailOn(user);
      const oldAddress = user.email;
      jest.spyOn(User.prototype, 'save').mockRejectedValueOnce(new Error('write failed'));
      const res = await adminPut(user, { email: 'neverlands@example.com' });
      expect(res.status).toBe(500);
      jest.restoreAllMocks();
      const after = await User.findById(user._id);
      expect(after.email).toBe(oldAddress);
      expect(after.twoFactor.email.enabled).toBe(true);
      expect(await AuditLog.countDocuments({ entityId: user._id, action: 'user.two_factor_disabled' })).toBe(0);
      expect(emailsTo(oldAddress).filter((m) => m.subject.includes('email address'))).toHaveLength(0);
    });

    it('a duplicate address is refused and leaves the email method on', async () => {
      const user = await newUser();
      const other = await newUser();
      await seedEmailOn(user);
      const res = await adminPut(user, { email: other.email });
      expect(res.status).toBe(400);
      expect((await User.findById(user._id)).twoFactor.email.enabled).toBe(true);
    });

    it('two parallel disables with both methods on cannot both succeed when required', async () => {
      await setSwitch(true);
      process.env.TWO_FACTOR_ENFORCED = 'true';
      const user = await newUser();
      const { agent: a1 } = await enrolApp(user);
      await seedEmailOn(user);
      const a2 = await login(user);
      const [r1, r2] = await Promise.all([
        post(a1, `${TF}/disable`, { password: PASSWORD, method: 'app', code: 'x' }),
        post(a2, `${TF}/disable`, { password: PASSWORD, method: 'email', code: 'x' })
      ]);
      // Codes are wrong here, so neither may change anything; the real race is covered below with valid recovery codes
      expect([r1.status, r2.status]).not.toContain(200);
      const after = await User.findById(user._id);
      expect(after.twoFactor.app.enabled).toBe(true);
      expect(after.twoFactor.email.enabled).toBe(true);
    });

    it('with valid codes, parallel disables of the two methods leave one on for a required user', async () => {
      await setSwitch(true);
      process.env.TWO_FACTOR_ENFORCED = 'true';
      const user = await newUser();
      const { agent: a1, recoveryCodes } = await enrolApp(user);
      const a2 = a1; // same session, two requests at once
      await seedEmailOn(user);
      const [r1, r2] = await Promise.all([
        post(a1, `${TF}/disable`, { password: PASSWORD, method: 'app', code: recoveryCodes[0] }),
        post(a2, `${TF}/disable`, { password: PASSWORD, method: 'email', code: recoveryCodes[1] })
      ]);
      const statuses = [r1.status, r2.status].sort();
      expect(statuses).toEqual([200, 403]);
      const after = await User.findById(user._id);
      expect(after.twoFactor.enabled).toBe(true);
      expect([after.twoFactor.app.enabled, after.twoFactor.email.enabled].filter(Boolean)).toHaveLength(1);
      const refused = [r1, r2].find((r) => r.status === 403);
      expect(refused.body.code).toBe('TWO_FACTOR_REQUIRED');
    });

    it('caches the company switch for 60 seconds and clears it when the switch is changed', async () => {
      await setSwitch(false);
      process.env.TWO_FACTOR_ENFORCED = 'true';
      const user = await newUser();
      const agent = await login(user);
      expect((await get(agent, '/api/loans')).status).toBe(200); // looked up and cached as not required
      // Direct write bypasses the route: the cached value is still served
      await Company.collection.updateOne({ _id: fx.lenderA._id }, { $set: { 'security.requireTwoFactor': true } });
      expect((await get(agent, '/api/loans')).status).toBe(200);
      // Changing the switch through the route clears the entry at once
      const platform = await authHeader(fx.platformAdmin);
      const spy = jest.spyOn(Company, 'findById');
      process.env.TWO_FACTOR_ENFORCED = 'false'; // the cached platform_admin cookie is not enrolled
      const on = await request(app).put(`/api/companies/${fx.lenderA._id}/security`).set(platform).send({ requireTwoFactor: false });
      expect(on.status).toBe(200);
      const off = await request(app).put(`/api/companies/${fx.lenderA._id}/security`).set(platform).send({ requireTwoFactor: true });
      expect(off.status).toBe(200);
      process.env.TWO_FACTOR_ENFORCED = 'true';
      spy.mockClear();
      expect((await get(agent, '/api/loans')).body.code).toBe('TWO_FACTOR_SETUP_REQUIRED');
      expect(spy).toHaveBeenCalled();
    });

    it('does not cache a failed lookup', async () => {
      await setSwitch(true);
      process.env.TWO_FACTOR_ENFORCED = 'true';
      const agent = await login(await newUser());
      clearTwoFactorCache();
      jest.spyOn(Company, 'findById').mockImplementationOnce(() => ({
        select: () => ({ lean: () => Promise.reject(new Error('db down')) })
      }));
      expect((await get(agent, '/api/loans')).status).toBe(503);
      expect((await get(agent, '/api/loans')).body.code).toBe('TWO_FACTOR_SETUP_REQUIRED');
    });

    it('changing a user to borrower clears every method, the recovery codes and pending state, and audits a reset', async () => {
      const user = await newUser('lender_officer', { nrc: '998877/66/5' });
      await User.updateOne({ _id: user._id }, { $set: { nrc: '998877/66/5' } });
      await enrolApp(user);
      await seedEmailOn(user);
      await User.updateOne({ _id: user._id }, { $set: { 'twoFactor.email.codeHash': 'h', 'twoFactor.email.codePurpose': 'manage', 'twoFactor.email.codeExpiresAt': new Date(Date.now() + 60000) } });
      const res = await adminPut(user, { role: 'borrower' });
      expect(res.status).toBe(200);
      const after = await User.findById(user._id).select('+twoFactor.recoveryCodes +twoFactor.app.secret +twoFactor.email.codeHash');
      expect(after.role).toBe('borrower');
      expect(after.twoFactor.enabled).toBe(false);
      expect(after.twoFactor.app.enabled).toBe(false);
      expect(after.twoFactor.email.enabled).toBe(false);
      expect(after.twoFactor.app.secret).toBeUndefined();
      expect(after.twoFactor.email.codeHash).toBeUndefined();
      expect(after.twoFactor.recoveryCodes).toHaveLength(0);
      const row = await AuditLog.findOne({ entityId: user._id, action: 'user.two_factor_reset', 'meta.reason': 'role_changed' });
      expect(row).toBeTruthy();
      expect(row.meta).toEqual({ method: 'all', reason: 'role_changed' });
    });

    it('refuses odd path spellings for a required, unenrolled user', async () => {
      await setSwitch(true);
      process.env.TWO_FACTOR_ENFORCED = 'true';
      const agent = await login(await newUser());
      const code = async (url) => (await get(agent, url)).body.code;
      expect(await code('/API/loans')).toBe('TWO_FACTOR_SETUP_REQUIRED');
      expect(await code('/api/authx')).toBe('TWO_FACTOR_SETUP_REQUIRED');
      // Stays under /api/public as far as Express is concerned, so it never reaches the loans router
      const dots = await get(agent, '/api/public/../loans');
      expect(dots.status).toBe(404);
      expect(dots.body.data).toBeUndefined();
      expect((await get(agent, '/api/health/')).status).not.toBe(403);
      expect(await code('/api/health/')).not.toBe('TWO_FACTOR_SETUP_REQUIRED');
    });

    it('an employer_admin changing their own email needs the current password', async () => {
      const user = await createUser({ username: 'poleadm', role: 'employer_admin', company: fx.employerA._id });
      const agent = await login(user);
      const none = await put(agent, `/api/users/${user._id}`, { email: 'empmove@example.com' });
      expect(none.status).toBe(400);
      expect(none.body.code).toBe('PASSWORD_INCORRECT');
      expect((await User.findById(user._id)).email).toBe(user.email);
      const ok = await put(agent, `/api/users/${user._id}`, { email: 'empmove@example.com', currentPassword: PASSWORD });
      expect(ok.status).toBe(200);
    });

    it('a platform_admin changing another platform_admin email follows the seniority rule and leaves the app method on', async () => {
      const target = await newUser('platform_admin');
      await enrolApp(target);
      const before = (await User.findById(target._id)).email;
      const res = await adminPut(target, { email: 'padmove@example.com' }, fx.platformAdmin);
      const after = await User.findById(target._id);
      expect(after.twoFactor.app.enabled).toBe(true);
      if (res.status === 200) expect(after.email).toBe('padmove@example.com');
      else expect(after.email).toBe(before);
      expect(res.status).toBe(200);
    });
  });
});
