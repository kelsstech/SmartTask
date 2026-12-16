import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import AuthAlert from '../../components/auth/AuthAlert.jsx';
import Button from '../../components/Button.jsx';
import Icon from '../../components/Icon.jsx';
import { useAuth } from '../../hooks/useAuth.js';
import { getGoogleAuthStartUrl } from '../../services/authService.js';
import { resolveSafePostAuthPath } from '../../utils/authRedirect.js';
import {
  PASSWORD_MAX_LENGTH,
  validateLoginIdentifier,
  validateLoginPassword,
} from '../../utils/authValidation.js';
import './AuthPages.css';
import './LoginPage.css';

const OAUTH_ERROR_FEEDBACK = {
  google_not_configured: {
    variant: 'blue',
    title: 'Google Sign-In Not Configured',
    message:
      'Google OAuth credentials or backend configuration are not connected yet. No Google sign-in or session was created.',
  },
  service_unavailable: {
    variant: 'blue',
    title: 'Authentication Service Unavailable',
    message:
      'Unable to connect to the authentication or Redis service right now. No session was created. Please try again.',
  },
  too_many_oauth_attempts: {
    variant: 'amber',
    title: 'Too Many Active Google Sign-In Windows',
    message:
      'You already have the maximum of 3 active Google sign-in attempts in progress. Finish an open attempt or wait a few minutes.',
  },
  too_many_pending_signups: {
    variant: 'amber',
    title: 'Pending Google Sign-Up Limit Reached',
    message:
      'You already have 3 pending Google sign-ups awaiting username completion. Complete or wait for one to expire before starting another.',
  },
  account_link_required: {
    variant: 'amber',
    title: 'Account Linking Required',
    message:
      'An existing SmartTask account uses this email. SmartTask never merges accounts automatically by email. Sign in with your password first, then link Google explicitly.',
  },
  google_exchange_uncertain: {
    variant: 'amber',
    title: 'Google Verification Interrupted',
    message:
      'Your Google sign-in attempt could not be confirmed due to a network interruption and cannot be retried automatically. Please click Continue with Google to start a new attempt.',
  },
  google_access_denied: {
    variant: 'amber',
    title: 'Google Sign-In Cancelled',
    message: 'Google authorization was cancelled before sign-in completed.',
  },
  already_authenticated: {
    variant: 'amber',
    title: 'Already Signed In',
    message:
      'This browser already has an active session. Continue to your workspace or sign out first before switching accounts.',
  },
};

const FEATURE_HIGHLIGHTS = [
  'Boost productivity',
  'Stay organized',
  'Achieve more',
];

function DarkLoginBackdrop() {
  return (
    <div className="st-login-dark__backdrop" aria-hidden="true">
      <svg
        className="st-login-dark__mountain-svg"
        viewBox="0 0 1440 900"
        preserveAspectRatio="xMidYMax slice"
        fill="none"
      >
        <defs>
          <linearGradient id="stDarkSkyGlow" x1="50%" y1="15%" x2="50%" y2="85%">
            <stop offset="0%" stopColor="#142357" stopOpacity="0" />
            <stop offset="55%" stopColor="#4f4685" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#8b699e" stopOpacity="0.58" />
          </linearGradient>
          <linearGradient id="stBackRidge" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#192452" />
            <stop offset="100%" stopColor="#2b2f63" />
          </linearGradient>
          <linearGradient id="stMainPeakLeft" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#2e3b76" />
            <stop offset="100%" stopColor="#171f47" />
          </linearGradient>
          <linearGradient id="stMainPeakRight" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#7c73a8" />
            <stop offset="100%" stopColor="#2b3369" />
          </linearGradient>
          <linearGradient id="stForegroundRidge" x1="50%" y1="0%" x2="50%" y2="100%">
            <stop offset="0%" stopColor="#10183d" />
            <stop offset="100%" stopColor="#070c22" />
          </linearGradient>
        </defs>
        <rect x="0" y="220" width="1440" height="680" fill="url(#stDarkSkyGlow)" />
        <path
          d="M0 735 L210 665 L405 695 L560 595 L740 650 L980 570 L1210 645 L1440 585 L1440 900 L0 900 Z"
          fill="url(#stBackRidge)"
          opacity="0.72"
        />
        <path
          d="M270 845 L465 715 L635 510 L655 538 L585 720 L485 860 Z"
          fill="url(#stMainPeakLeft)"
        />
        <path
          d="M635 510 L820 710 L1020 845 L485 860 L585 720 L655 538 Z"
          fill="url(#stMainPeakRight)"
          opacity="0.88"
        />
        <path
          d="M0 785 L185 725 L395 790 L575 740 L795 815 L1085 735 L1310 785 L1440 745 L1440 900 L0 900 Z"
          fill="url(#stForegroundRidge)"
        />
      </svg>
    </div>
  );
}

function GoogleMark() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.52 12.27c0-.85-.08-1.68-.22-2.48H12v4.69h6.46c-.28 1.5-1.12 2.77-2.39 3.62v3.01h3.87c2.26-2.08 3.58-5.15 3.58-8.84z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.07 7.94-2.91l-3.87-3.01c-1.07.72-2.45 1.15-4.07 1.15-3.13 0-5.78-2.11-6.73-4.96H1.27v3.11C3.25 21.31 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.27A7.2 7.2 0 0 1 4.9 12c0-.79.14-1.56.37-2.27V6.62H1.27A11.99 11.99 0 0 0 0 12c0 1.94.46 3.77 1.27 5.38l4-3.11z"
      />
      <path
        fill="#EA4335"
        d="M12 4.77c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.94 1.19 15.23 0 12 0 7.31 0 3.25 2.69 1.27 6.62l4 3.11c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  );
}

function MicrosoftMark() {
  return (
    <svg width="19" height="19" viewBox="0 0 23 23" aria-hidden="true">
      <rect x="1" y="1" width="10" height="10" fill="#F25022" />
      <rect x="12" y="1" width="10" height="10" fill="#7FBA00" />
      <rect x="1" y="12" width="10" height="10" fill="#00A4EF" />
      <rect x="12" y="12" width="10" height="10" fill="#FFB900" />
    </svg>
  );
}

function LoginPage({ onGoogleNavigate } = {}) {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { authStatus, user, login, logout } = useAuth();
  const postLoginDestination = resolveSafePostAuthPath(location.state?.from);

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [isPasswordVisible, setIsPasswordVisible] = useState(false);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [errors, setErrors] = useState({});
  const [feedback, setFeedback] = useState(() => {
    const oauthError = searchParams.get('oauthError');
    if (!oauthError) {
      return null;
    }
    return (
      OAUTH_ERROR_FEEDBACK[oauthError] || {
        variant: 'red',
        title: 'Google Sign-In Failed',
        message:
          'Google sign-in could not be completed. Please start a fresh Google sign-in attempt.',
      }
    );
  });
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!searchParams.has('oauthError')) {
      return;
    }

    // Strip OAuth error parameter cleanly from URL history.
    window.history.replaceState({}, '', window.location.pathname);
  }, [searchParams]);

  const validateFields = (nextId = identifier, nextPassword = password) => ({
    identifier: validateLoginIdentifier(nextId),
    password: validateLoginPassword(nextPassword),
  });

  const handleIdentifierChange = (event) => {
    const val = event.target.value;
    setIdentifier(val);
    if (hasSubmitted) {
      setErrors((prev) => ({
        ...prev,
        identifier: validateLoginIdentifier(val),
      }));
    }
  };

  const handlePasswordChange = (event) => {
    const val = event.target.value;
    setPassword(val);
    if (hasSubmitted) {
      setErrors((prev) => ({
        ...prev,
        password: validateLoginPassword(val),
      }));
    }
  };

  const handleGoogleSignIn = () => {
    if (isSubmitting) {
      return;
    }
    const googleStartUrl = getGoogleAuthStartUrl('login');
    if (typeof onGoogleNavigate === 'function') {
      onGoogleNavigate(googleStartUrl);
      return;
    }
    window.location.assign(googleStartUrl);
  };

  const handleSignOutFirst = async () => {
    setIsSubmitting(true);
    const res = await logout();
    setIsSubmitting(false);
    if (res?.ok) {
      setFeedback({
        variant: 'blue',
        title: 'Signed Out',
        message:
          'Your previous session was closed. You can now sign in with another account.',
      });
      return;
    }

    setFeedback({
      variant: 'red',
      title: 'Could Not Sign Out',
      message:
        res?.message ||
        'Sign-out could not be confirmed by the server. Your previous session may still be active.',
    });
  };

  const handleLoginSubmit = async (event) => {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }

    const nextErrors = validateFields();
    setHasSubmitted(true);
    setErrors(nextErrors);
    setFeedback(null);

    if (nextErrors.identifier || nextErrors.password) {
      return;
    }

    setIsSubmitting(true);
    const result = await login({ identifier, password });
    setIsSubmitting(false);

    if (result.ok) {
      navigate(postLoginDestination, { replace: true });
      return;
    }

    if (result.unavailable) {
      setFeedback({
        variant: 'blue',
        title: 'Backend Not Connected',
        message: result.message,
      });
      return;
    }

    if (result.code === 'ALREADY_AUTHENTICATED') {
      setFeedback({
        variant: 'amber',
        title: 'Already Signed In',
        message:
          result.message ||
          'This browser already has an active session. Sign out first to switch accounts.',
        showSwitchActions: true,
      });
      return;
    }

    if (result.code === 'EMAIL_NOT_VERIFIED') {
      setFeedback({
        variant: 'amber',
        title: 'Email Verification Required',
        message:
          'Verify your email address before signing in. You can request a new verification link below.',
        actionLink: {
          to: '/verify-email',
          state: {
            email: identifier.includes('@') ? identifier.trim() : '',
          },
          label: 'Go to Email Verification',
        },
      });
      return;
    }

    setFeedback({
      variant:
        result.status === 429 || result.status === 503 ? 'amber' : 'red',
      title:
        result.status === 429
          ? 'Too Many Attempts'
          : result.status === 503
            ? 'Service Temporarily Unavailable'
            : 'Sign-In Failed',
      message: result.message,
    });
  };

  const alreadyAuthenticatedBanner =
    authStatus === 'authenticated' && user && !feedback?.showSwitchActions;

  const identifierError = hasSubmitted ? errors.identifier : '';
  const passwordError = hasSubmitted ? errors.password : '';

  return (
    <div className="st-login-dark">
      <DarkLoginBackdrop />

      <div className="st-login-dark__shell">
        <section
          className="st-login-dark__brand-pane"
          aria-label="SmartTask overview"
        >
          <div className="st-login-dark__logo-row">
            <span className="st-login-dark__logo-badge" aria-hidden="true">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none">
                <path
                  d="M6.5 12.5L10.3 16.3L18 8.2"
                  stroke="#FFFFFF"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <div className="st-login-dark__brand-text">
              <span className="st-login-dark__brand-name">SmartTask</span>
              <span className="st-login-dark__tagline">
                Dream. Plan. Achieve.
              </span>
            </div>
          </div>

          <div className="st-login-dark__hero-group">
            <h2 className="st-login-dark__hero-title">
              Turn your ideas
              <br />
              into action.
            </h2>
            <p className="st-login-dark__hero-copy">
              A powerful workspace to manage tasks, teams, and projects.
            </p>
          </div>

          <ul className="st-login-dark__features">
            {FEATURE_HIGHLIGHTS.map((item) => (
              <li key={item} className="st-login-dark__feature-item">
                <span className="st-login-dark__feature-icon" aria-hidden="true">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
                    <path
                      d="M6 12.5L10 16.5L18.5 8"
                      stroke="currentColor"
                      strokeWidth="2.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </section>

        <main className="st-login-dark__card" aria-label="Sign in">
          <div className="st-login-dark__card-header">
            <h1 className="st-login-dark__card-title">Welcome Back</h1>
            <p className="st-login-dark__card-subtitle">Sign in to continue</p>
          </div>

          {alreadyAuthenticatedBanner || feedback ? (
            <div className="st-login-dark__alerts">
              {alreadyAuthenticatedBanner ? (
                <AuthAlert variant="blue" title="Active Session Detected">
                  <p>
                    Signed in as <strong>{user.email || user.username}</strong>.
                  </p>
                  <div className="st-login-dark__alert-actions">
                    <Link
                      to={postLoginDestination}
                      className="st-login-dark__alert-cta"
                    >
                      Continue to Solo Workspace
                    </Link>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={handleSignOutFirst}
                      disabled={isSubmitting}
                    >
                      Sign out to switch accounts
                    </Button>
                  </div>
                </AuthAlert>
              ) : null}

              {feedback ? (
                <AuthAlert variant={feedback.variant} title={feedback.title}>
                  <p>{feedback.message}</p>
                  {feedback.showSwitchActions ? (
                    <div className="st-login-dark__alert-actions">
                      <Link
                        to={postLoginDestination}
                        className="st-login-dark__alert-cta"
                      >
                        Go to Solo Workspace
                      </Link>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={handleSignOutFirst}
                        disabled={isSubmitting}
                      >
                        Sign out first
                      </Button>
                    </div>
                  ) : null}
                  {feedback.actionLink ? (
                    <p>
                      <Link
                        to={feedback.actionLink.to}
                        state={feedback.actionLink.state}
                        className="st-auth-page__inline-link"
                      >
                        {feedback.actionLink.label}
                      </Link>
                    </p>
                  ) : null}
                </AuthAlert>
              ) : null}
            </div>
          ) : null}

          <div className="st-login-dark__oauth-group">
            <button
              type="button"
              className="st-login-dark__oauth-btn"
              onClick={handleGoogleSignIn}
              disabled={isSubmitting}
            >
              <GoogleMark />
              <span>Continue with Google</span>
            </button>

            <button
              type="button"
              className="st-login-dark__oauth-btn st-login-dark__oauth-btn--unavailable"
              disabled
              aria-describedby="login-microsoft-unavailable"
            >
              <MicrosoftMark />
              <span>Continue with Microsoft</span>
              <span
                id="login-microsoft-unavailable"
                className="st-login-dark__oauth-badge"
              >
                Unavailable
              </span>
            </button>
          </div>

          <div className="st-login-dark__divider" role="separator">
            <span>or</span>
          </div>

          <form
            className="st-login-dark__form"
            onSubmit={handleLoginSubmit}
            noValidate
          >
            <div className="st-login-dark__field">
              <label htmlFor="login-identifier" className="sr-only">
                Email address or username
              </label>
              <div className="st-login-dark__input-wrap">
                <span className="st-login-dark__input-icon" aria-hidden="true">
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                    <circle cx="12" cy="7" r="4" />
                  </svg>
                </span>
                <input
                  id="login-identifier"
                  name="identifier"
                  type="text"
                  autoComplete="username"
                  className={`st-login-dark__input ${
                    identifierError ? 'st-login-dark__input--error' : ''
                  }`}
                  placeholder="Email address or username"
                  value={identifier}
                  onChange={handleIdentifierChange}
                  aria-invalid={identifierError ? 'true' : 'false'}
                  aria-describedby={
                    identifierError ? 'login-identifier-error' : undefined
                  }
                  disabled={isSubmitting}
                />
              </div>
              {identifierError ? (
                <p
                  id="login-identifier-error"
                  className="st-login-dark__field-error"
                  role="alert"
                >
                  {identifierError}
                </p>
              ) : null}
            </div>

            <div className="st-login-dark__field">
              <label htmlFor="login-password" className="sr-only">
                Password
              </label>
              <div className="st-login-dark__input-wrap">
                <span className="st-login-dark__input-icon" aria-hidden="true">
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                  </svg>
                </span>
                <input
                  id="login-password"
                  name="password"
                  type={isPasswordVisible ? 'text' : 'password'}
                  autoComplete="current-password"
                  className={`st-login-dark__input st-login-dark__input--password ${
                    passwordError ? 'st-login-dark__input--error' : ''
                  }`}
                  placeholder="Password"
                  value={password}
                  onChange={handlePasswordChange}
                  maxLength={PASSWORD_MAX_LENGTH}
                  aria-invalid={passwordError ? 'true' : 'false'}
                  aria-describedby={
                    passwordError ? 'login-password-error' : undefined
                  }
                  disabled={isSubmitting}
                />
                <button
                  type="button"
                  className="st-login-dark__eye-btn"
                  onClick={() => setIsPasswordVisible((prev) => !prev)}
                  aria-label={
                    isPasswordVisible ? 'Hide password' : 'Show password'
                  }
                  aria-pressed={isPasswordVisible}
                  disabled={isSubmitting}
                >
                  <Icon name={isPasswordVisible ? 'eyeOff' : 'eye'} size={17} />
                </button>
              </div>
              {passwordError ? (
                <p
                  id="login-password-error"
                  className="st-login-dark__field-error"
                  role="alert"
                >
                  {passwordError}
                </p>
              ) : null}
            </div>

            <div className="st-login-dark__options-row">
              <div className="st-login-dark__remember">
                <input
                  id="login-remember-me"
                  type="checkbox"
                  className="st-login-dark__checkbox"
                  disabled
                  aria-describedby="login-remember-unavailable"
                />
                <label
                  htmlFor="login-remember-me"
                  className="st-login-dark__remember-label"
                >
                  <span>Remember me</span>
                  <span
                    id="login-remember-unavailable"
                    className="st-login-dark__unavailable-tag"
                  >
                    (Unavailable)
                  </span>
                </label>
              </div>

              <Link to="/forgot-password" className="st-login-dark__forgot-link">
                Forgot password?
              </Link>
            </div>

            <button
              type="submit"
              className="st-login-dark__submit-btn"
              disabled={isSubmitting}
            >
              {isSubmitting ? 'Signing in...' : 'Sign In'}
            </button>
          </form>

          <footer className="st-login-dark__card-footer">
            <p className="st-login-dark__signup-prompt">
              Don&apos;t have an account?{' '}
              <Link to="/register" className="st-login-dark__signup-link">
                Sign up
              </Link>
            </p>
            <p className="st-login-dark__verify-row">
              Need to verify your email?{' '}
              <Link to="/verify-email" className="st-login-dark__verify-link">
                Verify email
              </Link>
            </p>
            <p className="st-login-dark__legal">
              Terms of Service · Privacy Policy (Unavailable)
            </p>
          </footer>
        </main>
      </div>
    </div>
  );
}

export default LoginPage;
