import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TwoFactorSetupPage } from './TwoFactorSetupPage';
import { seedUser } from '@/test/utils';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));
vi.mock('@/utils/api', () => ({ default: { get: getMock, post: vi.fn() } }));

beforeEach(() => getMock.mockReset());

describe('TwoFactorSetupPage', () => {
  it('offers only the authenticator app to a platform admin', async () => {
    seedUser({ id: 'p', role: 'platform_admin' });
    getMock.mockResolvedValue({ data: {
      enabled: false, required: true, preferredMethod: null, recoveryCodesLeft: 0,
      app: { enabled: false, available: true },
      email: { enabled: false, available: false, emailHint: 'p***n@example.com' },
    } });
    render(<MemoryRouter><TwoFactorSetupPage /></MemoryRouter>);
    expect(await screen.findByRole('button', { name: 'Set up authenticator app' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Set up email code' })).not.toBeInTheDocument();
    expect(screen.getByText(/Not available for platform admins/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });
});
