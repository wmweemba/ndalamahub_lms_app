const request = require('supertest');
const ExcelJS = require('exceljs');
const app = require('../../app');
const AuditLog = require('../../models/AuditLog');
const db = require('../helpers/db');
const { seedTwoTenants } = require('../helpers/fixtures');
const { authHeader } = require('../helpers/tokens');

describe('Audit log API (A4)', () => {
  let fx;
  const get = async (url, user) => {
    const r = request(app).get(url);
    return user ? r.set(await authHeader(user)) : r;
  };

  const seed = (over) =>
    AuditLog.create({
      source: 'user',
      action: 'loan.approved',
      entityType: 'loan',
      entityId: fx.loanA._id,
      loan: fx.loanA._id,
      lenderCompany: fx.lenderA._id,
      performedBy: fx.lenderAdminA._id,
      performedByRole: 'lender_admin',
      ...over
    });

  beforeAll(async () => {
    await db.connect();
    fx = await seedTwoTenants();
    // Sign in everyone first (sign-in may itself be audited), then start from a known state.
    // The raw driver bypasses the append-only hooks.
    for (const k of ['platformAdmin', 'lenderAdminA', 'lenderOfficerA', 'employerAdminA', 'employerHrA', 'borrowerA']) {
      await authHeader(fx[k]);
    }
    await AuditLog.collection.deleteMany({});
    // 30 rows for lender A (oldest first), 2 for lender B
    for (let i = 0; i < 30; i++) {
      await seed({
        action: i % 2 ? 'loan.approved' : 'loan.rejected',
        createdAt: new Date(Date.UTC(2026, 0, 1, 10, 0, i)),
        meta: { tag: `A-${i}`, ...(i === 0 ? { noteAdded: true } : {}) }
      });
    }
    await seed({ lenderCompany: fx.lenderB._id, entityId: fx.loanB._id, loan: fx.loanB._id, performedBy: fx.lenderAdminB._id, meta: { tag: 'B-0', noteAdded: true } });
    await seed({ lenderCompany: fx.lenderB._id, entityId: fx.loanB._id, loan: fx.loanB._id, performedBy: fx.lenderAdminB._id, meta: { tag: 'B-1' } });
    // a row on 2026-03-10 at 23:30 Lusaka (21:30 UTC) and one at 00:30 Lusaka on the 11th
    await seed({ createdAt: new Date('2026-03-10T21:30:00Z'), meta: { tag: 'late-10' } });
    await seed({ createdAt: new Date('2026-03-10T22:30:00Z'), meta: { tag: 'early-11' } });
  }, 120000);
  afterAll(async () => { await db.disconnect(); });

  describe('GET /api/audit-logs', () => {
    it('is 401 signed out', async () => {
      expect((await get('/api/audit-logs')).status).toBe(401);
    });

    it.each(['lenderOfficerA', 'employerAdminA', 'employerHrA', 'borrowerA'])('is 403 for %s', async (k) => {
      expect((await get('/api/audit-logs', fx[k])).status).toBe(403);
    });

    it('shows a lender admin only their own lender, even when asking for another', async () => {
      const res = await get(`/api/audit-logs?limit=100&lenderCompany=${fx.lenderB._id}`, fx.lenderAdminA);
      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(32);
      for (const e of res.body.data.entries) expect(String(e.lenderCompany)).toBe(String(fx.lenderA._id));
    });

    it('cannot reach another lender through the loan filter', async () => {
      const res = await get(`/api/audit-logs?loan=${fx.loanB._id}`, fx.lenderAdminA);
      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(0);
    });

    it('lets platform admin see everything and filter by lender', async () => {
      const all = await get('/api/audit-logs?limit=100', fx.platformAdmin);
      expect(all.body.data.total).toBe(34);
      const b = await get(`/api/audit-logs?lenderCompany=${fx.lenderB._id}`, fx.platformAdmin);
      expect(b.body.data.total).toBe(2);
    });

    it('pages newest first and populates people and loan number', async () => {
      const p1 = await get('/api/audit-logs?limit=10&page=1', fx.lenderAdminA);
      const p2 = await get('/api/audit-logs?limit=10&page=2', fx.lenderAdminA);
      expect(p1.body.data).toMatchObject({ page: 1, limit: 10, total: 32, totalPages: 4 });
      expect(p1.body.data.entries).toHaveLength(10);
      expect(p2.body.data.entries).toHaveLength(10);
      const ids1 = p1.body.data.entries.map((e) => e._id);
      expect(p2.body.data.entries.some((e) => ids1.includes(e._id))).toBe(false);
      const times = p1.body.data.entries.map((e) => new Date(e.createdAt).getTime());
      expect([...times].sort((a, b) => b - a)).toEqual(times);
      expect(p1.body.data.entries[0].performedBy.username).toBe('lenderadmina');
      expect(p1.body.data.entries[0].loan.loanNumber).toBeDefined();
    });

    it('caps limit at 100', async () => {
      const res = await get('/api/audit-logs?limit=5000', fx.platformAdmin);
      expect(res.body.data.limit).toBe(100);
    });

    it('filters by action, entityType and performedBy', async () => {
      const a = await get('/api/audit-logs?action=loan.rejected&limit=100', fx.lenderAdminA);
      expect(a.body.data.total).toBe(15);
      const e = await get('/api/audit-logs?entityType=product', fx.lenderAdminA);
      expect(e.body.data.total).toBe(0);
      const p = await get(`/api/audit-logs?performedBy=${fx.lenderAdminB._id}`, fx.lenderAdminA);
      expect(p.body.data.total).toBe(0);
    });

    it('to covers the whole day in Africa/Lusaka', async () => {
      const res = await get('/api/audit-logs?from=2026-03-10&to=2026-03-10&limit=100', fx.lenderAdminA);
      expect(res.status).toBe(200);
      expect(res.body.data.entries.map((e) => e.meta.tag)).toEqual(['late-10']);
      const next = await get('/api/audit-logs?from=2026-03-11&to=2026-03-11', fx.lenderAdminA);
      expect(next.body.data.entries.map((e) => e.meta.tag)).toEqual(['early-11']);
    });

    it.each([
      'action=nope',
      'entityType=nope',
      'loan=abc',
      'performedBy=abc',
      'from=yesterday',
      'to=2026-13-45',
      'from=2026-03-11&to=2026-03-10',
      'page=0',
      'page=abc',
      'limit=-1',
      'action[$ne]=x',
      'loan[$ne]=x'
    ])('returns 400 for bad filter %s', async (qs) => {
      const res = await get(`/api/audit-logs?${qs}`, fx.lenderAdminA);
      expect(res.status).toBe(400);
    });

    it('returns 400 for a bad lenderCompany from platform admin but ignores it for others', async () => {
      expect((await get('/api/audit-logs?lenderCompany=abc', fx.platformAdmin)).status).toBe(400);
      expect((await get('/api/audit-logs?lenderCompany=abc', fx.lenderAdminA)).status).toBe(200);
    });
  });

  describe('GET /api/audit-logs/loan/:loanId', () => {
    it('is 401 signed out', async () => {
      expect((await get(`/api/audit-logs/loan/${fx.loanA._id}`)).status).toBe(401);
    });

    it('lets an officer read the history of an own-tenant loan', async () => {
      const res = await get(`/api/audit-logs/loan/${fx.loanA._id}`, fx.lenderOfficerA);
      expect(res.status).toBe(200);
      expect(res.body.data.entries.length).toBe(32);
      const times = res.body.data.entries.map((e) => new Date(e.createdAt).getTime());
      expect([...times].sort((a, b) => b - a)).toEqual(times);
    });

    it('is 403 for an officer or admin on another lender\'s loan', async () => {
      expect((await get(`/api/audit-logs/loan/${fx.loanB._id}`, fx.lenderOfficerA)).status).toBe(403);
      expect((await get(`/api/audit-logs/loan/${fx.loanB._id}`, fx.lenderAdminA)).status).toBe(403);
    });

    it.each(['employerAdminA', 'employerHrA', 'borrowerA'])('is 403 for %s', async (k) => {
      expect((await get(`/api/audit-logs/loan/${fx.loanA._id}`, fx[k])).status).toBe(403);
    });

    it('is 400 for a bad id and 404 for a missing loan', async () => {
      expect((await get('/api/audit-logs/loan/abc', fx.lenderAdminA)).status).toBe(400);
      expect((await get('/api/audit-logs/loan/64b000000000000000000000', fx.lenderAdminA)).status).toBe(404);
    });
  });

  describe('GET /api/audit-logs/export', () => {
    const download = async (url, user) => {
      const res = await request(app)
        .get(url)
        .set(await authHeader(user))
        .buffer(true)
        .parse((r, cb) => {
          const chunks = [];
          r.on('data', (c) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      return res;
    };

    it('is 401 signed out and 403 for officers', async () => {
      expect((await get('/api/audit-logs/export')).status).toBe(401);
      expect((await get('/api/audit-logs/export', fx.lenderOfficerA)).status).toBe(403);
    });

    it('is 403 for employer_admin, employer_hr and borrower', async () => {
      for (const u of [fx.employerAdminA, fx.employerHrA, fx.borrowerA]) {
        expect((await get('/api/audit-logs/export', u)).status).toBe(403);
      }
    });

    it('a lender admin passing another lender\'s performedBy sees none of that lender\'s rows', async () => {
      const res = await get(`/api/audit-logs?performedBy=${fx.lenderAdminB._id}`, fx.lenderAdminA);
      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(0);
    });

    it('rejects impossible dates with 400', async () => {
      expect((await get('/api/audit-logs?from=2026-02-31', fx.lenderAdminA)).status).toBe(400);
      expect((await get('/api/audit-logs?to=2026-13-01', fx.lenderAdminA)).status).toBe(400);
      expect((await get('/api/audit-logs?from=2026-02-28', fx.lenderAdminA)).status).toBe(200);
    });

    it('returns a workbook with only the caller\'s lender rows', async () => {
      const res = await download('/api/audit-logs/export', fx.lenderAdminA);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('spreadsheetml');
      expect(res.headers['content-disposition']).toContain('attachment');
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(res.body);
      const ws = wb.worksheets[0];
      expect(ws.rowCount).toBe(33);
      const header = ws.getRow(1).values.slice(1);
      expect(header).toEqual([
        'Date and time (Africa/Lusaka)', 'Person', 'Role', 'Action', 'Record',
        'Changed fields', 'Note added', 'Before', 'After'
      ]);
      const notes = [];
      ws.eachRow((row, n) => { if (n > 1) notes.push(row.getCell(7).value); });
      // Lender A has one noteAdded row (A-0); B's noteAdded row must not appear.
      expect(notes.filter((v) => v === 'Yes')).toHaveLength(1);
      expect(notes.filter((v) => v && v !== 'Yes')).toHaveLength(0);
    });

    it('applies filters and returns 400 for bad ones', async () => {
      const res = await download('/api/audit-logs/export?action=loan.rejected', fx.lenderAdminA);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(res.body);
      expect(wb.worksheets[0].rowCount).toBe(16);
      expect((await get('/api/audit-logs/export?from=bad', fx.lenderAdminA)).status).toBe(400);
    });
  });

  it('offers no route that changes an entry', async () => {
    const entry = await AuditLog.findOne({ lenderCompany: fx.lenderA._id });
    const auth = await authHeader(fx.platformAdmin);
    for (const method of ['post', 'put', 'patch', 'delete']) {
      for (const url of ['/api/audit-logs', `/api/audit-logs/${entry._id}`, `/api/audit-logs/loan/${fx.loanA._id}`]) {
        const res = await request(app)[method](url).set(auth).send({ reason: 'x' });
        expect([404, 405]).toContain(res.status);
      }
    }
    expect(await AuditLog.countDocuments()).toBe(34);
  });
});
