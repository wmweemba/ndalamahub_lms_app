// Audit entries for products, collateral, users, applications, lending rules
// and sign-in. Personal data must never reach the log (decision D3).
const request = require('supertest');
const app = require('../../app');
const Company = require('../../models/Company');
const User = require('../../models/User');
const AuditLog = require('../../models/AuditLog');
const CustomerApplication = require('../../models/CustomerApplication');
const db = require('../helpers/db');
const { seedTwoTenants, createUser, createLoan, createCompany, PASSWORD } = require('../helpers/fixtures');
const { authHeader } = require('../helpers/tokens');

const ORIGIN = 'https://manifipay.com';
const productBody = (name = 'Audit Product') => ({
  name,
  description: 'Audit product',
  category: 'business',
  interestRate: { min: 10, max: 30, default: 25 },
  term: { min: 1, max: 12, default: 3 },
  amount: { min: 1000, max: 100000 }
});
const one = (filter) => AuditLog.find(filter).lean();

describe('Audit log: admin changes', () => {
  let fx;

  beforeAll(async () => {
    await db.connect();
    fx = await seedTwoTenants();
  });

  afterAll(async () => {
    await db.disconnect();
  });

  describe('products', () => {
    it('records create, update and deactivate in the lender tenant', async () => {
      const created = await request(app).post('/api/products').set(await authHeader(fx.lenderAdminA)).send(productBody());
      expect(created.status).toBe(201);
      const id = created.body.data._id;

      const upd = await request(app).put(`/api/products/${id}`).set(await authHeader(fx.lenderAdminA)).send({ description: 'Changed' });
      expect(upd.status).toBe(200);
      const del = await request(app).delete(`/api/products/${id}`).set(await authHeader(fx.lenderAdminA));
      expect(del.status).toBe(200);

      const rows = await one({ entityType: 'product', entityId: id });
      expect(rows.map((r) => r.action).sort()).toEqual(['product.created', 'product.deactivated', 'product.updated']);
      rows.forEach((r) => {
        expect(String(r.lenderCompany)).toBe(String(fx.lenderA._id));
        expect(String(r.performedBy)).toBe(String(fx.lenderAdminA._id));
        expect(r.source).toBe('user');
      });
      const updated = rows.find((r) => r.action === 'product.updated');
      expect(updated.before.description).toBe('Audit product');
      expect(updated.after.description).toBe('Changed');
      expect(updated.changedFields).toContain('description');
      const deact = rows.find((r) => r.action === 'product.deactivated');
      expect(deact.before.isActive).toBe(true);
      expect(deact.after.isActive).toBe(false);
    });

    it('writes nothing for a denied update', async () => {
      const created = await request(app).post('/api/products').set(await authHeader(fx.lenderAdminA)).send(productBody('Other'));
      const id = created.body.data._id;
      const res = await request(app).put(`/api/products/${id}`).set(await authHeader(fx.lenderAdminB)).send({ description: 'x' });
      expect(res.status).toBe(403);
      expect(await AuditLog.countDocuments({ entityId: id, action: 'product.updated' })).toBe(0);
    });
  });

  describe('collateral', () => {
    it('records add, edit, verify, reject and letter of sale with the loan set', async () => {
      const auth = await authHeader(fx.lenderOfficerA);
      const add = await request(app).post(`/api/collateral/loans/${fx.loanA._id}`).set(auth)
        .send({ type: 'other', otherDescription: 'Goods', description: 'TV', estimatedValue: 500 });
      expect(add.status).toBe(201);
      const id = add.body.data.collateral._id;

      await request(app).put(`/api/collateral/${id}`).set(auth).send({ estimatedValue: 700 });
      await request(app).put(`/api/collateral/${id}/verify`).set(auth).send({ vettingNotes: 'seen' });
      await request(app).put(`/api/collateral/${id}/reject`).set(auth).send({ vettingNotes: 'no' });
      await request(app).put(`/api/collateral/${id}/letter-of-sale`).set(auth).send({ reference: 'LS-1' });

      const rows = await one({ entityType: 'collateral', entityId: id });
      expect(rows.map((r) => r.action).sort()).toEqual([
        'collateral.added', 'collateral.letter_of_sale', 'collateral.rejected', 'collateral.updated', 'collateral.verified'
      ]);
      rows.forEach((r) => {
        expect(String(r.loan)).toBe(String(fx.loanA._id));
        expect(String(r.lenderCompany)).toBe(String(fx.lenderA._id));
      });
      const upd = rows.find((r) => r.action === 'collateral.updated');
      expect(upd.before.estimatedValue).toBe(500);
      expect(upd.after.estimatedValue).toBe(700);
    });
  });

  describe('users', () => {
    it('records a phone change as a field name only, never the value', async () => {
      const target = await createUser({ username: 'phoneuser', role: 'employer_hr', company: fx.employerA._id, department: 'HR' });
      const res = await request(app).put(`/api/users/${target._id}`).set(await authHeader(fx.lenderAdminA))
        .send({ phone: '+260977654321', firstName: 'Zanele' });
      expect(res.status).toBe(200);

      const rows = await one({ entityType: 'user', entityId: target._id, action: { $ne: 'user.created' } });
      expect(rows).toHaveLength(1);
      expect(rows[0].action).toBe('user.updated');
      expect(rows[0].changedFields).toEqual(expect.arrayContaining(['phone', 'firstName']));
      expect(String(rows[0].lenderCompany)).toBe(String(fx.lenderA._id));
      const text = JSON.stringify(rows[0]);
      expect(text).not.toContain('977654321');
      expect(text).not.toContain('Zanele');
      expect(text).not.toContain('260970000001');
      expect(Object.keys(rows[0].before).sort()).toEqual(['company', 'isActive', 'role']);
    });

    it('records a role change, then a status change', async () => {
      const target = await createUser({ username: 'roleuser', role: 'employer_hr', company: fx.employerA._id, department: 'HR' });
      const auth = await authHeader(fx.lenderAdminA);
      await request(app).put(`/api/users/${target._id}`).set(auth).send({ role: 'employer_admin' });
      await request(app).put(`/api/users/${target._id}`).set(auth).send({ isActive: false });

      const rows = await one({ entityType: 'user', entityId: target._id }).then((r) => r.sort((a, b) => a.createdAt - b.createdAt));
      expect(rows.map((r) => r.action)).toEqual(['user.role_changed', 'user.status_changed']);
      expect(rows[0].before.role).toBe('employer_hr');
      expect(rows[0].after.role).toBe('employer_admin');
      expect(rows[1].after.isActive).toBe(false);
    });

    it('records a hard delete, and a deactivation when the user has loan history', async () => {
      const auth = await authHeader(fx.lenderAdminA);
      const plain = await createUser({ username: 'deleteme', role: 'employer_hr', company: fx.employerA._id, department: 'HR' });
      const del = await request(app).delete(`/api/users/${plain._id}`).set(auth);
      expect(del.body.data.deleted).toBe(true);
      expect((await one({ entityId: plain._id, action: 'user.deleted' }))).toHaveLength(1);

      const withLoan = await createUser({ username: 'hasloan', role: 'borrower', company: fx.employerA._id });
      await createLoan({ applicant: withLoan._id, company: fx.employerA._id, lenderCompany: fx.lenderA._id });
      const del2 = await request(app).delete(`/api/users/${withLoan._id}`).set(auth);
      expect(del2.body.data.deactivated).toBe(true);
      const rows = await one({ entityId: withLoan._id, action: 'user.status_changed' });
      expect(rows).toHaveLength(1);
      expect(rows[0].after.isActive).toBe(false);
    });

    it('logs a platform admin target with no lender', async () => {
      const pa2 = await createUser({ username: 'platformadmin2', role: 'platform_admin', company: fx.lenderA._id });
      const res = await request(app).put(`/api/users/${pa2._id}`).set(await authHeader(fx.platformAdmin)).send({ phone: '+260971112233' });
      expect(res.status).toBe(200);
      const rows = await one({ entityId: pa2._id, action: 'user.updated' });
      expect(rows).toHaveLength(1);
      expect(rows[0].lenderCompany).toBeNull();
    });

    it('records an admin password reset, performed by the admin', async () => {
      const target = await createUser({ username: 'resetme', role: 'employer_hr', company: fx.employerA._id, department: 'HR' });
      const res = await request(app).patch(`/api/users/${target._id}/reset-password`).set(await authHeader(fx.lenderAdminA))
        .send({ newPassword: 'Brandnew123!' });
      expect(res.status).toBe(200);
      const rows = await one({ entityId: target._id, action: 'user.password_reset' });
      expect(rows).toHaveLength(1);
      expect(String(rows[0].performedBy)).toBe(String(fx.lenderAdminA._id));
      expect(JSON.stringify(rows[0])).not.toContain('Brandnew123');
    });
  });

  describe('more user events', () => {
    it('records user.created for POST /api/users', async () => {
      const res = await request(app).post('/api/users').set(await authHeader(fx.lenderAdminA)).send({
        firstName: 'New', lastName: 'Hire', username: 'newhire1', email: 'newhire1@example.com',
        phone: '+260971000111', password: 'Secret123!xyz', role: 'employer_hr', company: String(fx.employerA._id), department: 'HR'
      });
      expect(res.status).toBe(201);
      const rows = await one({ action: 'user.created', 'after.company': String(fx.employerA._id), performedBy: fx.lenderAdminA._id });
      expect(rows.length).toBeGreaterThan(0);
      expect(JSON.stringify(rows)).not.toContain('Secret123');
    });

    it('records user.status_changed for PATCH /:id/status', async () => {
      const t = await createUser({ username: 'statususer', role: 'employer_hr', company: fx.employerA._id, department: 'HR' });
      const res = await request(app).patch(`/api/users/${t._id}/status`).set(await authHeader(fx.lenderAdminA)).send({ isActive: false });
      expect(res.status).toBe(200);
      const rows = await one({ entityId: t._id, action: 'user.status_changed' });
      expect(rows).toHaveLength(1);
      expect(rows[0].after.isActive).toBe(false);
    });

    it('records user.password_changed for PUT /:id/password', async () => {
      const t = await createUser({ username: 'pwuser', role: 'employer_hr', company: fx.employerA._id, department: 'HR' });
      const res = await request(app).put(`/api/users/${t._id}/password`).set(await authHeader(fx.lenderAdminA)).send({ newPassword: 'Changed123!x' });
      expect(res.status).toBe(200);
      const rows = await one({ entityId: t._id, action: 'user.password_changed' });
      expect(rows).toHaveLength(1);
      expect(String(rows[0].performedBy)).toBe(String(fx.lenderAdminA._id));
      expect(JSON.stringify(rows[0])).not.toContain('Changed123');
    });

    it('records user.invited for POST /:id/invite', async () => {
      const t = await createUser({ username: 'inviteuser', role: 'employer_hr', company: fx.employerA._id, department: 'HR' });
      const res = await request(app).post(`/api/users/${t._id}/invite`).set(await authHeader(fx.lenderAdminA));
      expect(res.status).toBe(200);
      const rows = await one({ entityId: t._id, action: 'user.invited' });
      expect(rows).toHaveLength(1);
    });

    it('records a token-based password reset, performed by the user', async () => {
      const { generatePasswordResetToken } = require('../../utils/auth');
      const t = await createUser({ username: 'tokenreset', role: 'lender_officer', company: fx.lenderA._id });
      const { resetToken, hashedToken } = generatePasswordResetToken();
      await User.updateOne({ _id: t._id }, { passwordResetToken: hashedToken, passwordResetExpires: Date.now() + 600000 });
      const res = await request(app).post('/api/auth/reset-password').send({ token: resetToken, newPassword: 'Tokenreset123!x' });
      expect(res.status).toBe(200);
      const rows = await one({ entityId: t._id, action: 'user.password_reset' });
      expect(rows).toHaveLength(1);
      expect(String(rows[0].performedBy)).toBe(String(t._id));
      expect(JSON.stringify(rows[0])).not.toContain(resetToken);
    });

    it('a failing lender lookup does not turn a successful request into a 500', async () => {
      const t = await createUser({ username: 'lookupfail', role: 'employer_hr', company: fx.employerA._id, department: 'HR' });
      const auth = await authHeader(fx.lenderAdminA);
      // Let the access checks resolve the lender, then fail the audit helper's own lookup.
      const orig = Company.findById.bind(Company);
      let lookups = 0;
      const spy = jest.spyOn(Company, 'findById').mockImplementation((...args) => {
        const q = orig(...args);
        const origSelect = q.select.bind(q);
        q.select = (fields) => {
          if (fields === 'lenderCompany type') {
            lookups += 1;
            if (global.__failLookupAt && lookups === global.__failLookupAt) return Promise.reject(new Error('db down'));
          }
          return origSelect(fields);
        };
        return q;
      });
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        global.__failLookupAt = 0;
        const probe = await createUser({ username: 'lookupprobe', role: 'employer_hr', company: fx.employerA._id, department: 'HR' });
        lookups = 0;
        await request(app).patch(`/api/users/${probe._id}/status`).set(auth).send({ isActive: false });
        global.__failLookupAt = lookups; // the last lookup in the request is the audit helper's
        lookups = 0;
        const res = await request(app).patch(`/api/users/${t._id}/status`).set(auth).send({ isActive: false });
        expect(res.status).toBe(200);
        expect(await AuditLog.countDocuments({ entityId: t._id, action: 'user.status_changed' })).toBe(0);
      } finally {
        global.__failLookupAt = 0;
        spy.mockRestore();
        errSpy.mockRestore();
      }
    });
  });

  describe('lending rules', () => {
    it('records before and after', async () => {
      const res = await request(app).put(`/api/companies/${fx.lenderA._id}/settings`).set(await authHeader(fx.lenderAdminA))
        .send({ maxLoanAmount: 5000 });
      expect(res.status).toBe(200);
      const rows = await one({ entityType: 'company', action: 'company.lending_rules_changed' });
      expect(rows).toHaveLength(1);
      expect(String(rows[0].lenderCompany)).toBe(String(fx.lenderA._id));
      expect(rows[0].after.maxLoanAmount).toBe(5000);
      expect(rows[0].changedFields).toContain('maxLoanAmount');
    });

    it('writes nothing when the request is denied', async () => {
      const before = await AuditLog.countDocuments({ action: 'company.lending_rules_changed' });
      const res = await request(app).put(`/api/companies/${fx.lenderA._id}/settings`).set(await authHeader(fx.lenderAdminB))
        .send({ maxLoanAmount: 1 });
      expect(res.status).toBe(403);
      expect(await AuditLog.countDocuments({ action: 'company.lending_rules_changed' })).toBe(before);
    });
  });

  describe('customer applications', () => {
    let direct;
    let admin;

    const submit = async (slug, nrc, email) => {
      const res = await request(app).post(`/api/public/${slug}/applications`).set('Origin', ORIGIN).send({
        applicant: { fullName: 'Chanda Mwansa', nrc, phone: '+260971234567', email, address: '10 Cairo Road', employmentStatus: 'employed', employerName: 'Acme', monthlyIncome: 8000 },
        loanRequest: { amount: 2500, purpose: 'School fees', termDays: 30 },
        collateral: { type: 'other', otherDescription: 'Goods', description: 'TV', estimatedValue: 3000 },
        website: ''
      });
      expect(res.status).toBe(201);
      return CustomerApplication.findOne({ reference: res.body.reference });
    };

    beforeAll(async () => {
      direct = await createCompany({ name: 'Direct Lender', type: 'lender', lendingModel: 'direct' });
      await Company.findByIdAndUpdate(direct._id, { publicIntake: { enabled: true, slug: 'directco', allowedOrigin: ORIGIN } });
      admin = await createUser({ username: 'directadmin', role: 'lender_admin', company: direct._id });
      const LoanProduct = require('../../models/LoanProduct');
      await LoanProduct.create({
        name: 'Payday', description: 'Payday', category: 'payday', company: direct._id,
        interestRate: { min: 20, max: 30, default: 25 }, term: { min: 7, max: 60, unit: 'days', default: 30 },
        amount: { min: 500, max: 10000 }
      });
    });

    it('approval records the application, borrower, loan and collateral', async () => {
      const stored = await submit('directco', '555001/10/1', 'a1@example.com');
      const res = await request(app).put(`/api/customer-applications/${stored._id}/approve`).set(await authHeader(admin)).send({ notes: 'ok, NRC 987654/10/1' });
      expect(res.status).toBe(200);

      const loanId = res.body.data.loan._id;
      const rows = await one({ $or: [{ entityId: stored._id }, { loan: loanId }, { entityId: res.body.data.user._id }] });
      expect(rows.map((r) => r.action).sort()).toEqual(['application.approved', 'collateral.added', 'loan.created', 'user.created']);
      expect(JSON.stringify(rows)).not.toContain('987654/10/1');
      expect(rows.find((r) => r.action === 'application.approved').meta.noteAdded).toBe(true);
      rows.forEach((r) => expect(String(r.lenderCompany)).toBe(String(direct._id)));
      const created = rows.find((r) => r.action === 'user.created');
      expect(JSON.stringify(created)).not.toContain('Chanda');
      expect(JSON.stringify(created)).not.toContain('555001');
    });

    it('rejection records that a note was added, not its text', async () => {
      const stored = await submit('directco', '555002/10/1', 'a2@example.com');
      const res = await request(app).put(`/api/customer-applications/${stored._id}/reject`).set(await authHeader(admin)).send({ reason: 'Incomplete, NRC 111222/10/1' });
      expect(res.status).toBe(200);
      const rows = await one({ entityId: stored._id });
      expect(rows).toHaveLength(1);
      expect(rows[0].action).toBe('application.rejected');
      expect(rows[0].meta.noteAdded).toBe(true);
      expect(JSON.stringify(rows[0])).not.toContain('Incomplete');
      expect(JSON.stringify(rows[0])).not.toContain('111222/10/1');
    });

    it('an approval that unwinds writes nothing', async () => {
      // A request no product can match: the route creates a borrower, then unwinds.
      const stored = await submit('directco', '555003/10/1', 'a3@example.com');
      await CustomerApplication.updateOne({ _id: stored._id }, { 'loanRequest.amount': 9999999, 'applicant.phone': '+260975550003' });
      const countOther = () => AuditLog.countDocuments({ action: { $ne: 'auth.signed_in' } });
      const auth = await authHeader(admin);
      const before = await countOther();
      const res = await request(app).put(`/api/customer-applications/${stored._id}/approve`).set(auth).send({});
      expect(res.status).toBe(400);
      expect(await User.countDocuments({ nrc: '555003/10/1' })).toBe(0);
      expect(await countOther()).toBe(before);
    });
  });

  describe('sign-in and passwords', () => {
    const login = (username, password) => request(app).post('/api/auth/login').send({ username, password });

    it('records a staff sign-in and failure without what was typed', async () => {
      const ok = await login('lenderofficerb', PASSWORD);
      expect(ok.status).toBe(200);
      const bad = await login('lenderofficerb', 'TypedWrong999!');
      expect(bad.status).toBe(401);
      await new Promise((r) => setTimeout(r, 150)); // failed sign-in audit is not awaited

      const rows = await one({ entityId: fx.lenderOfficerB._id, action: { $in: ['auth.signed_in', 'auth.sign_in_failed'] } });
      expect(rows.map((r) => r.action).sort()).toEqual(['auth.sign_in_failed', 'auth.signed_in']);
      rows.forEach((r) => expect(String(r.lenderCompany)).toBe(String(fx.lenderB._id)));
      expect(JSON.stringify(rows)).not.toContain('TypedWrong999');
      expect(JSON.stringify(rows)).not.toContain('lenderofficerb');
    });

    it('writes one failed sign-in row per user per window and counts the rest', async () => {
      const u = await createUser({ username: 'throttled', role: 'lender_officer', company: fx.lenderA._id });
      const settle = () => new Promise((r) => setTimeout(r, 150));
      for (let i = 0; i < 3; i++) {
        expect((await login('throttled', 'Wrong12345!x')).status).toBe(401);
      }
      await settle();
      let rows = await one({ entityId: u._id, action: 'auth.sign_in_failed' });
      expect(rows).toHaveLength(1);
      expect(rows[0].meta?.suppressedAttempts).toBeUndefined();

      // Next window: the row carries the suppressed count
      const realNow = Date.now;
      Date.now = () => realNow() + 16 * 60 * 1000;
      try {
        // fresh rate-limit key so the 5-attempt limiter does not interfere
        await request(app).post('/api/auth/login').set('X-Forwarded-For', '10.9.9.9').send({ username: 'throttled', password: 'Wrong12345!x' });
        await settle();
      } finally {
        Date.now = realNow;
      }
      rows = await one({ entityId: u._id, action: 'auth.sign_in_failed' });
      expect(rows).toHaveLength(2);
      expect(rows.some((r) => r.meta && r.meta.suppressedAttempts === 2)).toBe(true);
    });

    it('records nothing for borrowers or unknown usernames', async () => {
      const before = await AuditLog.countDocuments({ action: { $in: ['auth.signed_in', 'auth.sign_in_failed'] } });
      expect((await login('borrowerb', PASSWORD)).status).toBe(200);
      expect((await login('borrowerb', 'Nope12345!x')).status).toBe(401);
      expect((await login('nosuchuser', 'Nope12345!x')).status).toBe(401);
      expect(await AuditLog.countDocuments({ action: { $in: ['auth.signed_in', 'auth.sign_in_failed'] } })).toBe(before);
    });

    it('logs a platform admin sign-in with no lender', async () => {
      expect((await login('platformadmin', PASSWORD)).status).toBe(200);
      const rows = await one({ entityId: fx.platformAdmin._id, action: 'auth.signed_in' });
      expect(rows.length).toBeGreaterThan(0);
      rows.forEach((r) => expect(r.lenderCompany).toBeNull());
    });

    it('records a self-service password change', async () => {
      const u = await createUser({ username: 'selfchange', role: 'lender_officer', company: fx.lenderA._id });
      const agent = request.agent(app);
      expect((await agent.post('/api/auth/login').send({ username: 'selfchange', password: PASSWORD })).status).toBe(200);
      const res = await agent.post('/api/auth/change-password').send({ currentPassword: PASSWORD, newPassword: 'Another123!pw' });
      expect(res.status).toBe(200);
      const rows = await one({ entityId: u._id, action: 'user.password_changed' });
      expect(rows).toHaveLength(1);
      expect(String(rows[0].performedBy)).toBe(String(u._id));
      expect(JSON.stringify(rows[0])).not.toContain('Another123');
    });
  });
});
