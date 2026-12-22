// Phase 21 — collateral register: CRUD, tenancy, and the approve/disburse
// enforcement gates.
const request = require('supertest');
const app = require('../../app');
const LoanProduct = require('../../models/LoanProduct');
const Collateral = require('../../models/Collateral');
const AuditLog = require('../../models/AuditLog');
const db = require('../helpers/db');
const { seedTwoTenants, createUser, createLoan } = require('../helpers/fixtures');
const { authHeader } = require('../helpers/tokens');

const makeProduct = (companyId, collateralRequired) => LoanProduct.create({
  name: 'Test Product',
  description: 'Test product',
  category: 'business',
  company: companyId,
  interestRate: { min: 10, max: 30, default: 25 },
  term: { min: 1, max: 12, default: 3 },
  amount: { min: 1000, max: 100000 },
  collateralRequired
});

describe('Phase 21 — collateral register', () => {
  let fx;

  beforeAll(async () => {
    await db.connect();
    fx = await seedTwoTenants();
  });

  afterAll(async () => {
    await db.disconnect();
  });

  describe('CRUD + tenancy', () => {
    it('lender_officer can declare collateral on their own tenant loan -> 201', async () => {
      const res = await request(app)
        .post(`/api/collateral/loans/${fx.loanA_pending._id}`)
        .set(await authHeader(fx.lenderOfficerA))
        .send({ type: 'vehicle', description: 'Toyota Hilux', estimatedValue: 50000 });
      expect(res.status).toBe(201);
      expect(res.body.data.collateral.status).toBe('declared');
    });

    it('lender_officer of a different tenant gets 403 declaring on another lender\'s loan', async () => {
      const res = await request(app)
        .post(`/api/collateral/loans/${fx.loanA_pending._id}`)
        .set(await authHeader(fx.lenderOfficerB))
        .send({ type: 'vehicle', description: 'Toyota Hilux', estimatedValue: 50000 });
      expect(res.status).toBe(403);
    });

    it('a borrower can declare collateral on their own loan -> 201', async () => {
      const res = await request(app)
        .post(`/api/collateral/loans/${fx.loanA_pending._id}`)
        .set(await authHeader(fx.borrowerA))
        .send({ type: 'vehicle', description: 'Toyota Hilux', estimatedValue: 50000 });
      expect(res.status).toBe(201);
    });

    it('a borrower cannot declare collateral on someone else\'s loan -> 403', async () => {
      const res = await request(app)
        .post(`/api/collateral/loans/${fx.loanA_pending._id}`)
        .set(await authHeader(fx.borrowerB))
        .send({ type: 'vehicle', description: 'Toyota Hilux', estimatedValue: 50000 });
      expect(res.status).toBe(403);
    });

    it('borrower reads their own loan\'s collateral via GET /loans/:id', async () => {
      const res = await request(app)
        .get(`/api/loans/${fx.loanA_pending._id}`)
        .set(await authHeader(fx.borrowerA));
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data.collateral)).toBe(true);
      expect(res.body.data.collateral.length).toBeGreaterThan(0);
    });

    it('type "other" requires otherDescription', async () => {
      const res = await request(app)
        .post(`/api/collateral/loans/${fx.loanA_pending._id}`)
        .set(await authHeader(fx.lenderOfficerA))
        .send({ type: 'other', description: 'Something unusual', estimatedValue: 1000 });
      expect(res.status).toBe(400);
    });

    it('editing a verified record resets it to declared', async () => {
      const created = await request(app)
        .post(`/api/collateral/loans/${fx.loanA_pending._id}`)
        .set(await authHeader(fx.lenderOfficerA))
        .send({ type: 'title_deed', description: 'Plot 123', estimatedValue: 80000 });
      const id = created.body.data.collateral._id;

      await request(app).put(`/api/collateral/${id}/verify`).set(await authHeader(fx.lenderOfficerA)).send({});

      const edited = await request(app)
        .put(`/api/collateral/${id}`)
        .set(await authHeader(fx.lenderOfficerA))
        .send({ estimatedValue: 90000 });

      expect(edited.status).toBe(200);
      expect(edited.body.data.collateral.status).toBe('declared');
    });
  });

  describe('register scoping', () => {
    it('GET /api/collateral only returns the caller\'s own tenant records', async () => {
      const res = await request(app).get('/api/collateral').set(await authHeader(fx.lenderAdminA));
      expect(res.status).toBe(200);
      const lenderIds = res.body.data.collateral.map((c) => c.lenderCompany?._id || c.lenderCompany);
      expect(lenderIds.every((id) => id === fx.lenderA._id.toString())).toBe(true);
    });

    it('platform_admin sees all tenants', async () => {
      const res = await request(app).get('/api/collateral').set(await authHeader(fx.platformAdmin));
      expect(res.status).toBe(200);
    });
  });

  describe('approve/disburse enforcement', () => {
    it('blocks approval until collateral is verified, then allows it', async () => {
      const product = await makeProduct(fx.lenderA._id, true);
      const loan = await createLoan({
        applicant: fx.borrowerA._id,
        company: fx.employerA._id,
        lenderCompany: fx.lenderA._id,
        status: 'pending_approval'
      });
      loan.product = product._id;
      await loan.save();

      const blocked = await request(app)
        .put(`/api/loans/${loan._id}/approve`)
        .set(await authHeader(fx.employerHrA))
        .send({});
      expect(blocked.status).toBe(422);
      expect(blocked.body.message).toMatch(/collateral/i);

      const declared = await request(app)
        .post(`/api/collateral/loans/${loan._id}`)
        .set(await authHeader(fx.lenderOfficerA))
        .send({ type: 'vehicle', description: 'Delivery van', estimatedValue: 30000 });
      const collateralId = declared.body.data.collateral._id;

      const stillBlocked = await request(app)
        .put(`/api/loans/${loan._id}/approve`)
        .set(await authHeader(fx.employerHrA))
        .send({});
      expect(stillBlocked.status).toBe(422);

      await request(app).put(`/api/collateral/${collateralId}/verify`).set(await authHeader(fx.lenderOfficerA)).send({});

      const approved = await request(app)
        .put(`/api/loans/${loan._id}/approve`)
        .set(await authHeader(fx.employerHrA))
        .send({});
      expect(approved.status).toBe(200);
    });

    it('disburses without a letter of sale on file (tracking-only, does not block), and still records one when provided', async () => {
      const product = await makeProduct(fx.lenderA._id, true);
      const loan = await createLoan({
        applicant: fx.borrowerA._id,
        company: fx.employerA._id,
        lenderCompany: fx.lenderA._id,
        status: 'pending_approval'
      });
      loan.product = product._id;
      await loan.save();

      const collateral = await Collateral.create({
        lenderCompany: fx.lenderA._id,
        loan: loan._id,
        type: 'vehicle',
        description: 'Sedan',
        estimatedValue: 20000,
        status: 'verified',
        vettedBy: fx.lenderOfficerA._id,
        vettedAt: new Date()
      });

      await request(app).put(`/api/loans/${loan._id}/approve`).set(await authHeader(fx.employerHrA)).send({});

      const disbursed = await request(app)
        .put(`/api/loans/${loan._id}/disburse`)
        .set(await authHeader(fx.lenderAdminA))
        .send({ disbursementMethod: 'mobile_money' });
      expect(disbursed.status).toBe(200);

      const recorded = await request(app)
        .put(`/api/collateral/${collateral._id}/letter-of-sale`)
        .set(await authHeader(fx.lenderOfficerA))
        .send({ onFile: true, reference: 'LOS-001' });
      expect(recorded.status).toBe(200);
      expect(recorded.body.data.collateral.letterOfSale.onFile).toBe(true);
    });

    it('non-collateral products are unaffected', async () => {
      const product = await makeProduct(fx.lenderA._id, false);
      const loan = await createLoan({
        applicant: fx.borrowerA._id,
        company: fx.employerA._id,
        lenderCompany: fx.lenderA._id,
        status: 'pending_approval'
      });
      loan.product = product._id;
      await loan.save();

      const approved = await request(app)
        .put(`/api/loans/${loan._id}/approve`)
        .set(await authHeader(fx.employerHrA))
        .send({});
      expect(approved.status).toBe(200);

      const disbursed = await request(app)
        .put(`/api/loans/${loan._id}/disburse`)
        .set(await authHeader(fx.lenderAdminA))
        .send({ disbursementMethod: 'mobile_money' });
      expect(disbursed.status).toBe(200);
    });

    it('loans with no product at all are unaffected', async () => {
      const loan = await createLoan({
        applicant: fx.borrowerA._id,
        company: fx.employerA._id,
        lenderCompany: fx.lenderA._id,
        status: 'pending_approval'
      });

      const approved = await request(app)
        .put(`/api/loans/${loan._id}/approve`)
        .set(await authHeader(fx.employerHrA))
        .send({});
      expect(approved.status).toBe(200);
    });
  });

  describe('audit log keeps typed text out', () => {
    it('updating description lists the field name only, never the text', async () => {
      const create = await request(app)
        .post(`/api/collateral/loans/${fx.loanA_pending._id}`)
        .set(await authHeader(fx.lenderOfficerA))
        .send({ type: 'vehicle', description: 'Toyota owner NRC 424242/10/1', estimatedValue: 50000 });
      expect(create.status).toBe(201);
      const id = create.body.data.collateral._id;
      const [added] = await AuditLog.find({ entityId: id, action: 'collateral.added' }).lean();
      expect(added.changedFields).toContain('description');
      expect(JSON.stringify(added)).not.toContain('424242/10/1');
      expect(JSON.stringify(added)).not.toContain('Toyota owner');

      const upd = await request(app)
        .put(`/api/collateral/${id}`)
        .set(await authHeader(fx.lenderOfficerA))
        .send({ description: 'Nissan, seller NRC 565656/10/1' });
      expect(upd.status).toBe(200);
      const [row] = await AuditLog.find({ entityId: id, action: 'collateral.updated' }).lean();
      expect(row.changedFields).toContain('description');
      expect(JSON.stringify(row)).not.toContain('565656/10/1');
      expect(JSON.stringify(row)).not.toContain('Nissan');

      const ver = await request(app)
        .put(`/api/collateral/${id}/verify`)
        .set(await authHeader(fx.lenderOfficerA))
        .send({ vettingNotes: 'Checked, NRC 676767/10/1' });
      expect(ver.status).toBe(200);
      const [vrow] = await AuditLog.find({ entityId: id, action: 'collateral.verified' }).lean();
      expect(vrow.meta.noteAdded).toBe(true);
      expect(vrow.changedFields).toContain('vettingNotes');
      expect(JSON.stringify(vrow)).not.toContain('676767/10/1');
    });
  });
});
