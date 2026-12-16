import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { seedUser, renderWithProviders } from '@/test/utils';
import AccountLockedPage from './AccountLockedPage';

vi.mock('@/utils/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
import api from '@/utils/api';

function setup(role) {
  seedUser({ _id: '1', username: 'u', role });
  api.get.mockImplementation((url) => {
    if (url === '/billing/lipila/config') {
      return Promise.resolve({ data: { data: { enabled: true, amount: 300, interval: 'monthly' } } });
    }
    return Promise.resolve({ data: { data: { effectiveStatus: 'suspended' } } });
  });
  render(renderWithProviders(<AccountLockedPage />).ui);
}

beforeEach(() => vi.clearAllMocks());

describe('AccountLockedPage', () => {
  it('shows the pay card to lender_admin', async () => {
    setup('lender_admin');
    await waitFor(() => screen.getByText('Pay now to restore access'));
    expect(screen.getByRole('button', { name: 'Pay K300.00' })).toBeInTheDocument();
    expect(screen.getByText(/Pay your subscription below to restore access/)).toBeInTheDocument();
    expect(screen.queryByText(/arrange payment with Nexus/)).not.toBeInTheDocument();
  });

  it('tells lender_admin to arrange payment with Nexus when online payment is off', async () => {
    seedUser({ _id: '1', username: 'u', role: 'lender_admin' });
    api.get.mockImplementation((url) => (url === '/billing/lipila/config'
      ? Promise.resolve({ data: { data: { enabled: false } } })
      : Promise.resolve({ data: { data: { effectiveStatus: 'suspended' } } })));
    render(renderWithProviders(<AccountLockedPage />).ui);
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/billing/lipila/config'));
    await waitFor(() => screen.getByText(/arrange payment with Nexus/));
    expect(screen.queryByText('Pay now to restore access')).not.toBeInTheDocument();
  });

  it.each(['lender_officer', 'platform_admin', 'borrower'])('does not show it or query config for %s', async (role) => {
    setup(role);
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/subscriptions/status'));
    expect(screen.queryByText('Pay now to restore access')).not.toBeInTheDocument();
    expect(api.get).not.toHaveBeenCalledWith('/billing/lipila/config');
  });
});
