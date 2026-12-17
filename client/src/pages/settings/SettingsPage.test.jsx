import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { seedUser } from '@/test/utils';
import SettingsPage from './SettingsPage';

vi.mock('@/utils/api', () => ({
  default: { get: vi.fn(() => new Promise(() => {})), post: vi.fn() },
}));
vi.mock('@/components/settings/UserManagement', () => ({ default: () => <div>users-stub</div> }));
vi.mock('@/components/settings/CompanySettings', () => ({ default: () => <div>company-stub</div> }));
vi.mock('@/components/settings/PlatformOverview', () => ({ default: () => <div>system-stub</div> }));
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

describe('SettingsPage tabs by role', () => {
  it('hides Company Settings and Company profile from platform_admin', () => {
    renderAt('platform_admin');
    expect(screen.queryByText('Company Settings')).not.toBeInTheDocument();
    expect(screen.queryByText('Company profile')).not.toBeInTheDocument();
    expect(screen.getByText('Platform overview')).toBeInTheDocument();
    expect(screen.getByText('Billing')).toBeInTheDocument();
  });

  it('shows Company profile to lender_admin', () => {
    renderAt('lender_admin');
    expect(screen.getByText('Company profile')).toBeInTheDocument();
    expect(screen.queryByText('Platform overview')).not.toBeInTheDocument();
  });
});

describe('SettingsPage phone list-then-detail', () => {
  it('has no back button when no section is chosen', () => {
    renderAt('lender_admin');
    expect(screen.queryByRole('button', { name: /^Settings$/ })).not.toBeInTheDocument();
  });

  it('shows a back button with ?tab= and returns to the list', () => {
    renderAt('lender_admin', '/settings?tab=company');
    expect(screen.getByText('company-stub')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Settings$/ }));
    expect(screen.queryByRole('button', { name: /^Settings$/ })).not.toBeInTheDocument();
  });

  it('choosing a section sets the tab and shows the back button', () => {
    renderAt('lender_admin');
    fireEvent.click(screen.getByRole('button', { name: /Company profile/ }));
    expect(screen.getByText('company-stub')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Settings$/ })).toBeInTheDocument();
  });
});
