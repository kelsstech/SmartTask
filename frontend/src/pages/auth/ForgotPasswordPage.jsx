import { Link } from 'react-router';
import AuthAlert from '../../components/auth/AuthAlert.jsx';
import './AuthPages.css';

function ForgotPasswordPage() {
  return (
    <div className="st-auth-page">
      <div className="st-auth-page__header">
        <h1 className="st-auth-page__title">Password reset unavailable</h1>
        <p className="st-auth-page__subtitle">
          Self-service password reset is not yet supported in this MVP release.
        </p>
      </div>

      <AuthAlert variant="blue" title="Password Reset Not Yet Available">
        Automated password recovery emails and reset endpoints are not enabled
        for the current SmartTask deployment. Return to Sign In to access your
        account.
      </AuthAlert>

      <div className="st-auth-page__actions">
        <Link to="/login" className="st-auth-page__action-link">
          Back to Sign In
        </Link>
      </div>
    </div>
  );
}

export default ForgotPasswordPage;
