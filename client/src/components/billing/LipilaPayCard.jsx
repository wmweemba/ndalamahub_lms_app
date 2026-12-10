import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import api from '@/utils/api';
import { getCurrentUser } from '@/utils/roleUtils';
import { formatCurrency, formatDate } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

// 3 s chained poll, 150 s overall timeout (mobile money only; card is paused).
export const POLL_INTERVAL_MS = 3000;
export const POLL_TIMEOUT_MS = 150000;

// Display-only hint. The server is the authority on what is valid.
function networkHint(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  const local = digits.startsWith('260') ? digits.slice(3) : digits.replace(/^0/, '');
  const prefix = local.slice(0, 2);
  if (['97', '77', '57'].includes(prefix)) return 'Airtel Money';
  if (['96', '76'].includes(prefix)) return 'MTN MoMo';
  if (['95', '75'].includes(prefix)) return 'Zamtel Kwacha';
  return null;
}

function failureMessage(kind) {
  if (kind === 'pin') return 'The PIN was wrong or the request was declined.';
  if (kind === 'timeout') return 'The request timed out before it was approved.';
  if (kind === 'rate_limited') return 'Too many attempts. Please wait a few minutes.';
  return "That didn't go through. You weren't charged.";
}

function initiateErrorMessage(code) {
  switch (code) {
    case 'INVALID_MSISDN':
      return 'Enter a Zambian mobile number, like 0971234567 or 0571234567';
    case 'TOO_MANY_ATTEMPTS':
      return 'Too many attempts. Please wait a few minutes.';
    case 'SELF_SERVE_DISABLED':
    case 'CONTACT_SUPPORT':
      return "Online payment isn't available for your account. Contact Nexus.";
    case 'ATTEMPT_IN_PROGRESS':
      return 'A payment is already waiting for approval on your phone.';
    case 'UNAVAILABLE':
      return 'Online payment is unavailable right now. Please try again later.';
    default:
      return "That didn't go through. You weren't charged.";
  }
}

// continueTo: optional route shown as a "Continue" link after success (the
// locked page uses it so the lender can get back into the app).
export default function LipilaPayCard({ config, continueTo }) {
  const queryClient = useQueryClient();
  const inputId = useId();
  const [status, setStatus] = useState('idle'); // idle | pending | success | failed | timeout
  const [attemptId, setAttemptId] = useState(null);
  const [maskedMsisdn, setMaskedMsisdn] = useState(null);
  const [failureKind, setFailureKind] = useState(null);
  const [paidUntil, setPaidUntil] = useState(null);
  const [msisdn, setMsisdn] = useState(() => getCurrentUser()?.phone || '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const statusRef = useRef(status);
  statusRef.current = status;

  const amountLabel = formatCurrency(config?.amount);

  // Poll setup and cleanup in one effect keyed on attemptId. Chained setTimeout
  // so a slow response can never overlap the next request; the overall timeout
  // is a separate one-shot timer.
  useEffect(() => {
    if (!attemptId || statusRef.current !== 'pending') return undefined;
    let cancelled = false;
    let pollTimer = null;
    let overallTimer = null;

    const stop = () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
      if (overallTimer) clearTimeout(overallTimer);
    };
    const schedule = () => {
      pollTimer = setTimeout(poll, POLL_INTERVAL_MS);
    };

    async function poll() {
      if (cancelled) return;
      try {
        const res = await api.get(`/billing/lipila/attempts/${attemptId}`);
        if (cancelled) return;
        const data = res.data?.data;
        if (data?.status === 'success') {
          stop();
          setPaidUntil(data.accessUntil || null);
          setStatus('success');
          queryClient.invalidateQueries({ queryKey: ['subscription-status'] });
          queryClient.invalidateQueries({ queryKey: ['lipila-config'] });
          queryClient.invalidateQueries({ queryKey: ['lipila-history'] });
          return;
        }
        if (data?.status === 'failed') {
          stop();
          setFailureKind(data.failureKind || null);
          setStatus('failed');
          return;
        }
        schedule();
      } catch {
        if (!cancelled) schedule();
      }
    }

    overallTimer = setTimeout(() => {
      if (cancelled) return;
      stop();
      setStatus('timeout');
    }, POLL_TIMEOUT_MS);
    schedule();

    return stop;
  }, [attemptId, queryClient]);

  async function handlePay(e) {
    e?.preventDefault();
    if (loading) return;
    setError('');
    setLoading(true);
    try {
      const res = await api.post('/billing/lipila/initiate', { msisdn });
      const data = res.data?.data;
      statusRef.current = 'pending';
      setMaskedMsisdn(data?.maskedMsisdn || null);
      setAttemptId(data?.attemptId || null);
      setStatus('pending');
    } catch (err) {
      const body = err.response?.data;
      if (body?.code === 'COLLECTION_REJECTED') {
        setFailureKind(body.data?.failureKind || null);
        setStatus('failed');
      } else {
        setError(initiateErrorMessage(body?.code));
      }
    } finally {
      setLoading(false);
    }
  }

  function reset() {
    statusRef.current = 'idle';
    setAttemptId(null);
    setFailureKind(null);
    setError('');
    setStatus('idle');
  }

  if (status === 'pending') {
    return (
      <div className="rounded-2xl border border-border bg-card p-5 space-y-2" aria-live="polite">
        <p className="text-sm font-medium text-foreground">Waiting for approval</p>
        <p className="text-sm text-muted-foreground">
          Approve the PIN prompt on your phone{maskedMsisdn ? ` (${maskedMsisdn})` : ''} to pay {amountLabel}.
          This can take up to a couple of minutes.
        </p>
      </div>
    );
  }

  if (status === 'success') {
    return (
      <div className="rounded-2xl bg-status-success-bg text-status-success-fg p-5 space-y-1" role="status">
        <p className="text-sm font-medium">Payment received</p>
        <p className="text-sm">
          {paidUntil ? `Your access now runs until ${formatDate(paidUntil)}.` : 'Your subscription has been extended.'}
        </p>
        {continueTo && (
          <Link to={continueTo} className="inline-block pt-1 text-sm font-medium underline">
            Continue to NdalamaHub
          </Link>
        )}
      </div>
    );
  }

  if (status === 'failed' || status === 'timeout') {
    return (
      <div className="rounded-2xl border border-border bg-card p-5 space-y-3">
        <p className="text-sm font-medium text-foreground">
          {status === 'timeout' ? "We didn't get a confirmation" : 'Payment not completed'}
        </p>
        <p className="text-sm text-muted-foreground">
          {status === 'timeout'
            ? "We haven't heard back yet. If you approved the payment, your access will update shortly. Otherwise try again."
            : failureMessage(failureKind)}
        </p>
        <Button onClick={reset}>Try again</Button>
      </div>
    );
  }

  const hint = networkHint(msisdn);
  return (
    <form onSubmit={handlePay} className="rounded-2xl border border-border bg-card p-5 space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor={inputId}>Mobile money number</Label>
        <Input
          id={inputId}
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          placeholder="0971234567"
          value={msisdn}
          onChange={(e) => setMsisdn(e.target.value)}
        />
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
        {error && (
          <p role="alert" className="text-sm text-status-danger-fg">
            {error}
          </p>
        )}
      </div>
      <Button type="submit" disabled={loading || !msisdn.trim()}>
        {loading ? 'Starting...' : `Pay ${amountLabel}`}
      </Button>
    </form>
  );
}
