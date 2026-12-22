import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { renderWithProviders, seedUser } from '@/test/utils';
import ActivityLog from './ActivityLog';
import SettingsPage from '@/pages/settings/SettingsPage';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));
vi.mock('@/utils/api', () => ({ default: { get: getMock } }));

const page = (entries) => ({
  data: { success: true, data: { entries, page: 1, limit: 25, total: entries.length, totalPages: 1 } },
});

describe('ActivityLog', () => {
  beforeEach(() => getMock.mockReset());

  it('renders rows as sentences with a system entry as Automatic', async () => {
    getMock.mockResolvedValue(page([
      {
        _id: 'e1', source: 'user', action: 'loan.repayment_recorded', entityType: 'loan',
        performedBy: { firstName: 'Mary', lastName: 'Banda', username: 'mary' },
        loan: { loanNumber: 'LN20260001' }, meta: { amountEntered: 500 }, createdAt: '2026-12-01T10:00:00.000Z',
      },
      {
        _id: 'e2', source: 'system', action: 'loan.marked_overdue', entityType: 'loan',
        loan: { loanNumber: 'LN20260002' }, createdAt: '2026-12-02T01:00:00.000Z',
      },
      { _id: 'e3', source: 'user', action: 'new.thing', entityType: 'loan', performedBy: { username: 'sam' }, createdAt: '2026-12-03T01:00:00.000Z' },
    ]));
    render(renderWithProviders(<ActivityLog />).ui);
    expect(await screen.findByText('Mary Banda recorded a repayment of K500.00 on LN20260001')).toBeInTheDocument();
    expect(screen.getByText('Automatic marked a loan overdue on LN20260002')).toBeInTheDocument();
    expect(screen.getByText('sam new.thing')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export to Excel' })).toBeInTheDocument();
  });

  it('shows "A note was added" for noteAdded and never renders reason text', async () => {
    getMock.mockResolvedValue(page([
      {
        _id: 'n1', source: 'user', action: 'loan.approved', entityType: 'loan', performedBy: { username: 'amy' },
        loan: { loanNumber: 'LN20260009' }, meta: { noteAdded: true }, changedFields: [], createdAt: '2026-12-01T10:00:00.000Z',
      },
      {
        _id: 'n2', source: 'user', action: 'loan.rejected', entityType: 'loan', performedBy: { username: 'bob' },
        loan: { loanNumber: 'LN20260010' }, reason: 'old typed text', createdAt: '2026-12-01T11:00:00.000Z',
      },
    ]));
    render(renderWithProviders(<ActivityLog />).ui);
    const buttons = await screen.findAllByRole('button', { name: 'Show details' });
    fireEvent.click(buttons[0]);
    fireEvent.click(screen.getAllByRole('button', { name: /Show details|Hide details/ }).find((b) => b.getAttribute('aria-expanded') === 'false'));
    expect(screen.getAllByText('A note was added')).toHaveLength(2);
    expect(screen.queryByText(/old typed text/)).not.toBeInTheDocument();
  });

  it('shows the empty state', async () => {
    getMock.mockResolvedValue(page([]));
    render(renderWithProviders(<ActivityLog />).ui);
    expect(await screen.findByText(/No activity yet/)).toBeInTheDocument();
  });
});

describe('Settings Activity tab', () => {
  beforeEach(() => getMock.mockReset().mockResolvedValue(page([])));
  const base = { _id: 'u1', firstName: 'A', lastName: 'B', username: 'ab' };

  it.each([
    ['lender_admin', true],
    ['platform_admin', true],
    ['lender_officer', false],
    ['employer_admin', false],
    ['employer_hr', false],
    ['borrower', false],
  ])('%s sees the tab: %s', (role, visible) => {
    seedUser({ ...base, role });
    render(renderWithProviders(<SettingsPage />).ui);
    const nav = screen.queryByRole('navigation', { name: 'Settings sections' });
    const found = nav ? !!Array.from(nav.querySelectorAll('button')).find((b) => b.textContent.startsWith('Activity')) : false;
    expect(found).toBe(visible);
  });
});
