// Staff may not take over, edit, deactivate or delete a user senior to them,
// and a lender_admin may not move a product to another tenant.
const request = require('supertest');
const app = require('../../app');
const User = require('../../models/User');
const LoanProduct = require('../../models/LoanProduct');
const db = require('../helpers/db');
const { seedTwoTenants, PASSWORD } = require('../helpers/fixtures');
const { authHeader } = require('../helpers/tokens');

describe('User seniority and product tenancy', () => {
  let fx;

  beforeAll(async () => {
    await db.connect();
    fx = await seedTwoTenants();
  });

  afterAll(async () => {
    await db.disconnect();
  });

  describe('lender_officer acting on their own lender_admin', () => {
    const expectUntouched = async () => {
      const admin = await User.findById(fx.lenderAdminA._id);
      expect(admin.email).toBe(fx.lenderAdminA.email);
      expect(admin.role).toBe('lender_admin');
      expect(admin.isActive).toBe(true);
      expect(await admin.comparePassword(PASSWORD)).toBe(true);
    };

    it('cannot set their password', async () => {
      const res = await request(app)
        .put(`/api/users/${fx.lenderAdminA._id}/password`)
        .set(await authHeader(fx.lenderOfficerA))
        .send({ newPassword: 'Takeover123!' });
      expect(res.status).toBe(403);
      await expectUntouched();
    });

    it('cannot change their email, role or active status', async () => {
      const res = await request(app)
        .put(`/api/users/${fx.lenderAdminA._id}`)
        .set(await authHeader(fx.lenderOfficerA))
        .send({ email: 'takeover@example.com', role: 'borrower', isActive: false });
      expect(res.status).toBe(403);
      await expectUntouched();
    });

    it('cannot deactivate them', async () => {
      const res = await request(app)
        .patch(`/api/users/${fx.lenderAdminA._id}/status`)
        .set(await authHeader(fx.lenderOfficerA))
        .send({ isActive: false });
      expect(res.status).toBe(403);
      await expectUntouched();
    });

    it('cannot delete them', async () => {
      const res = await request(app)
        .delete(`/api/users/${fx.lenderAdminA._id}`)
        .set(await authHeader(fx.lenderOfficerA));
      expect(res.status).toBe(403);
      await expectUntouched();
    });
  });

  it('lender_admin cannot reset the password of a platform_admin in the same company', async () => {
    const res = await request(app)
      .patch(`/api/users/${fx.platformAdmin._id}/reset-password`)
      .set(await authHeader(fx.lenderAdminA))
      .send({ newPassword: 'Takeover123!' });
    expect(res.status).toBe(403);
    const platformAdmin = await User.findById(fx.platformAdmin._id);
    expect(await platformAdmin.comparePassword(PASSWORD)).toBe(true);
  });

  it('employer_hr cannot deactivate their employer_admin', async () => {
    const res = await request(app)
      .patch(`/api/users/${fx.employerAdminA._id}/status`)
      .set(await authHeader(fx.employerHrA))
      .send({ isActive: false });
    expect(res.status).toBe(403);
  });

  it('still lets a lender_officer edit a borrower, and anyone edit their own profile', async () => {
    const borrower = await request(app)
      .put(`/api/users/${fx.borrowerA._id}`)
      .set(await authHeader(fx.lenderOfficerA))
      .send({ firstName: 'Renamed' });
    expect(borrower.status).toBe(200);

    const self = await request(app)
      .put(`/api/users/${fx.lenderOfficerA._id}`)
      .set(await authHeader(fx.lenderOfficerA))
      .send({ firstName: 'Myself' });
    expect(self.status).toBe(200);
  });

  it('lender_admin cannot move a product to another lender, but can still edit it', async () => {
    const product = await LoanProduct.create({
      name: 'Tenant A product',
      description: 'Tenancy test',
      category: 'personal',
      company: fx.lenderA._id,
      createdBy: fx.lenderAdminA._id,
      interestRate: { min: 10, max: 30, default: 20 },
      term: { min: 1, max: 12, default: 6 },
      amount: { min: 100, max: 5000 }
    });

    const res = await request(app)
      .put(`/api/products/${product._id}`)
      .set(await authHeader(fx.lenderAdminA))
      .send({ name: 'Renamed product', company: fx.lenderB._id.toString(), createdBy: fx.lenderAdminB._id.toString() });
    expect(res.status).toBe(200);

    const fresh = await LoanProduct.findById(product._id);
    expect(fresh.name).toBe('Renamed product');
    expect(fresh.company.toString()).toBe(fx.lenderA._id.toString());
    expect(fresh.createdBy.toString()).toBe(fx.lenderAdminA._id.toString());
  });
});
