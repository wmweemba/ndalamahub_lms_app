import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { QRCodeSVG } from 'qrcode.react';
import { ShieldCheck } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { authService, twoFactorError } from '@/services/authService';
import { getCurrentUser } from '@/utils/roleUtils';

const METHOD_LABEL = { app: 'Authenticator app', email: 'Email code' };

const ERROR_BOX = 'bg-status-danger-bg text-status-danger-fg rounded-2xl p-3 text-sm';

// Turns a failed call into a message. Codes and secrets are never part of it.
function messageFor(err, fallback) {
  const e = twoFactorError(err, fallback);
  if (e.code === 'PASSWORD_INCORRECT') return 'Your password is not correct.';
  if (e.code === 'TWO_FACTOR_INVALID') return 'That code is not correct. Check it and try again.';
  if (e.code === 'TWO_FACTOR_LOCKED') return 'Too many wrong attempts. Wait 15 minutes and try again.';
  if (e.code === 'TWO_FACTOR_SETUP_EXPIRED') return 'The setup timed out. Start again.';
  if (e.code === 'TWO_FACTOR_EMAIL_UNAVAILABLE') return 'Email codes are not available right now.';
  if (e.code === 'TWO_FACTOR_UNAVAILABLE' || e.status === 503) {
    return 'Two-step sign-in is not available right now. Contact support.';
  }
  return e.message;
}

function useCountdown() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (seconds <= 0) return undefined;
    const timer = setTimeout(() => setSeconds((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [seconds]);
  return [seconds, setSeconds];
}

// Shown once, right after a method is turned on or new codes are made. The codes live
// only in this component's state, are never written to storage, and are dropped on Done.
function RecoveryCodesPanel({ codes, onDone }) {
  const [saved, setSaved] = useState(false);
  const text = codes.join('\n');

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Copied');
    } catch {
      toast.error('Could not copy. Select the codes and copy them by hand.');
    }
  };

  const download = () => {
    const blob = new Blob([`NdalamaHub recovery codes\nEach code works once.\n\n${text}\n`], {
      type: 'text/plain'
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'ndalamahub-recovery-codes.txt';
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4" data-testid="recovery-codes">
      <div>
        <h3 className="text-sm font-medium text-foreground">Your recovery codes</h3>
        <p className="text-sm text-muted-foreground mt-1">
          If you lose your phone or cannot get an email code, a recovery code lets you sign in.
          Each one works once. Store them somewhere safe, such as a password manager. We cannot
          show them again.
        </p>
      </div>
      <ul className="grid grid-cols-2 gap-2 bg-muted rounded-2xl p-4 font-mono text-sm">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Button type="button" variant="outline" size="sm" onClick={copy}>
          Copy
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={download}>
          Download
        </Button>
      </div>
      <label className="flex items-center text-sm">
        <input
          type="checkbox"
          checked={saved}
          onChange={(e) => setSaved(e.target.checked)}
          className="h-4 w-4 rounded border-input"
        />
        <span className="ml-2">I&apos;ve saved these codes</span>
      </label>
      <Button type="button" disabled={!saved} onClick={onDone}>
        Done
      </Button>
    </div>
  );
}

// Authenticator app: password, then the key (and a QR when one is available), then a code.
function SetupApp({ onCancel, onEnabled }) {
  const [step, setStep] = useState('password');
  const [password, setPassword] = useState('');
  const [secret, setSecret] = useState(null);
  const [otpauthUrl, setOtpauthUrl] = useState(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  const start = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const result = await authService.twoFactor.appSetup(password);
      setSecret(result.secret);
      setOtpauthUrl(result.otpauthUrl || null);
      setPassword('');
      setStep('code');
    } catch (err) {
      setError(messageFor(err, 'Could not start the setup'));
    } finally {
      setLoading(false);
    }
  };

  const finish = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const result = await authService.twoFactor.appEnable(code.trim());
      setSecret(null);
      setOtpauthUrl(null);
      setCode('');
      onEnabled(result.recoveryCodes || null);
    } catch (err) {
      setCode('');
      setError(messageFor(err, 'Could not turn on the authenticator app'));
    } finally {
      setLoading(false);
    }
  };

  const copyKey = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      toast.success('Key copied');
    } catch {
      toast.error('Could not copy. Select the key and copy it by hand.');
    }
  };

  return (
    <form onSubmit={step === 'password' ? start : finish} className="space-y-4">
      <h3 className="text-sm font-medium text-foreground">Set up an authenticator app</h3>
      {error && <div role="alert" className={ERROR_BOX}>{error}</div>}

      {step === 'password' && (
        <div>
          <Label htmlFor="tf-app-password">Your password</Label>
          <Input
            id="tf-app-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            className="mt-1"
          />
          <p className="text-xs text-muted-foreground mt-1">We ask for it to confirm it is you.</p>
        </div>
      )}

      {step === 'code' && (
        <>
          <p className="text-sm text-muted-foreground">
            In your authenticator app (Google Authenticator, Microsoft Authenticator, Authy or
            similar), add an account and scan this code. If you can&apos;t scan it, choose
            &quot;Enter a setup key&quot; and use the key below. Then type the 6-digit code the app shows.
          </p>
          {otpauthUrl && (
            <div className="flex justify-center">
              <div className="bg-white p-3 rounded-md border border-border" data-testid="setup-qr">
                <QRCodeSVG value={otpauthUrl} size={176} level="M" title="Authenticator setup code" />
              </div>
            </div>
          )}
          <div className="flex items-center gap-2">
            <code
              data-testid="setup-key"
              className="flex-1 bg-muted rounded-md px-3 py-2 font-mono text-sm break-all"
            >
              {secret}
            </code>
            <Button type="button" variant="outline" size="sm" onClick={copyKey}>
              Copy key
            </Button>
          </div>
          <div>
            <Label htmlFor="tf-app-code">6-digit code</Label>
            <Input
              id="tf-app-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              maxLength={8}
              required
              className="mt-1"
              autoFocus
            />
          </div>
        </>
      )}

      <div className="flex gap-2">
        <Button type="submit" disabled={loading || (step === 'code' && !code.trim())}>
          {step === 'password' ? 'Continue' : 'Turn on'}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel} disabled={loading}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// Email code: password, then a code sent to the account address.
function SetupEmail({ onCancel, onEnabled }) {
  const [step, setStep] = useState('password');
  const [password, setPassword] = useState('');
  const [hint, setHint] = useState(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [seconds, setSeconds] = useCountdown();

  const send = async (e) => {
    if (e) e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const result = await authService.twoFactor.emailSetup(password);
      setHint(result.emailHint);
      setSeconds(Number(result.resendAfter) || 60);
      setStep('code');
    } catch (err) {
      const e2 = twoFactorError(err, '');
      if (e2.status === 429 && e2.resendAfter) setSeconds(e2.resendAfter);
      setError(messageFor(err, 'Could not send the code'));
    } finally {
      setLoading(false);
    }
  };

  const finish = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const result = await authService.twoFactor.emailEnable(code.trim());
      setPassword('');
      setCode('');
      onEnabled(result.recoveryCodes || null);
    } catch (err) {
      setCode('');
      setError(messageFor(err, 'Could not turn on email codes'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <form onSubmit={step === 'password' ? send : finish} className="space-y-4">
      <h3 className="text-sm font-medium text-foreground">Set up email codes</h3>
      {error && <div role="alert" className={ERROR_BOX}>{error}</div>}

      {step === 'password' && (
        <div>
          <Label htmlFor="tf-email-password">Your password</Label>
          <Input
            id="tf-email-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            className="mt-1"
          />
        </div>
      )}

      {step === 'code' && (
        <>
          <p className="text-sm text-muted-foreground">We sent a code to {hint}.</p>
          <div>
            <Label htmlFor="tf-email-code">6-digit code</Label>
            <Input
              id="tf-email-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              maxLength={8}
              required
              className="mt-1"
              autoFocus
            />
          </div>
          <button
            type="button"
            onClick={() => send()}
            disabled={loading || seconds > 0}
            className="text-sm text-muted-foreground hover:text-primary disabled:opacity-50"
          >
            {seconds > 0 ? `Resend code in ${seconds}s` : 'Resend code'}
          </button>
        </>
      )}

      <div className="flex gap-2">
        <Button type="submit" disabled={loading || (step === 'code' && !code.trim())}>
          {step === 'password' ? 'Send code' : 'Turn on'}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel} disabled={loading}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// Password plus a code, for turning a method off or making new recovery codes.
function ConfirmWithCode({ title, submitLabel, emailOn, onSubmit, onCancel }) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [seconds, setSeconds] = useCountdown();

  const sendCode = async () => {
    setSending(true);
    setError(null);
    try {
      const result = await authService.twoFactor.emailSend();
      setSeconds(Number(result.resendAfter) || 60);
      setNotice(`We sent a code to ${result.emailHint}.`);
    } catch (err) {
      const e = twoFactorError(err, '');
      if (e.status === 429 && e.resendAfter) setSeconds(e.resendAfter);
      setError(messageFor(err, 'Could not send the code'));
    } finally {
      setSending(false);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      await onSubmit(password, code.trim());
    } catch (err) {
      setCode('');
      setError(messageFor(err, 'That did not work'));
      setLoading(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <h3 className="text-sm font-medium text-foreground">{title}</h3>
      {error && <div role="alert" className={ERROR_BOX}>{error}</div>}
      {notice && <p className="text-sm text-muted-foreground">{notice}</p>}
      <div>
        <Label htmlFor="tf-confirm-password">Your password</Label>
        <Input
          id="tf-confirm-password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          className="mt-1"
        />
      </div>
      <div>
        <Label htmlFor="tf-confirm-code">Code</Label>
        <Input
          id="tf-confirm-code"
          autoComplete="one-time-code"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          required
          className="mt-1"
        />
        <p className="text-xs text-muted-foreground mt-1">
          From your authenticator app{emailOn ? ', an email code' : ''}, or a recovery code.
        </p>
      </div>
      {emailOn && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={sendCode}
          disabled={sending || seconds > 0}
        >
          {seconds > 0 ? `Send again in ${seconds}s` : 'Send me a code'}
        </Button>
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={loading || !code.trim() || !password}>
          {loading ? 'Working...' : submitLabel}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel} disabled={loading}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// The whole two-step management surface. Used in the account card and, with `forced`,
// on the full-page setup screen. `onComplete(status)` fires once a method has been turned
// on and any recovery codes have been saved and dismissed.
export function TwoFactorManager({ forced = false, onComplete }) {
  const role = getCurrentUser()?.role;
  const [status, setStatus] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [view, setView] = useState('overview'); // overview | setup-app | setup-email | disable-app | disable-email | new-codes
  const [codes, setCodes] = useState(null);

  const refresh = useCallback(async () => {
    try {
      const next = await authService.twoFactor.status();
      setStatus(next);
      setLoadError(null);
      return next;
    } catch (err) {
      setLoadError(messageFor(err, 'Could not load your two-step sign-in settings'));
      return null;
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const backToOverview = async () => {
    setView('overview');
    await refresh();
  };

  const onEnabled = async (recoveryCodes) => {
    const hasCodes = recoveryCodes && recoveryCodes.length;
    if (hasCodes) {
      setCodes(recoveryCodes);
    } else {
      toast.success('Two-step sign-in updated');
    }
    setView('overview');
    const next = await refresh();
    if (!hasCodes && next && onComplete) onComplete(next);
  };

  const onCodesDone = async () => {
    setCodes(null);
    const next = await refresh();
    if (next && onComplete) onComplete(next);
  };

  if (loadError) return <div role="alert" className={ERROR_BOX}>{loadError}</div>;
  if (!status) return <p className="text-sm text-muted-foreground">Loading...</p>;

  if (codes) {
    return <RecoveryCodesPanel codes={codes} onDone={onCodesDone} />;
  }

  if (view === 'setup-app') return <SetupApp onCancel={backToOverview} onEnabled={onEnabled} />;
  if (view === 'setup-email') return <SetupEmail onCancel={backToOverview} onEnabled={onEnabled} />;

  if (view === 'disable-app' || view === 'disable-email') {
    const method = view === 'disable-app' ? 'app' : 'email';
    return (
      <ConfirmWithCode
        title={`Turn off ${METHOD_LABEL[method].toLowerCase()}`}
        submitLabel="Turn off"
        emailOn={status.email.enabled}
        onCancel={backToOverview}
        onSubmit={async (password, code) => {
          await authService.twoFactor.disable(method, password, code);
          toast.success('Turned off');
          await backToOverview();
        }}
      />
    );
  }

  if (view === 'new-codes') {
    return (
      <ConfirmWithCode
        title="Make new recovery codes"
        submitLabel="Make new codes"
        emailOn={status.email.enabled}
        onCancel={backToOverview}
        onSubmit={async (password, code) => {
          const result = await authService.twoFactor.newRecoveryCodes(password, code);
          setCodes(result.recoveryCodes);
          await backToOverview();
        }}
      />
    );
  }

  // A required user may not turn off the last method that counts for them
  // (platform admins: the app only). The server enforces this too.
  const counting = [
    status.app.enabled ? 'app' : null,
    status.email.enabled && role !== 'platform_admin' ? 'email' : null
  ].filter(Boolean);
  const canTurnOff = (method) =>
    !status.required || counting.filter((m) => m !== method).length > 0;

  const emailReason = (() => {
    if (status.email.available) return null;
    if (role === 'platform_admin') return 'Not available for platform admins. Use the authenticator app.';
    if (!status.email.emailHint) return 'Add an email address to your account first.';
    return 'Email codes are not set up on this server.';
  })();

  const makeDefault = async (method) => {
    try {
      await authService.twoFactor.setPreferred(method);
      toast.success('Default method changed');
      await refresh();
    } catch (err) {
      toast.error(messageFor(err, 'Could not change the default'));
    }
  };

  const bothOn = status.app.enabled && status.email.enabled;

  const row = (method, info, setupView, offView, extraNote) => (
    <li className="flex items-center justify-between gap-3 py-3" key={method}>
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground">
          {METHOD_LABEL[method]}
          {info.enabled && (
            <span className="ml-2 text-xs font-normal text-status-success-fg">On</span>
          )}
          {info.enabled && bothOn && status.preferredMethod === method && (
            <span className="ml-2 text-xs font-normal text-muted-foreground">Default</span>
          )}
        </p>
        {extraNote && <p className="text-xs text-muted-foreground mt-0.5">{extraNote}</p>}
      </div>
      <div className="flex gap-2 shrink-0">
        {info.enabled && bothOn && status.preferredMethod !== method && (
          <Button type="button" variant="outline" size="sm" onClick={() => makeDefault(method)}>
            Make default
          </Button>
        )}
        {info.enabled && canTurnOff(method) && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setView(offView)}
            aria-label={`Turn off ${METHOD_LABEL[method].toLowerCase()}`}
          >
            Turn off
          </Button>
        )}
        {!info.enabled && info.available && (
          <Button
            type="button"
            size="sm"
            onClick={() => setView(setupView)}
            aria-label={`Set up ${METHOD_LABEL[method].toLowerCase()}`}
          >
            Set up
          </Button>
        )}
      </div>
    </li>
  );

  return (
    <div className="space-y-4">
      {forced && (
        <p className="text-sm text-muted-foreground">
          Your account needs two-step sign-in before you can continue.
          {role === 'platform_admin' && ' Platform admins use the authenticator app.'}
        </p>
      )}
      {!forced && (
        <p className="text-sm text-muted-foreground">
          {status.enabled
            ? 'After your password, you will be asked for a code.'
            : 'Add a second step so a stolen password is not enough to sign in.'}
          {status.required && ' It is required for your account.'}
        </p>
      )}
      <ul className="divide-y divide-border">
        {row('app', status.app, 'setup-app', 'disable-app', !status.app.available ? 'Not available on this server.' : null)}
        {row('email', status.email, 'setup-email', 'disable-email', emailReason || (status.email.enabled ? status.email.emailHint : null))}
      </ul>
      {status.enabled && (
        <div className="pt-2 border-t border-border">
          <p className="text-xs text-muted-foreground mb-2">
            Recovery codes left: {status.recoveryCodesLeft}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => setView('new-codes')}>
            New recovery codes
          </Button>
        </div>
      )}
    </div>
  );
}

// Account page card. Staff only: borrowers never see it.
export function TwoFactorCard() {
  const role = getCurrentUser()?.role;
  if (!role || role === 'borrower') return null;
  return (
    <Card className="rounded-2xl">
      <CardHeader>
        <CardTitle className="flex items-center text-base font-medium">
          <ShieldCheck className="w-4 h-4 mr-2 text-muted-foreground" />
          Two-step sign-in
        </CardTitle>
      </CardHeader>
      <CardContent>
        <TwoFactorManager />
      </CardContent>
    </Card>
  );
}
