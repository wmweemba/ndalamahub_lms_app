import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { seedUser } from '@/test/utils';
import SettingsPage from './SettingsPage';

vi.mock('@/utils/api', () => ({
  default: { get: vi.fn(() => new Promise(() => {})), post: vi.fn() },
}));
vi.mock('@/components/settings/UserManagement', () => ({ default: () => <div>users-stub</div> }));
vi.mock('@/components/settings/CompanySettings', () => ({ default: () => <div>company-stub</div> }));
vi.mock('@/components/settings/SystemSettings', () => ({ default: () => <div>system-stub</div> }));
vi.mock('@/components/settings/SubscriptionManagement', () => ({ default: () => <div>billing-stub</div> }));
vi.mock('@/components/billing/LenderSubscriptionPanel', () => ({ default: () => <div>panel-stub</div> }));

function renderAt(role, url = '/settings') {
  seedUser({ _id: '1', username: 'u', role });
  render(
    <MemoryRouter initialEntries={[url]}>
      <QueryClientProvider client={new QueryClient()}>
        <SettingsPage />
      </QueryClientProvider>
    </MemoryRouter>
  );
}

beforeEach(() => vi.clearAllMocks());

describe('SettingsPage subscription tab', () => {
  it('is shown to lender_admin', () => {
    renderAt('lender_admin');
    expect(screen.getAllByText('Subscription').length).toBeGreaterThan(0);
  });

  it.each(['lender_officer', 'platform_admin'])('is hidden from %s', (role) => {
    renderAt(role);
    expect(screen.queryByText('Subscription')).not.toBeInTheDocument();
  });

  it('opens from ?tab=subscription', () => {
    renderAt('lender_admin', '/settings?tab=subscription');
    expect(screen.getAllByText('panel-stub').length).toBeGreaterThan(0);
    expect(screen.queryByText('users-stub')).not.toBeInTheDocument();
  });

  it('ignores ?tab=subscription for platform_admin', () => {
    renderAt('platform_admin', '/settings?tab=subscription');
    expect(screen.queryByText('panel-stub')).not.toBeInTheDocument();
  });
});
