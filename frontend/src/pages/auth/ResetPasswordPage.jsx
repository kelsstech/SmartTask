import { useEffect } from 'react';
import { Link, useSearchParams } from 'react-router';
import AuthAlert from '../../components/auth/AuthAlert.jsx';
import './AuthPages.css';

function ResetPasswordPage() {
  const [searchParams] = useSearchParams();

  useEffect(() => {
    if (searchParams.has('token')) {
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, [searchParams]);

  return (
    <div className="st-auth-page">
      <div className="st-auth-page__header">
        <h1 className="st-auth-page__title">Password reset unavailable</h1>
        <p className="st-auth-page__subtitle">
          Self-service password reset is not yet supported in this MVP release.
        </p>
      </div>

      <AuthAlert variant="blue" title="Password Reset Not Yet Available">
        Password reset endpoints are not enabled for the current SmartTask
        deployment. Any token in the URL has been cleared from browser history.
      </AuthAlert>

      <div className="st-auth-page__actions">
        <Link to="/login" className="st-auth-page__action-link">
          Back to Sign In
        </Link>
      </div>
    </div>
  );
}

export default ResetPasswordPage;
