import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import LoanHistorySection from './LoanHistorySection';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));
vi.mock('@/utils/api', () => ({ default: { get: getMock } }));

describe('LoanHistorySection', () => {
  beforeEach(() => getMock.mockReset());

  it('does not fetch until opened, then shows entries as sentences', async () => {
    getMock.mockResolvedValue({
      data: {
        success: true,
        data: {
          entries: [
            {
              _id: 'e1', source: 'user', action: 'loan.repayment_recorded', entityType: 'loan',
              performedBy: { firstName: 'Mary', lastName: 'Banda' },
              meta: { amountEntered: 500 }, createdAt: '2026-12-01T10:00:00.000Z',
            },
            { _id: 'e2', source: 'system', action: 'loan.mystery', entityType: 'loan', createdAt: '2026-12-02T10:00:00.000Z' },
          ],
        },
      },
    });
    render(renderWithProviders(<LoanHistorySection loanId="loan-1" />).ui);
    expect(getMock).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: /history/i }));
    expect(await screen.findByText('Mary Banda recorded a repayment of K500.00')).toBeInTheDocument();
    expect(screen.getByText('Automatic loan.mystery')).toBeInTheDocument();
    expect(getMock).toHaveBeenCalledWith('/audit-logs/loan/loan-1');
  });

  it('shows the empty state', async () => {
    getMock.mockResolvedValue({ data: { success: true, data: { entries: [] } } });
    render(renderWithProviders(<LoanHistorySection loanId="loan-1" />).ui);
    await userEvent.click(screen.getByRole('button', { name: /history/i }));
    expect(await screen.findByText(/No activity yet/)).toBeInTheDocument();
  });
});
