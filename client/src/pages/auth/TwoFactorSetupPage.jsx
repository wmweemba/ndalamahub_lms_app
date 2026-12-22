import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { AuthLayout } from '../../components/auth/AuthLayout';
import { TwoFactorManager } from '../../components/account/TwoFactorCard';
import { authService } from '../../services/authService';
import { getCurrentUser } from '../../utils/roleUtils';

// Full-page setup for people whose account must have two-step sign-in before they can
// use anything else (the server answers every other call with TWO_FACTOR_SETUP_REQUIRED).
export function TwoFactorSetupPage() {
  const navigate = useNavigate();

  const onComplete = useCallback(
    (status) => {
      // Platform admins count as set up only with the authenticator app.
      const role = getCurrentUser()?.role;
      const done = role === 'platform_admin' ? status.app.enabled : status.enabled;
      if (done) navigate('/dashboard', { replace: true });
    },
    [navigate]
  );

  const signOut = async () => {
    await authService.logout();
    navigate('/login', { replace: true });
  };

  return (
    <AuthLayout
      title="Set up two-step sign-in"
      subtitle="Choose how you will confirm it is you after your password."
    >
      <TwoFactorManager forced onComplete={onComplete} />
      <p className="mt-7 pt-4 border-t border-border text-sm text-muted-foreground">
        <button
          type="button"
          onClick={signOut}
          className="hover:text-primary focus:outline-none focus:ring-2 focus:ring-ring rounded transition-colors"
        >
          Sign out
        </button>
      </p>
    </AuthLayout>
  );
}
