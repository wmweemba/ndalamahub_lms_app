import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { seedUser, renderWithProviders } from '@/test/utils';
import LenderSubscriptionPanel from './LenderSubscriptionPanel';

vi.mock('@/utils/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
import api from '@/utils/api';

const base = { amount: 300, currency: 'ZMW', interval: 'monthly', accessUntil: '2099-01-15T00:00:00.000Z', nextAccessUntil: '2099-02-15T00:00:00.000Z' };

function setup(config) {
  api.get.mockImplementation((url) => {
    if (url === '/billing/lipila/config') return Promise.resolve({ data: { data: { ...base, ...config } } });
    return Promise.resolve({ data: { data: [] } });
  });
  render(renderWithProviders(<LenderSubscriptionPanel />).ui);
}

beforeEach(() => {
  vi.clearAllMocks();
  seedUser({ _id: '1', username: 'admin', role: 'lender_admin', email: 'admin@example.test' });
});

describe('LenderSubscriptionPanel', () => {
  it('shows the pay card and fee when enabled', async () => {
    setup({ enabled: true });
    await waitFor(() => screen.getByRole('button', { name: 'Pay K300.00' }));
    expect(screen.getByText('K300.00 per month')).toBeInTheDocument();
    expect(screen.getByText(/Paying now extends access to/)).toBeInTheDocument();
  });

  it('hides the pay card and points to Nexus when not enabled', async () => {
    setup({ enabled: false });
    await waitFor(() => screen.getByText('contact Nexus'));
    expect(screen.queryByRole('button', { name: /^Pay K/ })).not.toBeInTheDocument();
  });
});
