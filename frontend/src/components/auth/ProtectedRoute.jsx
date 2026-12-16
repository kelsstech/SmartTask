import { Link, Navigate, Outlet, useLocation } from 'react-router';
import { useAuth } from '../../hooks/useAuth.js';
import { resolveSafePostAuthPath } from '../../utils/authRedirect.js';
import '../../layouts/AuthLayout.css';
import '../../pages/auth/AuthPages.css';
import Button from '../Button.jsx';
import AuthAlert from './AuthAlert.jsx';

function AuthLoadingGate() {
  return (
    <div className="st-auth-layout">
      <main className="st-auth-layout__card">
        <div className="st-auth-page" role="status" aria-live="polite">
          <div className="st-auth-page__header">
            <h1 className="st-auth-page__title">Checking session</h1>
            <p className="st-auth-page__subtitle">
              Verifying your authentication status with SmartTask...
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}

export function ProtectedRoute() {
  const location = useLocation();
  const { authStatus, authError, refreshSession } = useAuth();

  if (authStatus === 'loading') {
    return <AuthLoadingGate />;
  }

  if (authStatus === 'unauthenticated') {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }

  if (authStatus === 'error') {
    return (
      <div className="st-auth-layout">
        <main className="st-auth-layout__card">
          <div className="st-auth-page">
            <AuthAlert variant="blue" title="Session Verification Unavailable">
              <p>
                {authError ||
                  'Unable to verify your session with the SmartTask server right now.'}
              </p>
            </AuthAlert>
            <div className="st-auth-page__actions">
              <Button variant="primary" size="sm" onClick={refreshSession}>
                Retry Verification
              </Button>
              <Link to="/login" className="st-auth-page__action-link">
                Go to Sign In
              </Link>
            </div>
          </div>
        </main>
      </div>
    );
  }

  return <Outlet />;
}

export function PublicOnlyRoute() {
  const location = useLocation();
  const { authStatus } = useAuth();

  if (authStatus === 'loading') {
    return <AuthLoadingGate />;
  }

  if (authStatus === 'authenticated') {
    return (
      <Navigate
        to={resolveSafePostAuthPath(location.state?.from)}
        replace
      />
    );
  }

  return <Outlet />;
}
