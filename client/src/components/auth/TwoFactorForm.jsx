import React, { useEffect, useRef, useState } from 'react';
import { authService } from '../../services/authService';
import { authInputClass, authButtonClass } from './LoginForm';

const METHOD_LABEL = { app: 'Authenticator app', email: 'Email code' };

const linkButtonClass =
    'text-sm text-muted-foreground hover:text-primary focus:outline-none focus:ring-2 ' +
    'focus:ring-ring rounded transition-colors disabled:opacity-50 disabled:hover:text-muted-foreground';

// Second step of sign-in. The password was already accepted; the server holds a
// short-lived pending entry and nothing here is stored beyond this screen's state.
//
// challenge: { methods, preferredMethod, emailHint }
// onSuccess(user)   the session is open
// onExpired(message) the pending step is gone; the caller returns to the password
export function TwoFactorForm({ challenge, onSuccess, onExpired, onBack }) {
    const methods = challenge.methods || [];
    const startMode = methods.includes(challenge.preferredMethod)
        ? challenge.preferredMethod
        : methods[0] || 'recovery';

    const [mode, setMode] = useState(startMode); // 'app' | 'email' | 'recovery'
    const [code, setCode] = useState('');
    const [error, setError] = useState(null);
    const [loading, setLoading] = useState(false);
    const [locked, setLocked] = useState(false);
    const [emailSent, setEmailSent] = useState(false);
    const [emailBroken, setEmailBroken] = useState(false);
    const [emailHint, setEmailHint] = useState(challenge.emailHint || null);
    const [secondsLeft, setSecondsLeft] = useState(0);
    const [sending, setSending] = useState(false);
    const inputRef = useRef(null);

    const showField = mode === 'app' || mode === 'recovery' || (mode === 'email' && emailSent);

    // Focus the field whenever it appears or the method changes.
    useEffect(() => {
        if (showField && inputRef.current) inputRef.current.focus();
    }, [showField, mode]);

    // Resend countdown
    useEffect(() => {
        if (secondsLeft <= 0) return undefined;
        const timer = setTimeout(() => setSecondsLeft((s) => s - 1), 1000);
        return () => clearTimeout(timer);
    }, [secondsLeft]);

    const availableMethods = methods.filter((m) => !(m === 'email' && emailBroken));

    const switchMode = (next) => {
        setMode(next);
        setCode('');
        setError(null);
    };

    const sendEmailCode = async () => {
        setSending(true);
        setError(null);
        try {
            const result = await authService.sendSignInEmailCode();
            setEmailSent(true);
            if (result.emailHint) setEmailHint(result.emailHint);
            setSecondsLeft(Number(result.resendAfter) || 60);
            setCode('');
        } catch (err) {
            if (err.code === 'TWO_FACTOR_EXPIRED') {
                onExpired(err.message);
                return;
            }
            if (err.status === 503) {
                // Email can't be used right now; steer to the other ways in.
                setEmailBroken(true);
                const other = methods.find((m) => m !== 'email');
                setMode(other || 'recovery');
                setCode('');
                setError(
                    'We could not send an email code right now. Use your authenticator app or a recovery code instead.'
                );
            } else {
                if (err.status === 429 && err.resendAfter) setSecondsLeft(err.resendAfter);
                setError(err.message);
            }
        } finally {
            setSending(false);
        }
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        const trimmed = code.trim();
        if (!trimmed || loading || locked) return;
        setLoading(true);
        setError(null);
        try {
            const input =
                mode === 'recovery' ? { recoveryCode: trimmed } : { method: mode, code: trimmed };
            const user = await authService.completeSecondStep(input);
            setCode('');
            onSuccess(user);
        } catch (err) {
            setCode('');
            if (err.code === 'TWO_FACTOR_EXPIRED') {
                onExpired(err.message || 'Your sign-in expired. Enter your password again.');
                return;
            }
            if (err.code === 'TWO_FACTOR_LOCKED' || err.status === 429) {
                setLocked(true);
                setError('Too many wrong codes. Wait a few minutes, or ask your administrator for help.');
            } else if (err.code === 'TWO_FACTOR_INVALID') {
                setError(
                    mode === 'recovery'
                        ? 'That recovery code is not correct, or it has already been used.'
                        : 'That code is not correct. Check it and try again.'
                );
            } else if (err.status === 503) {
                setError(
                    'Two-step sign-in is not available right now. Try a recovery code, or contact support.'
                );
            } else {
                setError(err.message);
            }
            if (inputRef.current) inputRef.current.focus();
        } finally {
            setLoading(false);
        }
    };

    const otherChoices = [
        ...availableMethods.filter((m) => m !== mode).map((m) => ({ key: m, label: `Use ${METHOD_LABEL[m].toLowerCase()}` })),
        ...(mode !== 'recovery' ? [{ key: 'recovery', label: 'Use a recovery code' }] : [])
    ];

    const heading =
        mode === 'recovery'
            ? 'Enter a recovery code'
            : mode === 'email'
              ? 'Enter your email code'
              : 'Enter your authenticator code';

    return (
        <form onSubmit={handleSubmit} aria-label="Two-step sign-in">
            <h2 className="text-base font-medium mb-1">{heading}</h2>
            <p className="text-sm text-muted-foreground mb-5">
                {mode === 'recovery' &&
                    'Recovery codes look like XXXX-XXXX-XXXX-XXXX. Each one works once.'}
                {mode === 'app' && 'Open your authenticator app and enter the 6-digit code for NdalamaHub.'}
                {mode === 'email' &&
                    (emailSent
                        ? `We sent a 6-digit code to ${emailHint || 'your email address'}. It lasts 10 minutes.`
                        : 'We will email a 6-digit code to the address on your account.')}
            </p>

            {mode === 'email' && !emailSent && (
                <button
                    type="button"
                    onClick={sendEmailCode}
                    disabled={sending || secondsLeft > 0}
                    className={`${authButtonClass} mb-4`}
                >
                    {sending
                        ? 'Sending...'
                        : secondsLeft > 0
                          ? `Send again in ${secondsLeft}s`
                          : `Send code to ${emailHint || 'my email'}`}
                </button>
            )}

            {showField && (
                <div className="mb-4">
                    <label htmlFor="twoFactorCode" className="block text-sm font-medium mb-1.5">
                        {mode === 'recovery' ? 'Recovery code' : 'Code'}
                    </label>
                    <input
                        id="twoFactorCode"
                        ref={inputRef}
                        type="text"
                        value={code}
                        onChange={(e) => setCode(e.target.value)}
                        className={authInputClass}
                        inputMode={mode === 'recovery' ? 'text' : 'numeric'}
                        autoComplete={mode === 'recovery' ? 'off' : 'one-time-code'}
                        placeholder={mode === 'recovery' ? 'XXXX-XXXX-XXXX-XXXX' : '123456'}
                        maxLength={mode === 'recovery' ? 32 : 8}
                        disabled={locked}
                        required
                    />
                </div>
            )}

            {error && (
                <div
                    role="alert"
                    className="mb-4 bg-status-danger-bg border border-status-danger-fg/20 text-status-danger-fg px-4 py-3 rounded-lg text-sm"
                >
                    <p>{error}</p>
                </div>
            )}

            {showField && (
                <button
                    type="submit"
                    disabled={loading || locked || !code.trim()}
                    className={authButtonClass}
                >
                    {loading ? 'Checking...' : 'Verify and sign in'}
                </button>
            )}

            {mode === 'email' && emailSent && (
                <div className="mt-3 text-center">
                    <button
                        type="button"
                        onClick={sendEmailCode}
                        disabled={sending || secondsLeft > 0}
                        className={linkButtonClass}
                    >
                        {secondsLeft > 0 ? `Resend code in ${secondsLeft}s` : 'Resend code'}
                    </button>
                </div>
            )}

            <div className="mt-6 pt-4 border-t border-border space-y-2 text-center">
                {otherChoices.map((choice) => (
                    <div key={choice.key}>
                        <button
                            type="button"
                            onClick={() => switchMode(choice.key)}
                            className={linkButtonClass}
                        >
                            {choice.label}
                        </button>
                    </div>
                ))}
                <div>
                    <button type="button" onClick={onBack} className={linkButtonClass}>
                        Back to password
                    </button>
                </div>
            </div>
        </form>
    );
}
