import { Link } from 'react-router';
import AuthAlert from '../../components/auth/AuthAlert.jsx';
import './AuthPages.css';

function OnboardingPage() {
  return (
    <div className="st-auth-page">
      <div className="st-auth-page__header">
        <h1 className="st-auth-page__title">Solo Workspace Ready</h1>
        <p className="st-auth-page__subtitle">
          Additional profile onboarding is not required in this MVP release.
        </p>
      </div>

      <AuthAlert variant="blue" title="Automatic Solo Workspace Provisioning">
        Every email-verified SmartTask account receives its private Solo
        Workspace automatically upon verification. You can proceed directly to
        My Tasks.
      </AuthAlert>

      <div className="st-auth-page__actions">
        <Link to="/tasks" className="st-auth-page__action-link">
          Go to Solo Workspace
        </Link>
        <Link to="/login">Return to Sign In</Link>
      </div>
    </div>
  );
}

export default OnboardingPage;
