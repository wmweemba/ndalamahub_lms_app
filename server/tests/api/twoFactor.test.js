const crypto = require('crypto');

// Set before anything reads the key. A fixed random 32-byte value for this file only.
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
const AuditLog = require('../../models/AuditLog');
const { sendEmail } = require('../../utils/email');
const totp = require('../../utils/totp');
const { hashEmailCode } = require('../../utils/emailCodes');
const { generatePasswordResetToken } = require('../../utils/auth');
const { hashRecoveryCode } = require('../../utils/twoFactorCrypto');

const BASE = '/api/auth';
const TF = `${BASE}/two-factor`;
let ipCounter = 0;
const nextIp = () => `10.1.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;
// A fresh client address per request keeps the global /api/auth limit and the IP-keyed login limit out of the way.
const post = (agent, url, body) => agent.post(url).set('X-Forwarded-For', nextIp()).send(body);
const put = (agent, url, body) => agent.put(url).set('X-Forwarded-For', nextIp()).send(body);
const get = (agent, url) => agent.get(url).set('X-Forwarded-For', nextIp());

const currentStep = () => Math.floor(Date.now() / 1000 / 30);
const codeNow = (secret) => totp.codeAt(secret, currentStep());
const resetStep = (user) => User.updateOne({ _id: user._id }, { $unset: { 'twoFactor.app.lastUsedStep': '' } });

const clearCooldown = (user) =>
  User.updateOne({ _id: user._id }, { $set: { 'twoFactor.email.sentAt': new Date(Date.now() - 120000) } });
const emailsTo = () => sendEmail.mock.calls.map((c) => c[0]);
const lastCode = () => {
  const mails = emailsTo().filter((m) => m.subject === 'Your NdalamaHub verification code');
  const m = mails[mails.length - 1];
  const match = m && /<strong>(\d{6})<\/strong>/.exec(m.html);
  return match ? match[1] : null;
};

describe('Two-step sign-in and enrolment (B3)', () => {
  let fx;
  let n = 0;
  const newUser = (role = 'lender_officer', extra = {}) => {
    n += 1;
    return createUser({
      username: `tfuser${n}`,
      role,
      company: role === 'platform_admin' ? fx.lenderA._id : fx.lenderA._id,
      ...extra
    });
  };

  const login = (user, agent = request.agent(app)) =>
    post(agent, `${BASE}/login`, { username: user.username, password: PASSWORD }).then((res) => ({ agent, res }));

  // Enrol the authenticator app over HTTP. Returns the signed-in agent, the plain secret and the recovery codes.
  async function enrolApp(user) {
    const { agent } = await login(user);
    const setup = await post(agent, `${TF}/app/setup`, { password: PASSWORD });
    expect(setup.status).toBe(200);
    const enable = await post(agent, `${TF}/app/enable`, { code: codeNow(setup.body.secret) });
    expect(enable.status).toBe(200);
    return { agent, secret: setup.body.secret, recoveryCodes: enable.body.recoveryCodes };
  }

  // Turn the email method on directly in the database (tests of sign-in, not of enrolment).
  const seedEmailOn = (user) =>
    User.updateOne(
      { _id: user._id },
      { $set: { 'twoFactor.enabled': true, 'twoFactor.email.enabled': true, 'twoFactor.preferredMethod': 'email' } }
    );

  beforeAll(async () => {
    await db.connect();
    fx = await seedTwoTenants();
  });
  afterAll(async () => {
    await db.disconnect();
  });
  beforeEach(() => {
    process.env.TWO_FACTOR_ENC_KEY = TEST_KEY;
    sendEmail.mockReset();
    sendEmail.mockResolvedValue({ sent: true });
  });

  describe('two-factor off', () => {
    it('signs in exactly as before', async () => {
      const user = await newUser();
      const { res } = await login(user);
      expect(res.status).toBe(200);
      expect(res.body.twoFactorRequired).toBeUndefined();
      expect(res.body.user.username).toBe(user.username);
    });
  });

  describe('authenticator app', () => {
    it('enrols, returns recovery codes once, then needs both steps to sign in', async () => {
      const user = await newUser();
      const { secret, recoveryCodes, agent } = await enrolApp(user);
      expect(recoveryCodes).toHaveLength(10);

      const status = await get(agent, `${TF}/status`);
      expect(status.body).toMatchObject({ enabled: true, preferredMethod: 'app', recoveryCodesLeft: 10, required: false });
      expect(status.body.app.enabled).toBe(true);

      // Password alone gives nothing
      const signedInBefore = await AuditLog.countDocuments({ entityId: user._id, action: 'auth.signed_in' });
      const second = request.agent(app);
      const first = await login(user, second);
      expect(first.res.status).toBe(200);
      expect(first.res.body.twoFactorRequired).toBe(true);
      expect(first.res.body.methods).toEqual(['app']);
      expect(first.res.body.user).toBeUndefined();
      expect(first.res.headers['cache-control']).toMatch(/no-store/);
      expect((await get(second, `${BASE}/me`)).status).toBe(401);
      expect(await AuditLog.countDocuments({ entityId: user._id, action: 'auth.signed_in' })).toBe(signedInBefore);

      await resetStep(user);
      const done = await post(second, `${BASE}/login/two-factor`, { method: 'app', code: codeNow(secret) });
      expect(done.status).toBe(200);
      expect(done.body.user.username).toBe(user.username);
      expect((await get(second, `${BASE}/me`)).status).toBe(200);
      expect(await AuditLog.countDocuments({ entityId: user._id, action: 'auth.signed_in' })).toBe(signedInBefore + 1);
      const row = await AuditLog.findOne({ entityId: user._id, action: 'auth.signed_in', 'meta.method': 'app' });
      expect(row).toBeTruthy();
      expect(await AuditLog.countDocuments({ entityId: user._id, action: 'user.two_factor_enabled' })).toBe(1);
    });

    it('refuses wrong, expired and replayed codes, and logs the failure', async () => {
      const user = await newUser();
      const { secret } = await enrolApp(user);
      await resetStep(user);

      const a = (await login(user)).agent;
      const wrong = await post(a, `${BASE}/login/two-factor`, { method: 'app', code: '000000' === codeNow(secret) ? '111111' : '000000' });
      expect(wrong.status).toBe(401);
      expect(wrong.body.code).toBe('TWO_FACTOR_INVALID');
      expect(await AuditLog.countDocuments({ entityId: user._id, action: 'auth.sign_in_failed' })).toBeGreaterThanOrEqual(1);

      const old = await post(a, `${BASE}/login/two-factor`, { method: 'app', code: totp.codeAt(secret, currentStep() - 3) });
      expect(old.status).toBe(401);

      const ok = await post(a, `${BASE}/login/two-factor`, { method: 'app', code: codeNow(secret) });
      expect(ok.status).toBe(200);

      // Same code again on a new sign-in: replay
      const b = (await login(user)).agent;
      const replay = await post(b, `${BASE}/login/two-factor`, { method: 'app', code: codeNow(secret) });
      expect(replay.status).toBe(401);
    });

    it('refuses the sixth attempt, even from a different IP and with the right code', async () => {
      const user = await newUser();
      const { secret } = await enrolApp(user);
      await resetStep(user);
      const a = (await login(user)).agent;
      for (let i = 0; i < 5; i += 1) {
        const r = await post(a, `${BASE}/login/two-factor`, { method: 'app', code: '123456' === codeNow(secret) ? '654321' : '123456' });
        expect(r.status).toBe(401);
      }
      const sixth = await post(a, `${BASE}/login/two-factor`, { method: 'app', code: codeNow(secret) });
      expect(sixth.status).toBe(429);
      // A fresh sign-in from another address is still limited: the key is the user
      const b = (await login(user)).agent;
      const other = await post(b, `${BASE}/login/two-factor`, { method: 'app', code: codeNow(secret) });
      expect(other.status).toBe(429);
    });

    it('rejects setup with the wrong password, a second setup, and an expired pending secret', async () => {
      const user = await newUser();
      const { agent } = await login(user);
      expect((await post(agent, `${TF}/app/setup`, { password: 'nope' })).status).toBe(400);
      const setup = await post(agent, `${TF}/app/setup`, { password: PASSWORD });
      expect(setup.headers['cache-control']).toMatch(/no-store/);
      expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
      await User.updateOne({ _id: user._id }, { $set: { 'twoFactor.app.pendingAt': new Date(Date.now() - 16 * 60 * 1000) } });
      const late = await post(agent, `${TF}/app/enable`, { code: codeNow(setup.body.secret) });
      expect(late.status).toBe(400);
      expect(late.body.code).toBe('TWO_FACTOR_SETUP_EXPIRED');

      const done = await enrolApp(await newUser());
      expect((await post(done.agent, `${TF}/app/setup`, { password: PASSWORD })).status).toBe(400);
    });

    it('borrowers cannot use any enrolment route', async () => {
      const header = await authHeader(fx.borrowerA);
      const res = await request(app).get(`${TF}/status`).set(header);
      expect(res.status).toBe(403);
      const res2 = await request(app).post(`${TF}/app/setup`).set(header).send({ password: PASSWORD });
      expect(res2.status).toBe(403);
    });

    it('enabling ends other sessions but keeps this one', async () => {
      const user = await newUser();
      const other = (await login(user)).agent;
      const { agent } = await enrolApp(user);
      expect((await get(agent, `${BASE}/me`)).status).toBe(200);
      expect((await get(other, `${BASE}/me`)).status).toBe(401);
    });
  });

  describe('recovery codes', () => {
    it('works once, and two parallel uses give one success', async () => {
      const user = await newUser();
      const { recoveryCodes } = await enrolApp(user);

      const a = (await login(user)).agent;
      const b = (await login(user)).agent;
      const results = await Promise.all([
        post(a, `${BASE}/login/two-factor`, { recoveryCode: recoveryCodes[0] }),
        post(b, `${BASE}/login/two-factor`, { recoveryCode: recoveryCodes[0] })
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 401]);

      const c = (await login(user)).agent;
      expect((await post(c, `${BASE}/login/two-factor`, { recoveryCode: recoveryCodes[0] })).status).toBe(401);
      const d = (await login(user)).agent;
      const second = await post(d, `${BASE}/login/two-factor`, { recoveryCode: recoveryCodes[1].toLowerCase().replace(/-/g, '') });
      expect(second.status).toBe(200);

      const status = await get(d, `${TF}/status`);
      expect(status.body.recoveryCodesLeft).toBe(8);
      expect(await AuditLog.countDocuments({ entityId: user._id, action: 'user.recovery_code_used' })).toBe(2);
      expect(emailsTo().some((m) => /recovery code was used/.test(m.subject))).toBe(true);
    });

    it('regenerating replaces the old codes', async () => {
      const user = await newUser();
      const { agent, recoveryCodes, secret } = await enrolApp(user);
      await resetStep(user);
      const fresh = await post(agent, `${TF}/recovery-codes`, { password: PASSWORD, code: totp.codeAt(secret, currentStep() + 1) });
      expect(fresh.status).toBe(200);
      expect(fresh.body.recoveryCodes).toHaveLength(10);
      expect(fresh.headers['cache-control']).toMatch(/no-store/);
      const a = (await login(user)).agent;
      expect((await post(a, `${BASE}/login/two-factor`, { recoveryCode: recoveryCodes[0] })).status).toBe(401);
      const b = (await login(user)).agent;
      expect((await post(b, `${BASE}/login/two-factor`, { recoveryCode: fresh.body.recoveryCodes[0] })).status).toBe(200);
    });
  });

  describe('email codes', () => {
    async function enrolEmail(user) {
      const { agent } = await login(user);
      const setup = await post(agent, `${TF}/email/setup`, { password: PASSWORD });
      expect(setup.status).toBe(200);
      expect(setup.body.emailHint).toMatch(/\*\*\*/);
      const code = lastCode();
      expect(JSON.stringify(setup.body)).not.toContain(code);
      const enable = await post(agent, `${TF}/email/enable`, { code });
      return { agent, enable };
    }

    it('full flow: enrol, sign in with a code, never see the code in a response', async () => {
      const user = await newUser();
      const { enable } = await enrolEmail(user);
      expect(enable.status).toBe(200);
      expect(enable.body.recoveryCodes).toHaveLength(10);

      const a = request.agent(app);
      const first = await login(user, a);
      expect(first.res.body).toMatchObject({ twoFactorRequired: true, methods: ['email'], preferredMethod: 'email' });
      expect(first.res.body.emailHint).toMatch(/^t\*\*\*/);
      // The code is only sent when asked for
      sendEmail.mockClear();
      expect(sendEmail).not.toHaveBeenCalled();
      await clearCooldown(user);

      const send = await post(a, `${BASE}/login/two-factor/email`, {});
      expect(send.status).toBe(200);
      expect(send.body.sent).toBe(true);
      const code = lastCode();
      const bodies = JSON.stringify([first.res.body, send.body]);
      expect(bodies).not.toContain(code);
      expect(sendEmail.mock.calls[0][0].html).toMatch(/Never share this code/);
      expect(sendEmail.mock.calls[0][0].html).not.toMatch(/href=/);

      const done = await post(a, `${BASE}/login/two-factor`, { method: 'email', code });
      expect(done.status).toBe(200);
      expect(JSON.stringify(done.body)).not.toContain(code);
      expect((await get(a, `${BASE}/me`)).status).toBe(200);

      // One use only
      const b = (await login(user)).agent;
      await clearCooldown(user);
      await post(b, `${BASE}/login/two-factor/email`, {});
      expect((await post(b, `${BASE}/login/two-factor`, { method: 'email', code })).status).toBe(401);

      // No code or hash in any audit row
      const rows = await AuditLog.find({ entityId: user._id });
      expect(JSON.stringify(rows)).not.toContain(code);
      expect(JSON.stringify(rows)).not.toMatch(/codeHash/);
    });

    it('an expired code is refused', async () => {
      const user = await newUser();
      await seedEmailOn(user);
      const a = (await login(user)).agent;
      await post(a, `${BASE}/login/two-factor/email`, {});
      const code = lastCode();
      await User.updateOne({ _id: user._id }, { $set: { 'twoFactor.email.codeExpiresAt': new Date(Date.now() - 1000) } });
      expect((await post(a, `${BASE}/login/two-factor`, { method: 'email', code })).status).toBe(401);
    });

    it('five wrong guesses kill the code; the sixth is refused even with the right one', async () => {
      const user = await newUser();
      await seedEmailOn(user);
      const a = (await login(user)).agent;
      await post(a, `${BASE}/login/two-factor/email`, {});
      const code = lastCode();
      const wrong = code === '000000' ? '111111' : '000000';
      for (let i = 0; i < 5; i += 1) {
        expect((await post(a, `${BASE}/login/two-factor`, { method: 'email', code: wrong })).status).toBe(401);
      }
      const dbUser = await User.findById(user._id).select('+twoFactor.email.codeHash');
      expect(dbUser.twoFactor.email.codeHash).toBeUndefined();
      expect((await post(a, `${BASE}/login/two-factor`, { method: 'email', code })).status).toBe(429);
    });

    it('resend inside 60 seconds is 429; the sixth send in an hour is 429', async () => {
      const user = await newUser();
      await seedEmailOn(user);
      const a = (await login(user)).agent;
      expect((await post(a, `${BASE}/login/two-factor/email`, {})).status).toBe(200);
      const again = await post(a, `${BASE}/login/two-factor/email`, {});
      expect(again.status).toBe(429);
      expect(again.body.resendAfter).toBeGreaterThan(0);
      expect(again.body.resendAfter).toBeLessThanOrEqual(60);

      const now = Date.now();
      await User.updateOne(
        { _id: user._id },
        {
          $set: {
            'twoFactor.email.sentAt': new Date(now - 2 * 60 * 1000),
            'twoFactor.email.sendTimes': [10, 9, 8, 7, 6].map((m) => new Date(now - m * 60 * 1000))
          }
        }
      );
      const capped = await post(a, `${BASE}/login/two-factor/email`, {});
      expect(capped.status).toBe(429);
      expect(capped.body.resendAfter).toBeGreaterThan(60);
    });

    it('an enable code does not work for sign-in', async () => {
      const user = await newUser();
      await seedEmailOn(user);
      await User.updateOne(
        { _id: user._id },
        {
          $set: {
            'twoFactor.email.codeHash': hashEmailCode('424242', user._id),
            'twoFactor.email.codePurpose': 'enable',
            'twoFactor.email.codeExpiresAt': new Date(Date.now() + 60000),
            'twoFactor.email.codeAttempts': 0
          }
        }
      );
      const a = (await login(user)).agent;
      expect((await post(a, `${BASE}/login/two-factor`, { method: 'email', code: '424242' })).status).toBe(401);
    });

    it('sent:false gives 503 and leaves the app and recovery codes usable', async () => {
      const user = await newUser();
      const { secret, recoveryCodes } = await enrolApp(user);
      await seedEmailOn(user);
      await resetStep(user);
      sendEmail.mockResolvedValue({ sent: false, reason: 'boom' });
      const a = (await login(user)).agent;
      const res = await post(a, `${BASE}/login/two-factor/email`, {});
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('TWO_FACTOR_EMAIL_UNAVAILABLE');
      const dbUser = await User.findById(user._id).select('+twoFactor.email.codeHash');
      expect(dbUser.twoFactor.email.codeHash).toBeUndefined();

      const ok = await post(a, `${BASE}/login/two-factor`, { method: 'app', code: codeNow(secret) });
      expect(ok.status).toBe(200);
      const b = (await login(user)).agent;
      expect((await post(b, `${BASE}/login/two-factor`, { recoveryCode: recoveryCodes[3] })).status).toBe(200);
    });

    it('platform_admin cannot enrol or sign in with email codes', async () => {
      const admin = await newUser('platform_admin');
      const { agent } = await login(admin);
      const setup = await post(agent, `${TF}/email/setup`, { password: PASSWORD });
      expect(setup.status).toBe(403);
      const status = await get(agent, `${TF}/status`);
      expect(status.body.email.available).toBe(false);

      // Even if the method were switched on in the database, it is not offered or accepted
      const { secret } = await enrolApp(admin);
      await seedEmailOn(admin);
      await resetStep(admin);
      const a = request.agent(app);
      const first = await login(admin, a);
      expect(first.res.body.methods).toEqual(['app']);
      expect(first.res.body.emailHint).toBeNull();
      expect((await post(a, `${BASE}/login/two-factor/email`, {})).status).toBe(400);
      expect((await post(a, `${BASE}/login/two-factor`, { method: 'email', code: '123456' })).status).toBe(400);
      expect((await post(a, `${BASE}/login/two-factor`, { method: 'app', code: codeNow(secret) })).status).toBe(200);
    });

    it('both methods on: either works, and turning one off leaves the other', async () => {
      const user = await newUser();
      const { agent, secret } = await enrolApp(user);
      const setup = await post(agent, `${TF}/email/setup`, { password: PASSWORD });
      expect(setup.status).toBe(200);
      const enable = await post(agent, `${TF}/email/enable`, { code: lastCode() });
      expect(enable.status).toBe(200);
      expect(enable.body.recoveryCodes).toBeUndefined(); // already issued with the app

      // Email path
      const a = request.agent(app);
      const first = await login(user, a);
      expect(first.res.body.methods).toEqual(['app', 'email']);
      sendEmail.mockClear();
      await clearCooldown(user);
      await post(a, `${BASE}/login/two-factor/email`, {});
      expect((await post(a, `${BASE}/login/two-factor`, { method: 'email', code: lastCode() })).status).toBe(200);

      // App path
      await resetStep(user);
      const b = (await login(user)).agent;
      expect((await post(b, `${BASE}/login/two-factor`, { method: 'app', code: codeNow(secret) })).status).toBe(200);

      // Turn the app off using its own code
      const c = request.agent(app);
      await login(user, c);
      await clearCooldown(user);
      await post(c, `${BASE}/login/two-factor/email`, {});
      expect((await post(c, `${BASE}/login/two-factor`, { method: 'email', code: lastCode() })).status).toBe(200);
      await User.updateOne({ _id: user._id }, { $unset: { 'twoFactor.app.lastUsedStep': '' } });
      const off = await post(c, `${TF}/disable`, { password: PASSWORD, method: 'app', code: codeNow(secret) });
      expect(off.status).toBe(200);
      expect(off.body.enabled).toBe(true);
      expect(await AuditLog.countDocuments({ entityId: user._id, action: 'user.two_factor_disabled' })).toBe(1);
      const row = await AuditLog.findOne({ entityId: user._id, action: 'user.two_factor_disabled' });
      expect(row.meta.method).toBe('app');

      const d = request.agent(app);
      const after = await login(user, d);
      expect(after.res.body.methods).toEqual(['email']);
      expect((await post(d, `${BASE}/login/two-factor`, { method: 'app', code: '123456' })).status).toBe(400);
    });

    it('turning off the last method clears recovery codes and returns sign-in to password only', async () => {
      const user = await newUser();
      const { agent, secret, recoveryCodes } = await enrolApp(user);
      await resetStep(user);
      const off = await post(agent, `${TF}/disable`, { password: PASSWORD, method: 'app', code: recoveryCodes[0] });
      expect(off.status).toBe(200);
      expect(off.body.enabled).toBe(false);
      const dbUser = await User.findById(user._id).select('+twoFactor.recoveryCodes');
      expect(dbUser.twoFactor.recoveryCodes).toHaveLength(0);
      expect(dbUser.twoFactor.enabled).toBe(false);
      const { res } = await login(user);
      expect(res.body.twoFactorRequired).toBeUndefined();
      expect(res.body.user).toBeTruthy();
      expect(secret).toBeTruthy();
    });
  });

  describe('pending state', () => {
    it('dies after a password reset by email, which never bypasses the second step', async () => {
      const user = await newUser();
      const { secret } = await enrolApp(user);
      const a = (await login(user)).agent;

      const { resetToken, hashedToken } = generatePasswordResetToken();
      await User.updateOne({ _id: user._id }, { passwordResetToken: hashedToken, passwordResetExpires: Date.now() + 600000 });
      const reset = await post(request.agent(app), `${BASE}/reset-password`, { token: resetToken, newPassword: 'Brand-new-pass-1!' });
      expect(reset.status).toBe(200);
      expect(reset.headers['set-cookie']).toBeUndefined();

      await resetStep(user);
      const res = await post(a, `${BASE}/login/two-factor`, { method: 'app', code: codeNow(secret) });
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('TWO_FACTOR_EXPIRED');

      const fresh = request.agent(app);
      const first = await post(fresh, `${BASE}/login`, { username: user.username, password: 'Brand-new-pass-1!' });
      expect(first.body.twoFactorRequired).toBe(true);
      expect((await get(fresh, `${BASE}/me`)).status).toBe(401);
    });

    it('dies after deactivation', async () => {
      const user = await newUser();
      const { secret } = await enrolApp(user);
      await resetStep(user);
      const a = (await login(user)).agent;
      await User.updateOne({ _id: user._id }, { isActive: false });
      const res = await post(a, `${BASE}/login/two-factor`, { method: 'app', code: codeNow(secret) });
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('TWO_FACTOR_EXPIRED');
    });

    it('expires after five minutes, and with no pending entry at all', async () => {
      const user = await newUser();
      const { secret } = await enrolApp(user);
      await resetStep(user);
      const a = (await login(user)).agent;
      const real = Date.now();
      const spy = jest.spyOn(Date, 'now').mockReturnValue(real + 6 * 60 * 1000);
      let res;
      try {
        res = await post(a, `${BASE}/login/two-factor`, { method: 'app', code: codeNow(secret) });
      } finally {
        spy.mockRestore();
      }
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('TWO_FACTOR_EXPIRED');

      const none = await post(request.agent(app), `${BASE}/login/two-factor`, { method: 'app', code: '123456' });
      expect(none.status).toBe(401);
      expect(none.body.code).toBe('TWO_FACTOR_EXPIRED');
    });
  });

  describe('no secret leaves the server', () => {
    it('is absent from login, /auth/me, GET /users and GET /users/:id', async () => {
      const user = await newUser();
      const { agent, secret, recoveryCodes } = await enrolApp(user);
      await post(agent, `${TF}/email/setup`, { password: PASSWORD });
      await post(agent, `${TF}/email/enable`, { code: lastCode() });
      await post(agent, `${TF}/app/setup`, { password: PASSWORD }); // already on: 400, must not leak

      await resetStep(user);
      const a = request.agent(app);
      const first = await login(user, a);
      const done = await post(a, `${BASE}/login/two-factor`, { method: 'app', code: codeNow(secret) });
      const me = await get(a, `${BASE}/me`);
      const admin = await authHeader(fx.lenderAdminA);
      const list = await request(app).get('/api/users').set(admin);
      const one = await request(app).get(`/api/users/${user._id}`).set(admin);
      expect(list.status).toBe(200);
      expect(one.status).toBe(200);

      const dbUser = await User.findById(user._id).select('+twoFactor.app.secret +twoFactor.recoveryCodes +twoFactor.email.codeHash');
      const forbidden = [secret, dbUser.twoFactor.app.secret, ...dbUser.twoFactor.recoveryCodes, ...recoveryCodes, hashRecoveryCode(recoveryCodes[0]), 'v1:'];
      for (const res of [first.res, done, me, list, one]) {
        const text = JSON.stringify(res.body);
        for (const f of forbidden) expect(text).not.toContain(f);
        expect(text).not.toMatch(/pendingSecret|recoveryCodes|codeHash|lastUsedStep|codeExpiresAt|sendTimes/);
      }
      expect(me.body.data.user.twoFactor).toEqual({
        enabled: true,
        preferredMethod: 'app',
        app: { enabled: true },
        email: { enabled: true }
      });
      expect(JSON.stringify(user.toJSON())).not.toMatch(/recoveryCodes/);
    });
  });

  describe('key not configured', () => {
    it('503 at sign-in for an enrolled user, and on enrolment routes', async () => {
      const user = await newUser();
      await enrolApp(user);
      delete process.env.TWO_FACTOR_ENC_KEY;
      const res = await login(user);
      expect(res.res.status).toBe(503);
      expect(res.res.body.twoFactorRequired).toBeUndefined();
      expect((await get(res.agent, `${BASE}/me`)).status).toBe(401);

      process.env.TWO_FACTOR_ENC_KEY = TEST_KEY;
      const other = await newUser();
      const { agent } = await login(other);
      delete process.env.TWO_FACTOR_ENC_KEY;
      expect((await post(agent, `${TF}/app/setup`, { password: PASSWORD })).status).toBe(503);
      expect((await post(agent, `${TF}/email/setup`, { password: PASSWORD })).status).toBe(503);
      const status = await get(agent, `${TF}/status`);
      expect(status.status).toBe(200);
      expect(status.body.app.available).toBe(false);
    });
  });

  describe('preferred method', () => {
    it('must be a method that is on', async () => {
      const user = await newUser();
      const { agent } = await enrolApp(user);
      expect((await put(agent, `${TF}/preferred`, { method: 'email' })).status).toBe(400);
      const ok = await put(agent, `${TF}/preferred`, { method: 'app' });
      expect(ok.status).toBe(200);
      expect(ok.body.preferredMethod).toBe('app');
    });
  });

  describe('after the B3 security review', () => {
    const core = require('../../routes/twoFactor').core;
    const wrongCodeFor = (secret) => (codeNow(secret) === '000000' ? '111111' : '000000');

    async function enrolEmailUser(user) {
      const { agent } = await login(user);
      expect((await post(agent, `${TF}/email/setup`, { password: PASSWORD })).status).toBe(200);
      const enable = await post(agent, `${TF}/email/enable`, { code: lastCode() });
      expect(enable.status).toBe(200);
      return { agent, enable };
    }
    const seedCode = (user, code, purpose) =>
      User.updateOne(
        { _id: user._id },
        {
          $set: {
            'twoFactor.email.codeHash': hashEmailCode(code, user._id),
            'twoFactor.email.codePurpose': purpose,
            'twoFactor.email.codeExpiresAt': new Date(Date.now() + 60000),
            'twoFactor.email.codeAttempts': 0
          }
        }
      );

    describe('email/send for signed-in users', () => {
      it('sends a manage code, enforces the limits, and needs no password', async () => {
        const user = await newUser();
        const { agent } = await enrolEmailUser(user);
        await clearCooldown(user);
        sendEmail.mockClear();
        const sent = await post(agent, `${TF}/email/send`, {});
        expect(sent.status).toBe(200);
        expect(sent.body.sent).toBe(true);
        expect(sent.body.emailHint).toMatch(/\*\*\*/);
        expect(sent.body.resendAfter).toBe(60);
        const code = lastCode();
        expect(JSON.stringify(sent.body)).not.toContain(code);
        const stored = await User.findById(user._id).select('+twoFactor.email.codePurpose');
        expect(stored.twoFactor.email.codePurpose).toBe('manage');
        const again = await post(agent, `${TF}/email/send`, {});
        expect(again.status).toBe(429);
        expect(again.body.resendAfter).toBeGreaterThan(0);
        // Hourly cap
        await User.updateOne(
          { _id: user._id },
          { $set: { 'twoFactor.email.sentAt': new Date(Date.now() - 120000), 'twoFactor.email.sendTimes': Array.from({ length: 5 }, () => new Date()) } }
        );
        expect((await post(agent, `${TF}/email/send`, {})).status).toBe(429);
      });

      it('is refused for platform_admin, when email is off, and for borrowers', async () => {
        const admin = await newUser('platform_admin');
        const { agent } = await enrolApp(admin);
        await seedEmailOn(admin);
        sendEmail.mockClear();
        expect((await post(agent, `${TF}/email/send`, {})).status).toBe(400);
        const appOnly = await newUser();
        const a = await enrolApp(appOnly);
        expect((await post(a.agent, `${TF}/email/send`, {})).status).toBe(400);
        expect(emailsTo().filter((m) => m.subject === 'Your NdalamaHub verification code')).toHaveLength(0);
        const header = await authHeader(fx.borrowerA);
        expect((await request(app).post(`${TF}/email/send`).set(header).send({})).status).toBe(403);
        expect((await request(app).post(`${TF}/email/send`).send({})).status).toBe(401);
      });

      it('a sign_in code is refused by /disable, a manage code is accepted', async () => {
        const user = await newUser();
        const { agent } = await enrolEmailUser(user);
        await seedCode(user, '123456', 'sign_in');
        const refused = await post(agent, `${TF}/disable`, { password: PASSWORD, method: 'email', code: '123456' });
        expect(refused.status).toBe(400);
        await seedCode(user, '123456', 'manage');
        const ok = await post(agent, `${TF}/disable`, { password: PASSWORD, method: 'email', code: '123456' });
        expect(ok.status).toBe(200);
        expect(ok.body.disabled).toBe(true);
      });
    });

    describe('failed second step', () => {
      it('audits with stage two_factor and emails the user once per window', async () => {
        const user = await newUser();
        const { secret } = await enrolApp(user);
        await resetStep(user);
        sendEmail.mockClear();
        const a = (await login(user)).agent;
        const bad = wrongCodeFor(secret);
        for (let i = 0; i < 3; i += 1) {
          expect((await post(a, `${BASE}/login/two-factor`, { method: 'app', code: bad })).status).toBe(401);
        }
        const rows = await AuditLog.find({ entityId: user._id, action: 'auth.sign_in_failed', 'meta.stage': 'two_factor' });
        expect(rows).toHaveLength(1);
        expect(rows[0].meta.method).toBe('app');
        const notices = emailsTo().filter((m) => /used a wrong code/.test(m.subject));
        expect(notices).toHaveLength(1);
        expect(notices[0].to).toBe(user.email);
        expect(notices[0].html).toMatch(/password was entered correctly but the sign-in code was wrong/);
        expect(notices[0].html).not.toContain(bad);
      });

      it('locks for the day after 20 failures, even with the right code', async () => {
        const user = await newUser();
        const { secret } = await enrolApp(user);
        await resetStep(user);
        const a = (await login(user)).agent;
        for (let i = 0; i < 20; i += 1) {
          const r = await post(a, `${BASE}/login/two-factor`, { method: 'app', code: wrongCodeFor(secret) });
          expect(r.status).toBe(401);
          core.refundAttempt(user._id); // keep the 15-minute limiter out of the way
        }
        const locked = await post(a, `${BASE}/login/two-factor`, { method: 'app', code: codeNow(secret) });
        expect(locked.status).toBe(429);
        expect(locked.body.code).toBe('TWO_FACTOR_LOCKED');
      });
    });

    describe('key present but wrong', () => {
      it('gives 503 without spending attempts, and recovery codes still work', async () => {
        const user = await newUser();
        const { secret, recoveryCodes } = await enrolApp(user);
        await resetStep(user);
        const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
          process.env.TWO_FACTOR_ENC_KEY = crypto.randomBytes(32).toString('base64');
          const a = (await login(user)).agent;
          for (let i = 0; i < 7; i += 1) {
            const r = await post(a, `${BASE}/login/two-factor`, { method: 'app', code: codeNow(secret) });
            expect(r.status).toBe(503);
            expect(r.body.code).toBe('TWO_FACTOR_UNAVAILABLE');
          }
          const logged = errSpy.mock.calls.map((c) => c.join(' ')).join('\n');
          expect(logged).toMatch(/TWO_FACTOR_ENC_KEY cannot decrypt stored secrets/);
          expect(logged).not.toContain(secret);
          const rec = await post(a, `${BASE}/login/two-factor`, { recoveryCode: recoveryCodes[0] });
          expect(rec.status).toBe(200);
        } finally {
          process.env.TWO_FACTOR_ENC_KEY = TEST_KEY;
          errSpy.mockRestore();
        }
      });
    });

    describe('races', () => {
      it('parallel enables of both methods hand out only one working set of codes', async () => {
        const user = await newUser();
        const { agent } = await login(user);
        const setup = await post(agent, `${TF}/app/setup`, { password: PASSWORD });
        await post(agent, `${TF}/email/setup`, { password: PASSWORD });
        const emailCode = lastCode();
        const [r1, r2] = await Promise.all([
          post(agent, `${TF}/app/enable`, { code: codeNow(setup.body.secret) }),
          post(agent, `${TF}/email/enable`, { code: emailCode })
        ]);
        expect(r1.status).toBe(200);
        expect(r2.status).toBe(200);
        const sets = [r1, r2].map((r) => r.body.recoveryCodes).filter(Boolean);
        expect(sets).toHaveLength(1);
        const db = await User.findById(user._id).select('+twoFactor.recoveryCodes');
        expect([...db.twoFactor.recoveryCodes].sort()).toEqual(sets[0].map(hashRecoveryCode).sort());
        expect(db.twoFactor.app.enabled && db.twoFactor.email.enabled).toBe(true);
      });

      it('parallel use of one app code lets only one sign-in through', async () => {
        const user = await newUser();
        const { secret } = await enrolApp(user);
        await resetStep(user);
        const a = (await login(user)).agent;
        const b = (await login(user)).agent;
        const code = codeNow(secret);
        const results = await Promise.all([
          post(a, `${BASE}/login/two-factor`, { method: 'app', code }),
          post(b, `${BASE}/login/two-factor`, { method: 'app', code })
        ]);
        expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
      });

      it('parallel use of one email code lets only one sign-in through', async () => {
        const user = await newUser();
        await enrolEmailUser(user);
        await clearCooldown(user);
        const a = (await login(user)).agent;
        const b = (await login(user)).agent;
        expect((await post(a, `${BASE}/login/two-factor/email`, {})).status).toBe(200);
        const code = lastCode();
        const results = await Promise.all([
          post(a, `${BASE}/login/two-factor`, { method: 'email', code }),
          post(b, `${BASE}/login/two-factor`, { method: 'email', code })
        ]);
        expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
      });
    });

    describe('regenerating recovery codes', () => {
      it('writes an audit row and emails the user', async () => {
        const user = await newUser();
        const { agent, secret } = await enrolApp(user);
        await resetStep(user);
        sendEmail.mockClear();
        const fresh = await post(agent, `${TF}/recovery-codes`, { password: PASSWORD, code: totp.codeAt(secret, currentStep() + 1) });
        expect(fresh.status).toBe(200);
        const rows = await AuditLog.find({ entityId: user._id, action: 'user.recovery_codes_regenerated' });
        expect(rows).toHaveLength(1);
        expect(JSON.stringify(rows[0].toObject())).not.toContain(fresh.body.recoveryCodes[0]);
        const notices = emailsTo().filter((m) => /New recovery codes/.test(m.subject));
        expect(notices).toHaveLength(1);
        expect(notices[0].to).toBe(user.email);
      });
    });

    describe('pending sign-in and protected routes', () => {
      it('a protected non-auth route is 401 while the second step is pending', async () => {
        const user = await newUser();
        await enrolApp(user);
        const pending = request.agent(app);
        const first = await login(user, pending);
        expect(first.res.body.twoFactorRequired).toBe(true);
        expect((await get(pending, '/api/loans')).status).toBe(401);
      });
    });

    describe('nothing sensitive is logged', () => {
      it('keeps secrets, codes and hashes out of console output across enrol, sign-in and regenerate', async () => {
        const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        try {
          const user = await newUser();
          const { agent, secret, recoveryCodes } = await enrolApp(user);
          await resetStep(user);
          const b = (await login(user)).agent;
          await post(b, `${BASE}/login/two-factor`, { method: 'app', code: wrongCodeFor(secret) });
          const ok = await post(b, `${BASE}/login/two-factor`, { method: 'app', code: codeNow(secret) });
          expect(ok.status).toBe(200);
          const fresh = await post(agent, `${TF}/recovery-codes`, { password: PASSWORD, code: recoveryCodes[0] });
          expect(fresh.status).toBe(200);
          const stored = await User.findById(user._id).select('+twoFactor.recoveryCodes +twoFactor.app.secret');
          const needles = [
            secret, ...recoveryCodes, ...fresh.body.recoveryCodes,
            ...recoveryCodes.map(hashRecoveryCode), ...fresh.body.recoveryCodes.map(hashRecoveryCode),
            stored.twoFactor.app.secret, codeNow(secret)
          ];
          const out = [logSpy, errSpy, warnSpy].flatMap((s) => s.mock.calls.map((c) => c.map(String).join(' '))).join('\n');
          needles.forEach((needle) => expect(out).not.toContain(needle));
          const rows = JSON.stringify((await AuditLog.find({ entityId: user._id })).map((r) => r.toObject()));
          needles.forEach((needle) => expect(rows).not.toContain(needle));
        } finally {
          logSpy.mockRestore();
          errSpy.mockRestore();
          warnSpy.mockRestore();
        }
      });
    });
  });
});
