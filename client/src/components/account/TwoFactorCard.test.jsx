import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TwoFactorCard } from './TwoFactorCard';
import { seedUser } from '@/test/utils';

const { getMock, postMock } = vi.hoisted(() => ({ getMock: vi.fn(), postMock: vi.fn() }));
vi.mock('@/utils/api', () => ({ default: { get: getMock, post: postMock, put: vi.fn() } }));

const offStatus = {
  enabled: false, required: false, preferredMethod: null, recoveryCodesLeft: 0,
  app: { enabled: false, available: true },
  email: { enabled: false, available: true, emailHint: 'm***a@gmail.com' },
};
const onStatus = { ...offStatus, enabled: true, preferredMethod: 'app', recoveryCodesLeft: 10, app: { enabled: true, available: true } };

beforeEach(() => {
  getMock.mockReset();
  postMock.mockReset();
});

describe('TwoFactorCard', () => {
  it('is hidden for borrowers', () => {
    seedUser({ id: 'b1', role: 'borrower' });
    render(<TwoFactorCard />);
    expect(screen.queryByText('Two-step sign-in')).not.toBeInTheDocument();
    expect(getMock).not.toHaveBeenCalled();
  });

  it('enrols the authenticator app and shows recovery codes once', async () => {
    seedUser({ id: 'u1', role: 'lender_admin' });
    getMock.mockResolvedValueOnce({ data: offStatus }).mockResolvedValue({ data: onStatus });
    postMock
      .mockResolvedValueOnce({ data: { secret: 'JBSWY3DPEHPK3PXP', otpauthUrl: 'otpauth://x' } })
      .mockResolvedValueOnce({ data: { enabled: true, method: 'app', recoveryCodes: ['AAAA-BBBB-CCCC-DDDD', 'EEEE-FFFF-GGGG-HHHH'] } });
    const user = userEvent.setup();
    render(<TwoFactorCard />);

    await user.click(await screen.findByRole('button', { name: 'Set up authenticator app' }));
    await user.type(screen.getByLabelText('Your password'), 'Whatever-Pass-1!');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByTestId('setup-key')).toHaveTextContent('JBSWY3DPEHPK3PXP');
    expect(screen.getByTestId('setup-qr').querySelector('svg')).not.toBeNull();
    await user.type(screen.getByLabelText('6-digit code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Turn on' }));

    expect(await screen.findByText('AAAA-BBBB-CCCC-DDDD')).toBeInTheDocument();
    // Cannot be dismissed without the tick
    const done = screen.getByRole('button', { name: 'Done' });
    expect(done).toBeDisabled();
    await user.click(screen.getByLabelText(/saved these codes/i));
    await user.click(done);
    await waitFor(() => expect(screen.queryByText('AAAA-BBBB-CCCC-DDDD')).not.toBeInTheDocument());
    // Nothing secret was stored
    expect(JSON.stringify({ ...localStorage })).not.toContain('AAAA');
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('JBSW');
  });
});
