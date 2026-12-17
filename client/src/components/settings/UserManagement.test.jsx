import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import UserManagement from './UserManagement';

const { getMock, deleteMock, patchMock } = vi.hoisted(() => ({
  getMock: vi.fn(), deleteMock: vi.fn(), patchMock: vi.fn(),
}));

vi.mock('@/utils/api', () => ({
  default: { get: getMock, post: vi.fn(), put: vi.fn(), delete: deleteMock, patch: patchMock },
}));

const users = [
  {
    _id: 'u1', firstName: 'Mary', lastName: 'Banda', username: 'mbanda',
    email: 'mary@example.com', phone: '0977000111', role: 'lender_officer',
    isActive: true, company: { _id: 'c1', name: 'Manifi Investments' }, lastLogin: null,
  },
  {
    _id: 'u2', firstName: 'John', lastName: 'Phiri', username: 'jphiri',
    email: 'john@example.com', phone: '0966000222', role: 'borrower',
    isActive: false, company: { _id: 'c2', name: 'Acme Ltd' }, department: 'Finance',
  },
];

function mockApi(role) {
  getMock.mockImplementation((url) => {
    if (url === '/users') return Promise.resolve({ data: { success: true, data: users } });
    if (url === '/auth/me') {
      return Promise.resolve({ data: { success: true, data: { user: { _id: 'me', role } } } });
    }
    return Promise.resolve({ data: { success: true, data: [] } });
  });
}

beforeEach(() => {
  getMock.mockReset();
  deleteMock.mockReset();
  patchMock.mockReset();
});

describe('UserManagement', () => {
  it('renders rows with name, role and status', async () => {
    mockApi('lender_admin');
    render(<UserManagement />);
    expect((await screen.findAllByText('Mary Banda')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Lender Officer').length).toBeGreaterThan(0);
    expect(screen.getAllByText('active').length).toBeGreaterThan(0);
    expect(screen.getAllByText('inactive').length).toBeGreaterThan(0);
  });

  it('opens the detail panel with email and phone when a row is clicked', async () => {
    mockApi('lender_admin');
    render(<UserManagement />);
    const user = userEvent.setup();
    const cells = await screen.findAllByText('John Phiri');
    await user.click(cells[0]);
    expect(await screen.findByText('john@example.com')).toBeInTheDocument();
    expect(screen.getByText('0966000222')).toBeInTheDocument();
  });

  it('shows the Company filter for platform_admin only', async () => {
    mockApi('platform_admin');
    const first = render(<UserManagement />);
    await waitFor(() => expect(screen.getByLabelText('Filter by company')).toBeInTheDocument());
    first.unmount();

    mockApi('lender_admin');
    render(<UserManagement />);
    await screen.findAllByText('Mary Banda');
    await waitFor(() => expect(getMock).toHaveBeenCalledWith('/auth/me'));
    expect(screen.queryByLabelText('Filter by company')).not.toBeInTheDocument();
  });

  it('keeps the row and shows inactive when delete returns deactivated', async () => {
    mockApi('lender_admin');
    deleteMock.mockResolvedValue({ data: { success: true, data: { deleted: false, deactivated: true } } });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<UserManagement />);
    const user = userEvent.setup();
    const cells = await screen.findAllByText('Mary Banda');
    await user.click(cells[0]);
    await user.click(await screen.findByRole('button', { name: /delete/i }));
    await waitFor(() => expect(deleteMock).toHaveBeenCalledWith('/users/u1'));
    await waitFor(() => expect(screen.getByRole('button', { name: /^activate$/i })).toBeInTheDocument());
    expect(screen.getAllByText('Mary Banda').length).toBeGreaterThan(0);
  });

  it('offers Activate in the detail sheet for an inactive user and toggles status', async () => {
    mockApi('lender_admin');
    patchMock.mockResolvedValue({ data: { success: true } });
    render(<UserManagement />);
    const user = userEvent.setup();
    const cells = await screen.findAllByText('John Phiri');
    await user.click(cells[0]);
    await user.click(await screen.findByRole('button', { name: /^activate$/i }));
    await waitFor(() => expect(patchMock).toHaveBeenCalledWith('/users/u2/status', { isActive: true }));
    expect(await screen.findByRole('button', { name: /^deactivate$/i })).toBeInTheDocument();
  });
});
