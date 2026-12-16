import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { seedUser, renderWithProviders } from '@/test/utils';
import SubscriptionManagement from './SubscriptionManagement';

const { getMock, postMock, putMock, lender } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  putMock: vi.fn(),
  lender: {
    _id: 'lender-1',
    name: 'Manifi Investments',
    subscription: {
      status: 'active',
      plan: 'standard',
      trialEndsAt: '2020-03-05T00:00:00.000Z',
      currentPeriodEnd: '2099-01-15T00:00:00.000Z',
    },
  },
}));

vi.mock('@/utils/api', () => ({
  default: { get: getMock, post: postMock, put: putMock },
}));

const paymentsFixture = [
  {
    _id: 'pay-1',
    amount: 1500,
    currency: 'ZMW',
    method: 'mobile_money',
    reference: 'MM-REF-77',
    periodStart: '2099-01-15T00:00:00.000Z',
    periodEnd: '2099-04-15T00:00:00.000Z',
    createdAt: '2026-10-20T10:00:00.000Z',
    recordedBy: { firstName: 'Nexus', lastName: 'Admin', username: 'nexus' },
  },
];

const auditFixture = [
  {
    _id: 'aud-1',
    action: 'subscription.status_changed',
    source: 'system',
    performedBy: null,
    changedFields: ['status'],
    before: { status: 'active' },
    after: { status: 'past_due' },
    createdAt: '2026-10-19T02:00:00.000Z',
  },
];

function mockGets({ payments = paymentsFixture, entries = auditFixture, lenders = [lender] } = {}) {
  getMock.mockImplementation((url) => {
    if (url === '/subscriptions') return Promise.resolve({ data: { success: true, data: { lenders } } });
    if (url.endsWith('/payments')) return Promise.resolve({ data: { success: true, data: { payments } } });
    if (url.endsWith('/audit')) return Promise.resolve({ data: { success: true, data: { entries } } });
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
}

function renderPage() {
  const { ui } = renderWithProviders(<SubscriptionManagement />);
  return render(ui);
}

beforeEach(() => {
  getMock.mockReset();
  postMock.mockReset();
  putMock.mockReset();
  Element.prototype.hasPointerCapture = Element.prototype.hasPointerCapture || (() => false);
  Element.prototype.setPointerCapture = Element.prototype.setPointerCapture || (() => {});
  Element.prototype.releasePointerCapture = Element.prototype.releasePointerCapture || (() => {});
  Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || (() => {});
  seedUser({ _id: 'u1', username: 'nexus', role: 'platform_admin', firstName: 'Nexus' });
  mockGets();
});

async function openAction(user, action, lenderName = 'Manifi Investments') {
  await screen.findByText(lenderName);
  await user.click(screen.getByRole('button', { name: `Manage ${lenderName}` }));
  await user.click(await screen.findByRole('menuitem', { name: action }));
  return screen.findByRole('dialog');
}

async function openRecordDialog(user) {
  return openAction(user, /Record payment/i);
}

describe('SubscriptionManagement billing table', () => {
  it('does not render a stale trial date for an active lender', async () => {
    renderPage();
    await screen.findByText('Manifi Investments');
    expect(screen.getByText('15 Jan 2099')).toBeInTheDocument();
    expect(screen.queryByText('5 Mar 2020')).not.toBeInTheDocument();
  });
});

describe('Summary strip, status label and ordering', () => {
  const mk = (id, name, status, billing) => ({
    _id: id,
    name,
    subscription: { status, currentPeriodEnd: '2099-01-15T00:00:00.000Z', billing },
  });

  it('normalises MRR to monthly and excludes the platform owner', async () => {
    seedUser({ _id: 'u1', username: 'nexus', role: 'platform_admin', company: 'n' });
    mockGets({
      lenders: [
        mk('a', 'Alpha', 'active', { amount: 900, interval: 'quarterly' }),
        mk('b', 'Bravo', 'active', { amount: 1200, interval: 'annual' }),
        mk('n', 'Nexus', 'active', { amount: 5000, interval: 'monthly' }),
      ],
    });
    renderPage();
    await screen.findByText('Alpha');
    // 900/3 + 1200/12 = 400; Nexus excluded
    expect(screen.getByText('K400.00')).toBeInTheDocument();
  });

  it('pins the platform owner last with a label, needs-attention first', async () => {
    seedUser({ _id: 'u1', username: 'nexus', role: 'platform_admin', company: 'n' });
    mockGets({
      lenders: [mk('n', 'Nexus', 'past_due'), mk('a', 'Alpha', 'active'), mk('b', 'Bravo', 'past_due')],
    });
    renderPage();
    await screen.findByText('Alpha');
    const rows = screen
      .getAllByRole('row')
      .map((r) => r.textContent)
      .filter((t) => /Alpha|Bravo|Nexus/.test(t));
    expect(rows[0]).toMatch(/Bravo/);
    expect(rows[1]).toMatch(/Alpha/);
    expect(rows[2]).toMatch(/Nexus/);
    expect(screen.getByText('Platform owner')).toBeInTheDocument();
  });

  it('renders the Past due label in one element', async () => {
    mockGets({ lenders: [mk('b', 'Bravo', 'past_due')] });
    renderPage();
    await screen.findByText('Bravo');
    expect(screen.getAllByText('Past due').length).toBeGreaterThan(0);
  });
});

describe('Fee column and Billing setup', () => {
  const withFee = {
    _id: 'lender-2',
    name: 'Test Lender Two',
    subscription: {
      status: 'active',
      plan: 'standard',
      currentPeriodEnd: '2099-01-15T00:00:00.000Z',
      billing: { amount: 300, currency: 'ZMW', interval: 'monthly', selfServeEnabled: true },
    },
  };

  it('renders the fee or Not set', async () => {
    mockGets({ lenders: [lender, withFee] });
    renderPage();
    await screen.findByText('Test Lender Two');
    expect(screen.getByText('K300.00 / month')).toBeInTheDocument();
    expect(screen.getByText('Not set')).toBeInTheDocument();
  });

  it('keeps the online switch disabled until valid, then saves via PUT', async () => {
    putMock.mockResolvedValue({ data: { success: true, data: {} } });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openAction(user, /Billing setup/i);
    const toggle = within(dialog).getByRole('switch');
    expect(toggle).toBeDisabled();

    await user.type(within(dialog).getByLabelText(/Amount/i), '900');
    expect(toggle).toBeDisabled();
    await user.click(within(dialog).getByRole('combobox', { name: /Interval/i }));
    await user.click(await screen.findByRole('option', { name: 'Quarterly' }));
    await waitFor(() => expect(toggle).not.toBeDisabled());

    await user.click(toggle);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(putMock).toHaveBeenCalledWith('/subscriptions/lender-1/billing-config', {
        amount: 900,
        interval: 'quarterly',
        selfServeEnabled: true,
      })
    );
  });
});

describe('Record payment dialog', () => {
  it('previews the period end for 3 months and posts the expected body', async () => {
    postMock.mockResolvedValue({
      data: { success: true, data: { company: { ...lender }, payment: {} } },
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openRecordDialog(user);

    await user.type(within(dialog).getByLabelText(/Amount/i), '1500');
    await user.click(within(dialog).getByRole('combobox', { name: /Period/i }));
    await user.click(await screen.findByRole('option', { name: '3 months' }));
    expect(within(dialog).getByTestId('period-preview')).toHaveTextContent('15 Apr 2099');

    await user.type(within(dialog).getByLabelText(/Reference/i), 'MM-REF-77');
    await user.click(within(dialog).getByRole('button', { name: 'Record payment' }));

    await waitFor(() =>
      expect(postMock).toHaveBeenCalledWith('/subscriptions/lender-1/payments', {
        amount: 1500,
        method: 'mobile_money',
        plan: 'standard',
        reference: 'MM-REF-77',
        periodMonths: 3,
      })
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows the server message on a 409', async () => {
    postMock.mockRejectedValue({
      response: { status: 409, data: { success: false, message: 'A payment with this reference has already been recorded' } },
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openRecordDialog(user);

    await user.type(within(dialog).getByLabelText(/Amount/i), '100');
    await user.type(within(dialog).getByLabelText(/Reference/i), 'DUP-1');
    await user.click(within(dialog).getByRole('button', { name: 'Record payment' }));

    expect(await within(dialog).findByText('A payment with this reference has already been recorded')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Record payment' })).not.toBeDisabled();
  });
});

describe('View history dialog', () => {
  async function openHistory(user) {
    return openAction(user, /View history/i);
  }

  it('renders the Payments rows', async () => {
    const user = userEvent.setup();
    renderPage();
    const dialog = await openHistory(user);

    expect(await within(dialog).findByText('MM-REF-77')).toBeInTheDocument();
    expect(within(dialog).getByText('K1,500.00')).toBeInTheDocument();
    expect(within(dialog).getByText('Mobile money')).toBeInTheDocument();
    expect(within(dialog).getByText('Nexus Admin')).toBeInTheDocument();
    expect(getMock).not.toHaveBeenCalledWith('/subscriptions/lender-1/audit');
  });

  it('labels a lipila payment as Online', async () => {
    mockGets({ payments: [{ ...paymentsFixture[0], _id: 'pay-2', reference: 'ONL-1', source: 'lipila' }] });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openHistory(user);
    expect(await within(dialog).findByText('ONL-1')).toBeInTheDocument();
    expect(within(dialog).getByText('Online')).toBeInTheDocument();
  });

  it('shows an empty state when there are no payments', async () => {
    mockGets({ payments: [] });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openHistory(user);
    expect(await within(dialog).findByText('No payments recorded yet.')).toBeInTheDocument();
  });

  it('renders System and a status change line in the Changes view', async () => {
    const user = userEvent.setup();
    renderPage();
    const dialog = await openHistory(user);

    await user.click(within(dialog).getByRole('button', { name: 'Changes' }));

    expect(await within(dialog).findByText('System')).toBeInTheDocument();
    expect(within(dialog).getByText('Automatic status change')).toBeInTheDocument();
    const line = within(dialog).getByText('status:').parentElement;
    expect(line).toHaveTextContent('status: active → past due');
  });
});
