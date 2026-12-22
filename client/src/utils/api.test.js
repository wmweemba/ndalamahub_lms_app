import { describe, it, expect, afterEach } from 'vitest';
import api from './api';

const original = window.location;
afterEach(() => {
  Object.defineProperty(window, 'location', { value: original, writable: true, configurable: true });
});

function respondWith(status, data, config = {}) {
  const adapter = (cfg) =>
    Promise.reject(Object.assign(new Error('fail'), { config: cfg, response: { status, data, config: cfg } }));
  return api.get('/anything', { adapter, ...config }).catch((e) => e);
}

describe('api interceptor', () => {
  it('sends TWO_FACTOR_SETUP_REQUIRED to the setup screen', async () => {
    Object.defineProperty(window, 'location', { value: { pathname: '/loans', href: '' }, writable: true, configurable: true });
    await respondWith(403, { code: 'TWO_FACTOR_SETUP_REQUIRED' });
    expect(window.location.href).toBe('/two-factor-setup');
  });

  it('leaves sign-in 401s with TWO_FACTOR codes to the sign-in screen', async () => {
    Object.defineProperty(window, 'location', { value: { pathname: '/somewhere', href: '' }, writable: true, configurable: true });
    await respondWith(401, { code: 'TWO_FACTOR_INVALID' });
    expect(window.location.href).toBe('');
  });
});
