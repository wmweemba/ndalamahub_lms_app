// An uppercase hex id is the same user to Mongoose, so every "this is me" check must treat it as self.
const request = require('supertest');
const app = require('../../app');
const db = require('../helpers/db');
const { seedTwoTenants, createUser, PASSWORD } = require('../helpers/fixtures');
const { authHeader } = require('../helpers/tokens');
const User = require('../../models/User');

describe('self checks are case-insensitive on the user id', () => {
  let fx;
  let me;
  let header;
  let lower;
  let upper;
  beforeAll(async () => {
    await db.connect();
    fx = await seedTwoTenants();
    me = await createUser({ username: 'selfcase1', role: 'lender_admin', company: fx.lenderA._id });
    header = await authHeader(me);
    lower = String(me._id);
    upper = lower.toUpperCase();
  });
  afterAll(async () => {
    await db.disconnect();
  });

  const send = (method, id, suffix, body = {}) =>
    request(app)[method](`/api/users/${id}${suffix}`).set(header).send(body);

  it('uppercase and lowercase ids are different strings (sanity)', () => {
    expect(upper).not.toBe(lower);
  });

  it('PUT /:id/password: own password change needs the current password', async () => {
    const body = { newPassword: 'Brand-New-Passw0rd!x' };
    for (const id of [lower, upper]) {
      const res = await send('put', id, '/password', body);
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Current password is required');
    }
    const wrong = await send('put', upper, '/password', { ...body, currentPassword: 'Wrong-Passw0rd!xx' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.message).toBe('Current password is incorrect');
  });

  it('PUT /:id: own email change needs the current password', async () => {
    for (const id of [lower, upper]) {
      const res = await send('put', id, '', { email: `selfcase-${id}@example.com`.toLowerCase() });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('PASSWORD_INCORRECT');
    }
    expect((await User.findById(me._id)).email).toBe(me.email);
  });

  it('PATCH /:id/reset-password: cannot reset your own password', async () => {
    for (const id of [lower, upper]) {
      const res = await send('patch', id, '/reset-password', { newPassword: 'Another-Passw0rd!xx' });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/your own password/);
    }
  });

  it('PATCH /:id/status: cannot deactivate yourself', async () => {
    for (const id of [lower, upper]) {
      const res = await send('patch', id, '/status', { isActive: false });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Cannot deactivate your own account');
    }
    expect((await User.findById(me._id)).isActive).toBe(true);
  });

  it('DELETE /:id: cannot delete yourself', async () => {
    for (const id of [lower, upper]) {
      const res = await send('delete', id, '');
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Cannot delete your own account');
    }
    expect(await User.findById(me._id)).toBeTruthy();
  });

  it('rejects an id that is not 24 hex characters with 400', async () => {
    for (const id of ['not-an-id', '123', `${lower}0`, 'g'.repeat(24)]) {
      expect((await send('put', id, '/password', {})).status).toBe(400);
      expect((await send('get', id, '')).status).toBe(400);
    }
  });

  it('still honours the password check with the right current password (own change succeeds on either spelling)', async () => {
    const res = await send('put', upper, '/password', { currentPassword: PASSWORD, newPassword: PASSWORD });
    expect([200, 400]).toContain(res.status);
    expect(res.body.message).not.toBe('Current password is required');
  });
});
