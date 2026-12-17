import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import CompanySettings from './CompanySettings';

const { getMock, putMock } = vi.hoisted(() => ({ getMock: vi.fn(), putMock: vi.fn() }));

vi.mock('@/utils/api', () => ({ default: { get: getMock, put: putMock } }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const company = {
  _id: 'c1',
  name: 'Manifi Investments',
  description: 'Lender',
  lendingModel: 'direct',
  contactInfo: { phone: '0977', email: 'a@b.com' },
  address: { city: 'Lusaka' },
  publicIntake: { enabled: true, slug: 'manifi' },
  settings: { maxLoanAmount: 50000, allowMultipleLoans: false, interestRate: 15 },
};

function setup(role = 'lender_admin') {
  getMock.mockImplementation((url) => {
    if (url === '/auth/me') return Promise.resolve({ data: { success: true, data: { user: { role, company } } } });
    if (url === '/subscriptions/status') {
      return Promise.resolve({ data: { success: true, data: { exempt: false, effectiveStatus: 'active' } } });
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
  putMock.mockResolvedValue({ data: { success: true, data: { settings: { maxLoanAmount: 75000, allowMultipleLoans: true } } } });
  const { ui } = renderWithProviders(<CompanySettings />);
  return render(ui);
}

describe('CompanySettings', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows lending model read-only and no dead fields', async () => {
    setup();
    expect(await screen.findByText('Direct lending')).toBeInTheDocument();
    expect(screen.getAllByText(/Set by NdalamaHub/).length).toBeGreaterThan(0);
    for (const dead of [/interest rate/i, /repayment period/i, /auto-approval/i, /salary ratio/i, /employment period/i, /guarantor/i]) {
      expect(screen.queryByText(dead)).not.toBeInTheDocument();
    }
    expect(screen.queryByText('Save settings')).not.toBeInTheDocument();
  });

  it('saves lending rules with a numeric maxLoanAmount', async () => {
    setup();
    const input = await screen.findByLabelText('Maximum loan amount');
    const user = userEvent.setup();
    await user.clear(input);
    await user.type(input, '75000');
    await user.click(screen.getByLabelText(/more than one active loan/i));
    await user.click(screen.getByRole('button', { name: 'Save lending rules' }));
    await waitFor(() =>
      expect(putMock).toHaveBeenCalledWith('/companies/c1/settings', {
        settings: { maxLoanAmount: 75000, allowMultipleLoans: true },
      })
    );
  });

  it('blocks saving the profile with an empty phone and shows an inline error', async () => {
    setup();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    await user.clear(screen.getByLabelText('Phone'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Phone number is required')).toBeInTheDocument();
    expect(screen.getByText('Street is required')).toBeInTheDocument();
    expect(putMock).not.toHaveBeenCalled();
  });

  it('hides edit controls for lender_officer', async () => {
    setup('lender_officer');
    await screen.findByText('Direct lending');
    expect(screen.queryByRole('button', { name: 'Save lending rules' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByText('Your plan')).not.toBeInTheDocument();
  });
});
