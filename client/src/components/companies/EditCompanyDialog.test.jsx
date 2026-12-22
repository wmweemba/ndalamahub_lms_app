import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { EditCompanyDialog } from './EditCompanyDialog';
import { seedUser } from '@/test/utils';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));
vi.mock('@/utils/api', () => ({ default: { get: getMock, put: vi.fn() } }));

const lender = {
  _id: 'c1', name: 'Manifi', type: 'lender', lendingModel: 'direct',
  security: { requireTwoFactor: false }, contactInfo: {}, address: {},
};

beforeEach(() => getMock.mockReset().mockResolvedValue({ data: [] }));

describe('EditCompanyDialog two-step switch', () => {
  it('is shown to platform admins on lender companies', () => {
    seedUser({ id: 'p', role: 'platform_admin' });
    render(<EditCompanyDialog company={lender} open onClose={vi.fn()} onSuccess={vi.fn()} />);
    expect(screen.getByRole('switch', { name: /Require two-step sign-in for staff/ })).toBeInTheDocument();
  });

  it('is hidden from lender admins', () => {
    seedUser({ id: 'l', role: 'lender_admin', company: 'c1' });
    render(<EditCompanyDialog company={lender} open onClose={vi.fn()} onSuccess={vi.fn()} />);
    expect(screen.queryByText(/Require two-step sign-in for staff/)).not.toBeInTheDocument();
  });
});
