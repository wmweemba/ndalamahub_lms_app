// The /api/auth limiter counts attempts, not the read-only GETs made on every page load.
const request = require('supertest');
const app = require('../../app');
const db = require('../helpers/db');

describe('/api/auth rate limit', () => {
  beforeAll(async () => { await db.connect(); });
  afterAll(async () => { await db.disconnect(); });

  test('GET /api/auth/me does not use up the limit', async () => {
    const ip = '203.0.113.77';
    for (let i = 0; i < 60; i++) {
      const res = await request(app).get('/api/auth/me').set('X-Forwarded-For', ip);
      expect(res.status).toBe(401);
    }
  });

  test('POSTs are still limited per IP', async () => {
    const ip = '203.0.113.78';
    let last;
    for (let i = 0; i < 51; i++) {
      last = await request(app).post('/api/auth/login').set('X-Forwarded-For', ip)
        .send({ username: `nobody${i}`, password: 'wrong-password-1A!' });
    }
    expect(last.status).toBe(429);
  });
});
