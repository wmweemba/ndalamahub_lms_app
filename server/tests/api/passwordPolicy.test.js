// One password rule (12+ characters, D12) on every route that sets a password,
// and sessions that end when the password changes.
const request = require('supertest');
const app = require('../../app');
const Company = require('../../models/Company');
const LoanProduct = require('../../models/LoanProduct');
const User = require('../../models/User');
const CustomerApplication = require('../../models/CustomerApplication');
const db = require('../helpers/db');
const { seedTwoTenants, createUser, createCompany, PASSWORD } = require('../helpers/fixtures');
const { authHeader } = require('../helpers/tokens');
const { validatePassword, generatePasswordResetToken, PASSWORD_MIN_LENGTH } = require('../../utils/auth');

const ORIGIN = 'https://manifipay.com';
const ELEVEN = 'Abcdefgh1!x'; // 11 characters, meets every other rule
const TWELVE = 'Abcdefgh1!xy'; // 12 characters

describe('Password policy and session versioning (B1)', () => {
  let fx;
  let n = 0;
  const uname = (p) => `${p}${++n}`;

  beforeAll(async () => {
    await db.connect();
    fx = await seedTwoTenants();
  });

  afterAll(async () => {
    await db.disconnect();
  });

  const login = async (username, password = PASSWORD) => {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/login').send({ username, password });
    expect(res.status).toBe(200);
    return agent;
  };

  describe('validatePassword', () => {
    it('requires 12 characters, at most 72 bytes, and a string', () => {
      expect(PASSWORD_MIN_LENGTH).toBe(12);
      expect(validatePassword(ELEVEN).isValid).toBe(false);
      expect(validatePassword(TWELVE).isValid).toBe(true);
      expect(validatePassword(`Aa1!${'x'.repeat(68)}`).isValid).toBe(true); // 72 bytes
      expect(validatePassword(`Aa1!${'x'.repeat(69)}`).isValid).toBe(false); // 73 bytes
      expect(validatePassword(`Aa1!${'é'.repeat(35)}`).isValid).toBe(false); // 74 bytes, 39 characters
      [undefined, null, 123456789012, ['Abcdefgh1!xy'], { a: 1 }].forEach((v) => {
        expect(validatePassword(v).isValid).toBe(false);
      });
    });
  });

  describe('every route refuses 11 characters and accepts 12', () => {
    it('POST /api/users', async () => {
      const body = (username, password) => ({
        firstName: 'Pol', lastName: 'Icy', username, email: `${username}@example.com`,
        phone: '+260970000777', password, role: 'employer_hr', company: String(fx.employerA._id), department: 'HR'
      });
      const auth = await authHeader(fx.lenderAdminA);
      const bad = await request(app).post('/api/users').set(auth).send(body(uname('pp'), ELEVEN));
      expect(bad.status).toBe(400);
      const ok = await request(app).post('/api/users').set(auth).send(body(uname('pp'), TWELVE));
      expect(ok.status).toBe(201);
    });

    it('PATCH /api/users/:id/reset-password', async () => {
      const t = await createUser({ username: uname('ppreset'), role: 'employer_hr', company: fx.employerA._id, department: 'HR' });
      const auth = await authHeader(fx.lenderAdminA);
      const bad = await request(app).patch(`/api/users/${t._id}/reset-password`).set(auth).send({ newPassword: ELEVEN });
      expect(bad.status).toBe(400);
      const ok = await request(app).patch(`/api/users/${t._id}/reset-password`).set(auth).send({ newPassword: TWELVE });
      expect(ok.status).toBe(200);
    });

    it('PUT /api/users/:id/password', async () => {
      const t = await createUser({ username: uname('ppput'), role: 'employer_hr', company: fx.employerA._id, department: 'HR' });
      const auth = await authHeader(fx.lenderAdminA);
      const bad = await request(app).put(`/api/users/${t._id}/password`).set(auth).send({ newPassword: ELEVEN });
      expect(bad.status).toBe(400);
      const ok = await request(app).put(`/api/users/${t._id}/password`).set(auth).send({ newPassword: TWELVE });
      expect(ok.status).toBe(200);
    });

    it('POST /api/auth/change-password', async () => {
      const t = await createUser({ username: uname('ppchange'), role: 'lender_officer', company: fx.lenderA._id });
      const agent = await login(t.username);
      const bad = await agent.post('/api/auth/change-password').send({ currentPassword: PASSWORD, newPassword: ELEVEN });
      expect(bad.status).toBe(400);
      const ok = await agent.post('/api/auth/change-password').send({ currentPassword: PASSWORD, newPassword: TWELVE });
      expect(ok.status).toBe(200);
    });

    it('POST /api/auth/reset-password', async () => {
      const t = await createUser({ username: uname('ppemail'), role: 'lender_officer', company: fx.lenderA._id });
      const { resetToken, hashedToken } = generatePasswordResetToken();
      await User.updateOne({ _id: t._id }, { passwordResetToken: hashedToken, passwordResetExpires: Date.now() + 600000 });
      const bad = await request(app).post('/api/auth/reset-password').send({ token: resetToken, newPassword: ELEVEN });
      expect(bad.status).toBe(400);
      const ok = await request(app).post('/api/auth/reset-password').send({ token: resetToken, newPassword: TWELVE });
      expect(ok.status).toBe(200);
    });

    describe('temporaryPassword on application approval', () => {
      let direct;
      let admin;
      const submit = async (nrc) => {
        const res = await request(app).post('/api/public/ppdirect/applications').set('Origin', ORIGIN).send({
          applicant: { fullName: 'Chanda Mwansa', nrc, phone: '+260971234567', address: '10 Cairo Road', employmentStatus: 'employed', employerName: 'Acme', monthlyIncome: 8000 },
          loanRequest: { amount: 2500, purpose: 'School fees', termDays: 30 },
          collateral: { type: 'other', otherDescription: 'Goods', description: 'TV', estimatedValue: 3000 },
          website: ''
        });
        expect(res.status).toBe(201);
        return CustomerApplication.findOne({ reference: res.body.reference });
      };

      beforeAll(async () => {
        direct = await createCompany({ name: 'PP Direct Lender', type: 'lender', lendingModel: 'direct' });
        await Company.findByIdAndUpdate(direct._id, { publicIntake: { enabled: true, slug: 'ppdirect', allowedOrigin: ORIGIN } });
        admin = await createUser({ username: 'ppdirectadmin', role: 'lender_admin', company: direct._id });
        await LoanProduct.create({
          name: 'Payday', description: 'Payday', category: 'payday', company: direct._id,
          interestRate: { min: 20, max: 30, default: 25 }, term: { min: 7, max: 60, unit: 'days', default: 30 },
          amount: { min: 500, max: 10000 }
        });
      });

      it('refuses 11 characters and accepts 12 for an applicant without email', async () => {
        const stored = await submit('777001/10/1');
        const auth = await authHeader(admin);
        const bad = await request(app).put(`/api/customer-applications/${stored._id}/approve`).set(auth).send({ temporaryPassword: ELEVEN });
        expect(bad.status).toBe(400);
        const ok = await request(app).put(`/api/customer-applications/${stored._id}/approve`).set(auth).send({ temporaryPassword: TWELVE });
        expect(ok.status).toBe(200);
      });
    });
  });

  it('a short existing password still signs in', async () => {
    expect(PASSWORD.length).toBeLessThan(PASSWORD_MIN_LENGTH);
    const t = await createUser({ username: uname('ppold'), role: 'lender_officer', company: fx.lenderA._id });
    const res = await request(app).post('/api/auth/login').send({ username: t.username, password: PASSWORD });
    expect(res.status).toBe(200);
  });

  describe('sessions end when the password changes', () => {
    it('a self-service change signs out other devices and keeps this one', async () => {
      const t = await createUser({ username: uname('ppsess'), role: 'lender_officer', company: fx.lenderA._id });
      const phone = await login(t.username);
      const laptop = await login(t.username);
      const res = await laptop.post('/api/auth/change-password').send({ currentPassword: PASSWORD, newPassword: TWELVE });
      expect(res.status).toBe(200);
      expect((await laptop.get('/api/auth/me')).status).toBe(200);
      expect((await phone.get('/api/auth/me')).status).toBe(401);
    });

    it('PUT /api/users/:id/password on yourself keeps this device and ends the others', async () => {
      const t = await createUser({ username: uname('ppself'), role: 'lender_officer', company: fx.lenderA._id });
      const phone = await login(t.username);
      const laptop = await login(t.username);
      const res = await laptop.put(`/api/users/${t._id}/password`).send({ currentPassword: PASSWORD, newPassword: TWELVE });
      expect(res.status).toBe(200);
      expect((await laptop.get('/api/auth/me')).status).toBe(200);
      expect((await phone.get('/api/auth/me')).status).toBe(401);
    });

    it('a reset by email signs out every device', async () => {
      const t = await createUser({ username: uname('ppsessmail'), role: 'lender_officer', company: fx.lenderA._id });
      const phone = await login(t.username);
      const { resetToken, hashedToken } = generatePasswordResetToken();
      await User.updateOne({ _id: t._id }, { passwordResetToken: hashedToken, passwordResetExpires: Date.now() + 600000 });
      const res = await request(app).post('/api/auth/reset-password').send({ token: resetToken, newPassword: TWELVE });
      expect(res.status).toBe(200);
      expect((await phone.get('/api/auth/me')).status).toBe(401);
      const again = await request(app).post('/api/auth/login').send({ username: t.username, password: TWELVE });
      expect(again.status).toBe(200);
    });

    it('an admin reset signs the user out and leaves the admin signed in', async () => {
      const t = await createUser({ username: uname('ppsessadmin'), role: 'employer_hr', company: fx.employerA._id, department: 'HR' });
      const phone = await login(t.username);
      const adminAgent = await login(fx.lenderAdminA.username);
      const res = await adminAgent.patch(`/api/users/${t._id}/reset-password`).send({ newPassword: TWELVE });
      expect(res.status).toBe(200);
      expect((await phone.get('/api/auth/me')).status).toBe(401);
      expect((await adminAgent.get('/api/auth/me')).status).toBe(200);
    });

    it('a session with no stored version still works until the password changes', async () => {
      const t = await createUser({ username: uname('ppnover'), role: 'lender_officer', company: fx.lenderA._id });
      const agent = await login(t.username);
      // Simulate a session and a user record from before the field existed
      await User.collection.updateOne({ _id: t._id }, { $unset: { sessionVersion: '' } });
      const mongoose = require('mongoose');
      const sessions = mongoose.connection.db.collection('sessions');
      const docs = await sessions.find({ session: /"userId"/ }).toArray();
      let stripped = 0;
      for (const d of docs) {
        const s = JSON.parse(d.session);
        if (String(s.userId) === String(t._id)) {
          delete s.sessionVersion;
          await sessions.updateOne({ _id: d._id }, { $set: { session: JSON.stringify(s) } });
          stripped += 1;
        }
      }
      expect(stripped).toBe(1);
      expect((await agent.get('/api/auth/me')).status).toBe(200);
    });

    it('never exposes sessionVersion', async () => {
      const agent = await login(fx.lenderAdminB.username);
      const me = await agent.get('/api/auth/me');
      expect(JSON.stringify(me.body)).not.toContain('sessionVersion');
      const list = await agent.get('/api/users');
      expect(JSON.stringify(list.body)).not.toContain('sessionVersion');
    });
  });
});
