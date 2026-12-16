import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { renderWithProviders } from '@/test/utils';
import PlatformOverview from './PlatformOverview';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));
vi.mock('@/utils/api', () => ({ default: { get: getMock } }));

const overview = {
  lenders: {
    total: 3, trialing: 1, active: 1, past_due: 1, read_only: 0, suspended: 0, cancelled: 0,
    attention: [{ _id: 'l1', name: 'Late Lender Ltd', status: 'past_due', accessUntil: '2020-01-01T00:00:00.000Z' }],
  },
  revenue: { mrr: 600, currency: 'ZMW', paymentsThisMonth: { count: 2, total: 1200 } },
  totals: { usersByRole: { lender_admin: 2 }, borrowers: 5, loansByStatus: { in_arrears: 1 } },
  health: {
    uptimeSeconds: 90061, appVersion: '1.0.0', nodeVersion: 'v20', mongoVersion: null,
    integrations: { email: true, telegram: false, lipilaConfigured: false, lipilaEnabled: false, cron: true },
  },
  recentBillingActivity: [],
};

describe('PlatformOverview', () => {
  it('renders KPIs, attention list and integration flags', async () => {
    getMock.mockResolvedValue({ data: { success: true, data: overview } });
    render(renderWithProviders(<PlatformOverview />).ui);
    expect(await screen.findByText('K600.00')).toBeInTheDocument();
    expect(screen.getByText('K1,200.00')).toBeInTheDocument();
    expect(screen.getByText('Late Lender Ltd')).toBeInTheDocument();
    expect(screen.getByText('Past due')).toBeInTheDocument();
    expect(screen.getAllByText('Not configured').length).toBeGreaterThan(0);
    expect(screen.getByText('Unknown')).toBeInTheDocument();
  });
});
