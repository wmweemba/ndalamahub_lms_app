import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import UserManagement from './UserManagement';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));

vi.mock('@/utils/api', () => ({
  default: { get: getMock, post: vi.fn(), put: vi.fn(), delete: vi.fn(), patch: vi.fn() },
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

beforeEach(() => getMock.mockReset());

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
});
