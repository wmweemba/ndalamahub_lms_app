import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import EditUserDialog from './EditUserDialog';
import { seedUser } from '@/test/utils';

const { getMock, putMock, postMock } = vi.hoisted(() => ({ getMock: vi.fn(), putMock: vi.fn(), postMock: vi.fn() }));
vi.mock('@/utils/api', () => ({ default: { get: getMock, put: putMock, post: postMock, patch: vi.fn() } }));

const target = {
  _id: 'u1', firstName: 'Mary', lastName: 'Banda', username: 'mbanda', email: 'mary@example.com',
  phone: '0977000111', role: 'lender_admin', isActive: true, company: 'c1',
  twoFactor: { enabled: true },
};

beforeEach(() => {
  getMock.mockReset().mockResolvedValue({ data: [] });
  putMock.mockReset();
  postMock.mockReset();
});

describe('EditUserDialog', () => {
  it('asks for the current password only when you change your own email', async () => {
    seedUser({ id: 'u1', _id: 'u1', role: 'lender_admin' });
    const user = userEvent.setup();
    render(<EditUserDialog user={target} onClose={vi.fn()} onUserUpdated={vi.fn()} />);
    expect(screen.queryByLabelText(/Current password/)).not.toBeInTheDocument();
    const email = screen.getByLabelText(/Email/);
    await user.clear(email);
    await user.type(email, 'new@example.com');
    expect(screen.getByLabelText(/Current password/)).toBeInTheDocument();
  });

  it('does not ask for it when an admin edits someone else', async () => {
    seedUser({ id: 'admin', _id: 'admin', role: 'platform_admin' });
    const user = userEvent.setup();
    render(<EditUserDialog user={target} onClose={vi.fn()} onUserUpdated={vi.fn()} />);
    const email = screen.getByLabelText(/Email/);
    await user.clear(email);
    await user.type(email, 'new@example.com');
    expect(screen.queryByLabelText(/Current password/)).not.toBeInTheDocument();
  });

  it('offers a two-step reset to an admin, behind a confirm', async () => {
    seedUser({ id: 'admin', _id: 'admin', role: 'platform_admin' });
    postMock.mockResolvedValueOnce({ data: { success: true } });
    const user = userEvent.setup();
    render(<EditUserDialog user={target} onClose={vi.fn()} onUserUpdated={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Reset two-step sign-in' }));
    expect(postMock).not.toHaveBeenCalled();
    const buttons = await screen.findAllByRole('button', { name: 'Reset two-step sign-in' });
    await user.click(buttons[buttons.length - 1]);
    expect(postMock).toHaveBeenCalledWith('/users/u1/two-factor/reset');
  });
});
