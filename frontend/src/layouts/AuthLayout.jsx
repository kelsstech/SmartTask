import { Suspense, useEffect } from 'react';
import { Link, Outlet, useLocation } from 'react-router';
import Icon from '../components/Icon.jsx';
import RouteLoadingFallback from '../components/RouteLoadingFallback.jsx';
import { useAuth } from '../hooks/useAuth.js';
import './AuthLayout.css';

const AUTH_ROUTE_TITLES = {
  '/login': 'Sign In',
  '/register': 'Create Account',
  '/verify-email': 'Verify Email',
  '/forgot-password': 'Forgot Password',
  '/reset-password': 'Reset Password',
  '/onboarding': 'Account Onboarding',
  '/google-pending-signup': 'Complete Google Sign-Up',
};

function AuthLayout() {
  const location = useLocation();
  const { authStatus } = useAuth();
  const isLoginDarkMode = location.pathname === '/login';
  const isOnboarding = location.pathname === '/onboarding';
  const pageTitle = AUTH_ROUTE_TITLES[location.pathname] || 'Authentication';

  useEffect(() => {
    document.title = `${pageTitle} — SmartTask`;
  }, [pageTitle]);

  if (isLoginDarkMode) {
    return (
      <div className="st-auth-layout st-auth-layout--dark-pro">
        <Suspense fallback={<RouteLoadingFallback message="Loading page..." />}>
          <Outlet />
        </Suspense>
      </div>
    );
  }

  return (
    <div className="st-auth-layout">
      <div
        className={`st-auth-layout__top-bar ${
          isOnboarding ? 'st-auth-layout__top-bar--wide' : ''
        }`}
      >
        <Link to="/login" className="st-auth-layout__brand">
          <span className="st-auth-layout__logo" aria-hidden="true">
            ST
          </span>
          <span className="st-auth-layout__brand-name">SmartTask</span>
        </Link>

        {authStatus === 'authenticated' ? (
          <Link to="/tasks" className="st-auth-layout__preview-link">
            <Icon name="arrowLeft" size={14} />
            <span>Back to Solo Workspace</span>
          </Link>
        ) : location.pathname !== '/login' ? (
          <Link to="/login" className="st-auth-layout__preview-link">
            <Icon name="arrowLeft" size={14} />
            <span>Back to Sign In</span>
          </Link>
        ) : null}
      </div>

      <main
        className={`st-auth-layout__card ${
          isOnboarding ? 'st-auth-layout__card--wide' : ''
        }`}
      >
        <Suspense fallback={<RouteLoadingFallback message="Loading page..." />}>
          <Outlet />
        </Suspense>
      </main>

      <footer
        className={`st-auth-layout__footer ${
          isOnboarding ? 'st-auth-layout__footer--wide' : ''
        }`}
      >
        SmartTask uses backend-enforced session authentication and email
        verification before activating your private Solo Workspace.
      </footer>
    </div>
  );
}

export default AuthLayout;
