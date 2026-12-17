const request = require('supertest');
const app = require('../../app');
const db = require('../helpers/db');
const { seedTwoTenants, PASSWORD, createCompany, createUser } = require('../helpers/fixtures');

const SENTINEL = 'SENTINEL-PLATFORM-ONLY-NOTE-91f3';

describe('GET /api/auth/me does not leak subscription data', () => {
  let lender;
  let borrower;
  let lenderAdmin;

  beforeAll(async () => {
    await db.connect();
    await seedTwoTenants();
    lender = await createCompany({
      name: 'Sentinel Lender',
      type: 'lender',
      subscription: { status: 'active', plan: 'standard', notes: SENTINEL }
    });
    lenderAdmin = await createUser({ username: 'sentineladmin', role: 'lender_admin', company: lender._id });
    borrower = await createUser({ username: 'sentinelborrower', role: 'borrower', company: lender._id });
  });

  afterAll(async () => {
    await db.disconnect();
  });

  const check = async (user) => {
    const agent = request.agent(app);
    const login = await agent.post('/api/auth/login').send({ username: user.username, password: PASSWORD });
    expect(login.status).toBe(200);
    const res = await agent.get('/api/auth/me');
    expect(res.status).toBe(200);
    expect(res.body.data.user.company.name).toBe('Sentinel Lender');
    expect(res.body.data.user.company.subscription).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain(SENTINEL);
  };

  it('borrower', () => check(borrower));
  it('lender_admin', () => check(lenderAdmin));
});
