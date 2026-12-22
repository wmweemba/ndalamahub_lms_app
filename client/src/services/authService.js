import api from '@/utils/api';
import { setCurrentUser, clearCurrentUser } from '../utils/roleUtils';

// Keeps the server's error code, status and resendAfter on the thrown Error so the
// two-step screens can react to them. Never copies request data.
const toError = (error, fallback) => {
    const data = error.response?.data;
    const err = new Error(data?.message || fallback);
    err.code = data?.code;
    err.status = error.response?.status;
    if (typeof data?.resendAfter === 'number') err.resendAfter = data.resendAfter;
    return err;
};

// The two-step endpoints answer 401s with TWO_FACTOR_* codes that must not be
// treated as a lost session; skipAuthRedirect keeps the global handler out of it.
const NO_REDIRECT = { skipAuthRedirect: true };

export const authService = {
    // Resolves to the user, or, when the account has two-step sign-in on, to
    // { twoFactorRequired: true, methods, preferredMethod, emailHint } and no session yet.
    login: async (username, password) => {
        try {
            const response = await api.post('/auth/login', { username, password });
            if (response.data?.twoFactorRequired) return response.data;
            const { user } = response.data;
            setCurrentUser(user);
            return user;
        } catch (error) {
            throw toError(error, 'Login failed');
        }
    },

    // Second sign-in step: { method: 'app' | 'email', code } or { recoveryCode }
    completeSecondStep: async (input) => {
        try {
            const response = await api.post('/auth/login/two-factor', input, NO_REDIRECT);
            const { user } = response.data;
            setCurrentUser(user);
            return user;
        } catch (error) {
            throw toError(error, 'Could not check that code');
        }
    },

    // Sends a sign-in code to the account's address. Resolves { sent, emailHint, resendAfter }.
    sendSignInEmailCode: async () => {
        try {
            const response = await api.post('/auth/login/two-factor/email', {}, NO_REDIRECT);
            return response.data;
        } catch (error) {
            throw toError(error, 'Could not send the code');
        }
    },

    // Signed-in two-step management (account screen and forced setup). Secrets and
    // codes pass straight through to the calling screen; nothing is cached here.
    twoFactor: {
        status: () => api.get('/auth/two-factor/status').then((r) => r.data),
        appSetup: (password) =>
            api.post('/auth/two-factor/app/setup', { password }).then((r) => r.data),
        appEnable: (code) => api.post('/auth/two-factor/app/enable', { code }).then((r) => r.data),
        emailSetup: (password) =>
            api.post('/auth/two-factor/email/setup', { password }).then((r) => r.data),
        emailEnable: (code) =>
            api.post('/auth/two-factor/email/enable', { code }).then((r) => r.data),
        emailSend: () => api.post('/auth/two-factor/email/send').then((r) => r.data),
        disable: (method, password, code) =>
            api.post('/auth/two-factor/disable', { method, password, code }).then((r) => r.data),
        setPreferred: (method) =>
            api.put('/auth/two-factor/preferred', { method }).then((r) => r.data),
        newRecoveryCodes: (password, code) =>
            api.post('/auth/two-factor/recovery-codes', { password, code }).then((r) => r.data)
    },

    logout: async () => {
        try {
            await api.post('/auth/logout');
        } catch {
            // best-effort — the session is treated as gone client-side either way
        } finally {
            clearCurrentUser();
        }
    },

    // The server deliberately answers the same way whether or not the address is on
    // file, so nothing here may branch on the response — see ForgotPasswordPage.
    requestPasswordReset: async (email) => {
        try {
            await api.post('/auth/forgot-password', { email });
        } catch (error) {
            throw new Error(
                error.response?.data?.message || 'Could not send the reset link. Please try again.'
            );
        }
    },

    // Serves three server flows, all of which mail a /reset-password?token= link:
    // forgot-password (10-minute token), staff account invite and customer account
    // invite (7-day tokens). The client cannot tell them apart, and does not need to.
    resetPassword: async (token, newPassword) => {
        try {
            await api.post('/auth/reset-password', { token, newPassword });
        } catch (error) {
            const data = error.response?.data;
            // The server returns a `errors` array for password-policy failures.
            if (Array.isArray(data?.errors) && data.errors.length > 0) {
                const err = new Error(data.message || 'Password does not meet requirements');
                err.details = data.errors;
                throw err;
            }
            throw new Error(data?.message || 'Could not reset the password. Please try again.');
        }
    }
};

export { toError as twoFactorError };
