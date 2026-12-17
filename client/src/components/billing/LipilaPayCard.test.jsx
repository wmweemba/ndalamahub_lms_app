import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { seedUser } from '@/test/utils';
import LipilaPayCard from './LipilaPayCard';

vi.mock('@/utils/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
import api from '@/utils/api';

const config = { enabled: true, amount: 300, currency: 'ZMW', interval: 'monthly' };

function setup() {
  const queryClient = new QueryClient();
  const spy = vi.spyOn(queryClient, 'invalidateQueries');
  render(
    <QueryClientProvider client={queryClient}>
      <LipilaPayCard config={config} />
    </QueryClientProvider>
  );
  return spy;
}

beforeEach(() => {
  vi.clearAllMocks();
  seedUser({ _id: '1', username: 'admin', role: 'lender_admin', email: 'admin@example.test' });
});
afterEach(() => vi.useRealTimers());

describe('LipilaPayCard', () => {
  it('goes pending then success and invalidates the subscription status query', async () => {
    vi.useFakeTimers();
    api.post.mockResolvedValue({ data: { data: { attemptId: 'a1', status: 'pending', maskedMsisdn: '•••567' } } });
    api.get
      .mockResolvedValueOnce({ data: { data: { status: 'pending' } } })
      .mockResolvedValueOnce({ data: { data: { status: 'success', accessUntil: '2099-01-15T00:00:00.000Z' } } });
    const spy = setup();

    fireEvent.change(screen.getByLabelText('Mobile money number'), { target: { value: '0971234567' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pay K300.00' }));
    });
    expect(api.post).toHaveBeenCalledWith('/billing/lipila/initiate', { msisdn: '0971234567' });
    expect(screen.getByText(/Approve the PIN prompt/)).toBeInTheDocument();

    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(screen.getByText(/Approve the PIN prompt/)).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });

    expect(screen.getByText('Payment received')).toBeInTheDocument();
    expect(spy).toHaveBeenCalledWith({ queryKey: ['subscription-status'] });
  });

  it('shows the Zambian-number copy for INVALID_MSISDN', async () => {
    api.post.mockRejectedValue({ response: { data: { code: 'INVALID_MSISDN' } } });
    setup();
    fireEvent.change(screen.getByLabelText('Mobile money number'), { target: { value: '12' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pay K300.00' }));
    });
    expect(
      screen.getByText('Enter a Zambian mobile number, like 0971234567 or 0571234567')
    ).toBeInTheDocument();
  });

  it('times out after 150 s and offers Try again', async () => {
    vi.useFakeTimers();
    api.post.mockResolvedValue({ data: { data: { attemptId: 'a2', status: 'pending' } } });
    api.get.mockResolvedValue({ data: { data: { status: 'pending' } } });
    setup();
    fireEvent.change(screen.getByLabelText('Mobile money number'), { target: { value: '0571234567' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pay K300.00' }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(151000); });
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
