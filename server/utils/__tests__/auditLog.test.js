const mongoose = require('mongoose');
const db = require('../../tests/helpers/db');
const AuditLog = require('../../models/AuditLog');
const audit = require('../auditLog');
const { auditScopeFilter } = require('../tenantScope');

jest.mock('../telegram', () => ({ sendTelegramMessage: jest.fn().mockResolvedValue({ skipped: true }) }));
const { sendTelegramMessage } = require('../telegram');

beforeAll(db.connect);
afterAll(db.disconnect);
beforeEach(db.clear);

const oid = () => new mongoose.Types.ObjectId();
const base = () => ({ source: 'system', action: 'loan.created', entityType: 'loan', entityId: oid() });

describe('AuditLog append-only', () => {
  test('rejects every update, delete and re-save path', async () => {
    const row = await AuditLog.create(base());
    const ops = [
      () => AuditLog.updateOne({ _id: row._id }, { reason: 'x' }),
      () => AuditLog.updateMany({}, { reason: 'x' }),
      () => AuditLog.findOneAndUpdate({ _id: row._id }, { reason: 'x' }),
      () => AuditLog.replaceOne({ _id: row._id }, base()),
      () => AuditLog.findOneAndReplace({ _id: row._id }, base()),
      () => AuditLog.deleteOne({ _id: row._id }),
      () => AuditLog.deleteMany({}),
      () => AuditLog.findOneAndDelete({ _id: row._id }),
      () => row.updateOne({ reason: 'x' }),
      () => row.deleteOne(),
      () => { row.reason = 'changed'; return row.save(); },
      () => AuditLog.bulkWrite([{ insertOne: { document: base() } }]),
      () => AuditLog.insertMany([base()])
    ];
    for (const op of ops) await expect(Promise.resolve().then(op)).rejects.toThrow(/append-only/);
    expect(await AuditLog.countDocuments()).toBe(1);
  });
});

describe('logAudit', () => {
  test('writes a row and takes the actor from req.user', async () => {
    const uid = oid();
    const row = await audit.logAudit({
      req: { user: { id: uid, role: 'lender_admin' } },
      source: 'system',
      ...{ action: 'product.updated', entityType: 'product', entityId: oid() },
      before: { a: 1, b: 2 }, after: { a: 1, b: 3 }
    });
    expect(row.source).toBe('user');
    expect(String(row.performedBy)).toBe(String(uid));
    expect(row.performedByRole).toBe('lender_admin');
    expect(row.changedFields).toEqual(['b']);
  });

  test('returns null, does not throw and alerts once when the write fails', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    sendTelegramMessage.mockClear();
    const bad = { source: 'system', action: 'not.an.action', entityType: 'loan', entityId: oid() };
    await expect(audit.logAudit(bad)).resolves.toBeNull();
    await expect(audit.logAudit(bad)).resolves.toBeNull();
    expect(sendTelegramMessage).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});

describe('snapshots', () => {
  test('snapshot is unaffected by later mutation', () => {
    const product = { name: 'P', fees: { a: 1 }, __v: 3, createdAt: new Date(), updatedAt: new Date() };
    const snap = audit.snapshotProduct(product);
    product.fees.a = 99;
    product.name = 'Q';
    expect(snap.name).toBe('P');
    expect(snap.fees.a).toBe(1);
    expect(snap.__v).toBeUndefined();
    expect(snap.createdAt).toBeUndefined();
  });

  test('loan snapshot reads rolloverCount and tolerates balance errors', () => {
    const loan = {
      loanNumber: 'LN1', status: 'active', amount: 100, interestRate: 25, term: 30, termUnit: 'days',
      totalAmount: 125, rolloverCount: 2,
      calculateRemainingBalance: () => { throw new Error('boom'); }
    };
    const s = audit.snapshotLoan(loan);
    expect(s.rolloverCount).toBe(2);
    expect(s.remainingBalance).toBeNull();
    loan.calculateRemainingBalance = () => 42;
    expect(audit.snapshotLoan(loan).remainingBalance).toBe(42);
  });

  test('user snapshot has no personal data', () => {
    const s = audit.snapshotUser({
      role: 'borrower', isActive: true, company: oid(), firstName: 'A', lastName: 'B',
      email: 'a@b.c', phone: '1', nrc: '123/45/6', password: 'secret'
    });
    expect(Object.keys(s).sort()).toEqual(['company', 'isActive', 'role']);
  });

  test('changedKeys is sorted and ignores equal values', () => {
    expect(audit.changedKeys({ b: 1, a: 1, c: 2 }, { b: 2, a: 2, c: 2 })).toEqual(['a', 'b']);
    expect(audit.changedKeys(null, { x: 1 })).toEqual(['x']);
  });
});

describe('auditScopeFilter', () => {
  const company = oid();
  test('by role', () => {
    expect(auditScopeFilter({ role: 'platform_admin' })).toEqual({});
    expect(auditScopeFilter({ role: 'lender_admin', company })).toEqual({ lenderCompany: company });
    expect(auditScopeFilter({ role: 'lender_admin' })).toEqual({ _id: null });
    for (const role of ['lender_officer', 'employer_admin', 'employer_hr', 'borrower']) {
      expect(auditScopeFilter({ role, company })).toEqual({ _id: null });
    }
  });
});
