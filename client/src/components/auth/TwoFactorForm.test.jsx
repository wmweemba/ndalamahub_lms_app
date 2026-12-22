import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { TwoFactorForm } from './TwoFactorForm';
import { LoginForm } from './LoginForm';

const { postMock } = vi.hoisted(() => ({ postMock: vi.fn() }));
vi.mock('@/utils/api', () => ({ default: { post: postMock, get: vi.fn() } }));

const fail = (status, data) => Promise.reject({ response: { status, data } });

const challenge = (over = {}) => ({
  methods: ['app', 'email'],
  preferredMethod: 'app',
  emailHint: 'm***a@gmail.com',
  ...over,
});

beforeEach(() => postMock.mockReset());

describe('LoginForm', () => {
  it('shows the code step only when the server asks for it', async () => {
    postMock.mockResolvedValueOnce({
      data: { twoFactorRequired: true, ...challenge() },
    });
    const user = userEvent.setup();
    render(<MemoryRouter><LoginForm onSuccess={vi.fn()} /></MemoryRouter>);
    expect(screen.queryByLabelText('Code')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Username'), 'mary');
    await user.type(screen.getByLabelText('Password'), 'Correct-Horse-9!');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByLabelText('Code')).toBeInTheDocument();
  });

  it('goes back to the password with a message when the step expired', async () => {
    postMock
      .mockResolvedValueOnce({ data: { twoFactorRequired: true, ...challenge() } })
      .mockImplementationOnce(() =>
        fail(401, { code: 'TWO_FACTOR_EXPIRED', message: 'Your sign-in expired. Enter your password again.' })
      );
    const user = userEvent.setup();
    render(<MemoryRouter><LoginForm onSuccess={vi.fn()} /></MemoryRouter>);
    await user.type(screen.getByLabelText('Username'), 'mary');
    await user.type(screen.getByLabelText('Password'), 'Correct-Horse-9!');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await user.type(await screen.findByLabelText('Code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Verify and sign in' }));
    expect(await screen.findByText(/sign-in expired/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
  });
});

describe('TwoFactorForm', () => {
  it('opens on the preferred method and accepts a good code', async () => {
    postMock.mockResolvedValueOnce({ data: { user: { id: 'u1', role: 'lender_admin' } } });
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    render(<TwoFactorForm challenge={challenge()} onSuccess={onSuccess} onExpired={vi.fn()} onBack={vi.fn()} />);
    expect(screen.getByText('Enter your authenticator code')).toBeInTheDocument();
    const field = screen.getByLabelText('Code');
    expect(field).toHaveAttribute('inputmode', 'numeric');
    expect(field).toHaveAttribute('autocomplete', 'one-time-code');
    await user.type(field, '123456');
    await user.click(screen.getByRole('button', { name: 'Verify and sign in' }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    expect(postMock).toHaveBeenCalledWith(
      '/auth/login/two-factor',
      { method: 'app', code: '123456' },
      { skipAuthRedirect: true }
    );
  });

  it('shows an error and stays on a wrong code', async () => {
    postMock.mockImplementationOnce(() => fail(401, { code: 'TWO_FACTOR_INVALID', message: 'x' }));
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    render(<TwoFactorForm challenge={challenge()} onSuccess={onSuccess} onExpired={vi.fn()} onBack={vi.fn()} />);
    await user.type(screen.getByLabelText('Code'), '000000');
    await user.click(screen.getByRole('button', { name: 'Verify and sign in' }));
    expect(await screen.findByText(/not correct/i)).toBeInTheDocument();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Code')).toBeInTheDocument();
  });

  it('signs in with a recovery code', async () => {
    postMock.mockResolvedValueOnce({ data: { user: { id: 'u1' } } });
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    render(<TwoFactorForm challenge={challenge({ methods: ['app'] })} onSuccess={onSuccess} onExpired={vi.fn()} onBack={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Use a recovery code' }));
    await user.type(screen.getByLabelText('Recovery code'), 'ABCD-EFGH-JKLM-NPQR');
    await user.click(screen.getByRole('button', { name: 'Verify and sign in' }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    expect(postMock.mock.calls[0][1]).toEqual({ recoveryCode: 'ABCD-EFGH-JKLM-NPQR' });
  });

  it('asks before sending an email code, then counts down to resend', async () => {
    postMock.mockResolvedValueOnce({ data: { sent: true, emailHint: 'm***a@gmail.com', resendAfter: 60 } });
    const user = userEvent.setup();
    render(
      <TwoFactorForm
        challenge={challenge({ methods: ['email'], preferredMethod: 'email' })}
        onSuccess={vi.fn()} onExpired={vi.fn()} onBack={vi.fn()}
      />
    );
    expect(screen.queryByLabelText('Code')).not.toBeInTheDocument();
    expect(postMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Send code to m***a@gmail.com' }));
    expect(await screen.findByLabelText('Code')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Resend code in \d+s/ })).toBeDisabled();
  });

  it('points to the other methods when email cannot be sent', async () => {
    postMock.mockImplementationOnce(() => fail(503, { code: 'TWO_FACTOR_EMAIL_UNAVAILABLE', message: 'x' }));
    const user = userEvent.setup();
    render(
      <TwoFactorForm
        challenge={challenge({ preferredMethod: 'email' })}
        onSuccess={vi.fn()} onExpired={vi.fn()} onBack={vi.fn()}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Send code to m***a@gmail.com' }));
    expect(await screen.findByText(/use your authenticator app or a recovery code/i)).toBeInTheDocument();
    expect(screen.getByText('Enter your authenticator code')).toBeInTheDocument();
  });
});
