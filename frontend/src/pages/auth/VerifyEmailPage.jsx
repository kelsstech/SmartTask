import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import AuthAlert from '../../components/auth/AuthAlert.jsx';
import FormField from '../../components/auth/FormField.jsx';
import Button from '../../components/Button.jsx';
import Icon from '../../components/Icon.jsx';
import { useAuth } from '../../hooks/useAuth.js';
import {
  resendVerification,
  verifyEmail,
} from '../../services/authService.js';
import { validateEmail } from '../../utils/authValidation.js';
import './AuthPages.css';

const RESEND_COOLDOWN_SECONDS = 60;

function VerifyEmailPage() {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { confirmSession } = useAuth();
  const [token] = useState(() => (searchParams.get('token') || '').trim());
  const initialEmail = location.state?.email || '';
  const justRegistered = Boolean(location.state?.justRegistered);
  const emailDeliveryConfigured = location.state?.emailDeliveryConfigured;

  useEffect(() => {
    if (searchParams.has('token')) {
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, [searchParams]);

  const [tokenState, setTokenState] = useState(token ? 'verifying' : 'idle');
  const [tokenFeedback, setTokenFeedback] = useState(null);
  const [email, setEmail] = useState(initialEmail);
  const [emailError, setEmailError] = useState('');
  const [resendFeedback, setResendFeedback] = useState(null);
  const [isResending, setIsResending] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);

  useEffect(() => {
    if (!token) return undefined;

    let ignore = false;

    verifyEmail({ token }).then(async (result) => {
      if (ignore) return;

      if (result.ok) {
        const confirmed = await confirmSession();
        if (ignore) return;

        if (confirmed.ok) {
          setTokenState('verified');
          setTokenFeedback({
            variant: 'green',
            title: 'Email Verified & Account Activated',
            message:
              'Your email address has been verified and your private Solo Workspace is ready. Redirecting to Solo Workspace...',
          });
          navigate('/tasks', { replace: true });
          return;
        }

        setTokenState('error');
        setTokenFeedback({
          variant: 'amber',
          title: 'Session Confirmation Needed',
          message:
            confirmed.message ||
            'Your email is verified, but session confirmation via /api/auth/me failed. Please sign in to continue.',
        });
        return;
      }

      if (result.unavailable) {
        setTokenState('unavailable');
        setTokenFeedback({
          variant: 'blue',
          title: 'Backend Verification Not Connected',
          message:
            'Verification token detected, but the authentication backend is not connected yet. No account was verified.',
        });
        return;
      }

      setTokenState('error');
      setTokenFeedback({
        variant: result.status === 429 || result.status === 409 ? 'amber' : 'red',
        title:
          result.status === 429
            ? 'Rate Limit Reached'
            : result.status === 409
              ? 'Active Session Detected'
              : 'Verification Link Invalid or Expired',
        message:
          result.message ||
          'Verification links are single-use and time-limited. Request a new verification email below.',
      });
    });

    return () => {
      ignore = true;
    };
  }, [confirmSession, navigate, token]);

  useEffect(() => {
    if (cooldownSeconds <= 0) return undefined;

    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);

    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  const handleResend = async (event) => {
    event.preventDefault();
    const nextError = validateEmail(email);
    setEmailError(nextError);
    setResendFeedback(null);

    if (nextError || cooldownSeconds > 0) {
      return;
    }

    setIsResending(true);
    const result = await resendVerification({ email });
    setIsResending(false);

    if (result.ok) {
      setCooldownSeconds(RESEND_COOLDOWN_SECONDS);
      setResendFeedback({
        variant: 'green',
        title: 'Verification Email Requested',
        message:
          'If an unverified account matches that email, a fresh single-use, expiring verification link has been sent.',
      });
      return;
    }

    if (result.unavailable) {
      setResendFeedback({
        variant: 'blue',
        title: 'Backend Not Connected',
        message: result.message,
      });
      return;
    }

    if (result.status === 429) {
      setCooldownSeconds(
        result.retryAfterSeconds || RESEND_COOLDOWN_SECONDS,
      );
    }

    setResendFeedback({
      variant: result.status === 429 ? 'amber' : 'red',
      title:
        result.status === 429
          ? 'Please Wait Before Resending'
          : 'Could Not Resend Verification',
      message: result.message,
    });
  };

  return (
    <div className="st-auth-page">
      <div className="st-auth-page__header">
        <h1 className="st-auth-page__title">Verify your email address</h1>
        <p className="st-auth-page__subtitle">
          Email/password registrations must confirm email ownership using a
          single-use, expiring verification link before sign-in is allowed.
        </p>
      </div>

      {token && tokenState === 'verifying' ? (
        <AuthAlert variant="blue" title="Verifying Link...">
          Checking your single-use verification token with the SmartTask
          authentication service.
        </AuthAlert>
      ) : null}

      {tokenFeedback ? (
        <AuthAlert variant={tokenFeedback.variant} title={tokenFeedback.title}>
          {tokenFeedback.message}
        </AuthAlert>
      ) : null}

      {tokenState === 'verified' ? (
        <div className="st-auth-page__actions">
          <Link to="/tasks" className="st-auth-page__action-link">
            Continue to Solo Workspace
          </Link>
          <Link to="/login">Go to Sign In</Link>
        </div>
      ) : (
        <>
          {!token && justRegistered && emailDeliveryConfigured !== false ? (
            <AuthAlert
              variant="green"
              title="Account Created — Verify Your Email"
            >
              Your SmartTask account has been created and is pending email
              verification. Open the single-use verification link sent to{' '}
              {initialEmail || 'your email address'} to activate your account
              and Solo Workspace.
            </AuthAlert>
          ) : null}

          {emailDeliveryConfigured === false ? (
            <AuthAlert variant="blue" title="Email Delivery Not Configured">
              Your account was created and the verification email was encrypted
              and queued in <code>email_outbox</code>, but email delivery is not
              configured in this environment yet.
            </AuthAlert>
          ) : null}

          <div className="st-auth-page__box">
            <div className="st-auth-page__box-title">
              <Icon name="mail" size={16} />
              <span>Check your inbox</span>
            </div>
            <p className="st-auth-page__box-text">
              {initialEmail
                ? `We prepared verification instructions for ${initialEmail}. `
                : ''}
              Verification tokens are securely stored as hashes on the server,
              expire automatically, and can only be used once.
            </p>
          </div>

          {resendFeedback ? (
            <AuthAlert
              variant={resendFeedback.variant}
              title={resendFeedback.title}
            >
              {resendFeedback.message}
            </AuthAlert>
          ) : null}

          <form className="st-auth-form" onSubmit={handleResend} noValidate>
            <FormField
              id="verify-email-input"
              label="Email address"
              required
              hint="Rate-limited to protect your inbox and prevent abuse."
              error={emailError}
            >
              <input
                id="verify-email-input"
                name="email"
                type="email"
                autoComplete="email"
                className={`st-form-field__input ${
                  emailError ? 'st-form-field__input--error' : ''
                }`}
                placeholder="name@example.com"
                value={email}
                onChange={(event) => {
                  const val = event.target.value;
                  setEmail(val);
                  if (emailError) setEmailError(validateEmail(val));
                }}
                aria-invalid={emailError ? 'true' : 'false'}
                aria-describedby={
                  emailError
                    ? 'verify-email-input-error'
                    : 'verify-email-input-hint'
                }
                disabled={isResending}
              />
            </FormField>

            <Button
              type="submit"
              variant="secondary"
              className="st-auth-form__submit"
              disabled={isResending || cooldownSeconds > 0}
            >
              {isResending
                ? 'Sending...'
                : cooldownSeconds > 0
                  ? `Resend available in ${cooldownSeconds}s`
                  : 'Resend Verification Email'}
            </Button>
          </form>
        </>
      )}

      <div className="st-auth-page__footer-links">
        <Link to="/login">Back to Sign In</Link>
        <span>·</span>
        <Link to="/register">Register another account</Link>
      </div>
    </div>
  );
}

export default VerifyEmailPage;
