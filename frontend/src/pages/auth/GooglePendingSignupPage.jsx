import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import AuthAlert from '../../components/auth/AuthAlert.jsx';
import FormField from '../../components/auth/FormField.jsx';
import Button from '../../components/Button.jsx';
import { useAuth } from '../../hooks/useAuth.js';
import {
  completePendingGoogleSignup,
  getPendingGoogleSignup,
  recoverPendingGoogleSignup,
} from '../../services/authService.js';
import {
  normalizeUsername,
  validateUsername,
} from '../../utils/authValidation.js';
import './AuthPages.css';

function GooglePendingSignupPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { confirmSession } = useAuth();
  const signupId = (searchParams.get('signup') || '').trim();

  const [status, setStatus] = useState(signupId ? 'loading' : 'invalid');
  const [verifiedName, setVerifiedName] = useState('');
  const [remainingAttempts, setRemainingAttempts] = useState(3);
  const [username, setUsername] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [usernameError, setUsernameError] = useState('');
  const [feedback, setFeedback] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [needsRecovery, setNeedsRecovery] = useState(false);
  const [recoveryCycle, setRecoveryCycle] = useState(0);
  const [isAutoRecovering, setIsAutoRecovering] = useState(false);
  const effectiveStatus = signupId ? status : 'invalid';

  useEffect(() => {
    if (!signupId) {
      return undefined;
    }

    let ignore = false;
    getPendingGoogleSignup(signupId).then((res) => {
      if (ignore) return;
      if (res.ok) {
        setVerifiedName(res.data.verifiedName || '');
        setRemainingAttempts(res.data.remainingAttempts ?? 3);
        setStatus('ready');
        return;
      }
      if (res.unavailable || res.status >= 500) {
        setStatus('unavailable');
        setFeedback({
          variant: 'blue',
          title: 'Service Unavailable',
          message: res.message,
        });
        return;
      }
      setStatus('expired');
      setFeedback({
        variant: 'amber',
        title: 'Pending Sign-Up Unavailable',
        message: res.message,
      });
    });

    return () => {
      ignore = true;
    };
  }, [signupId]);

  useEffect(() => {
    if (!signupId || recoveryCycle === 0) {
      return undefined;
    }

    let cancelled = false;
    let timerId = null;
    const delaysMs = [1200, 2500];

    const runBoundedAutoRecovery = async () => {
      let lastMessage =
        'Account creation outcome is still confirming. Use Check Session Status to retry within your 10-minute window.';

      for (const delayMs of delaysMs) {
        await new Promise((resolve) => {
          timerId = setTimeout(resolve, delayMs);
        });
        if (cancelled) return;

        const rec = await recoverPendingGoogleSignup({ signupId });
        if (cancelled) return;

        if (rec.ok) {
          const confirmed = await confirmSession();
          if (cancelled) return;
          setIsAutoRecovering(false);
          if (confirmed.ok) {
            navigate('/tasks', { replace: true });
            return;
          }
          setFeedback({
            variant: 'amber',
            title: 'Session Confirmation Needed',
            message:
              confirmed.message ||
              'Your account was created, but active session confirmation failed. Try signing in again.',
          });
          return;
        }

        if (rec.status === 410) {
          setIsAutoRecovering(false);
          setNeedsRecovery(false);
          setStatus('expired');
          setFeedback({
            variant: 'amber',
            title: 'Pending Sign-Up Expired',
            message: rec.message,
          });
          return;
        }

        if (rec.status >= 400 && rec.status < 500) {
          setIsAutoRecovering(false);
          setNeedsRecovery(false);
          setStatus('expired');
          setFeedback({
            variant: 'red',
            title: 'Sign-Up Session Unavailable',
            message: rec.message,
          });
          return;
        }

        if (rec.canRetryUsername) {
          setIsAutoRecovering(false);
          setNeedsRecovery(false);
          setFeedback({
            variant: 'amber',
            title: 'Please Try Your Username Again',
            message:
              'No account was created from your last request. Choose a username and submit again.',
          });
          return;
        }

        if (rec.message) {
          lastMessage = rec.message;
        }
      }

      if (!cancelled) {
        setIsAutoRecovering(false);
        setFeedback({
          variant: 'amber',
          title: 'Session Recovery Confirmation Needed',
          message: lastMessage,
        });
      }
    };

    runBoundedAutoRecovery();

    return () => {
      cancelled = true;
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    };
  }, [confirmSession, navigate, recoveryCycle, signupId]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (isSubmitting || effectiveStatus !== 'ready') {
      return;
    }

    const nextError = validateUsername(username);
    setHasSubmitted(true);
    setUsernameError(nextError);
    setFeedback(null);

    if (nextError) {
      return;
    }

    setIsSubmitting(true);
    const res = await completePendingGoogleSignup({ signupId, username });
    setIsSubmitting(false);

    if (res.ok) {
      const confirmed = await confirmSession();
      if (confirmed.ok) {
        navigate('/tasks', { replace: true });
        return;
      }
      setFeedback({
        variant: 'amber',
        title: 'Session Confirmation Needed',
        message:
          confirmed.message ||
          'Your account was activated, but session confirmation via /api/auth/me failed. Try signing in cleanly.',
      });
      return;
    }

    if (typeof res.remainingAttempts === 'number') {
      setRemainingAttempts(res.remainingAttempts);
    }

    if (res.preCommit) {
      if (res.exhausted || res.status === 410) {
        setStatus('expired');
      }
      setFeedback({
        variant: 'amber',
        title: 'Temporary Service Outage',
        message: res.message,
      });
      return;
    }

    if (
      res.code === 'PENDING_SIGNUP_RECOVERY_REQUIRED' ||
      res.code === 'RECOVERY_REQUIRED' ||
      res.code === 'SIGNUP_IN_PROGRESS' ||
      res.unavailable ||
      res.status >= 500
    ) {
      setNeedsRecovery(true);
      setIsAutoRecovering(true);
      setRecoveryCycle((prev) => prev + 1);
      setFeedback({
        variant: 'amber',
        title: 'Confirming Account Creation',
        message:
          res.message ||
          'Verifying whether your account creation completed. Retrying session recovery automatically.',
      });
      return;
    }

    if (res.status === 410 || res.exhausted || res.code === 'ACCOUNT_LINK_REQUIRED' || res.code === 'GOOGLE_ACCOUNT_ALREADY_REGISTERED') {
      setStatus('expired');
    }

    setFeedback({
      variant: res.status === 410 || res.status === 409 ? 'amber' : 'red',
      title:
        res.code === 'USERNAME_TAKEN'
          ? 'Username Unavailable'
          : 'Could Not Complete Sign-Up',
      message: res.message,
    });
  };

  const handleRecover = async () => {
    if (isSubmitting || isAutoRecovering) return;
    setIsSubmitting(true);
    const res = await recoverPendingGoogleSignup({ signupId });
    setIsSubmitting(false);
    if (res.ok) {
      const confirmed = await confirmSession();
      if (confirmed.ok) {
        navigate('/tasks', { replace: true });
        return;
      }
      setFeedback({
        variant: 'amber',
        title: 'Session Confirmation Needed',
        message:
          confirmed.message ||
          'Your account was recovered, but session confirmation via /api/auth/me failed. Please sign in again.',
      });
      return;
    }
    if (res.status === 410) {
      setNeedsRecovery(false);
      setStatus('expired');
      setFeedback({
        variant: 'amber',
        title: 'Pending Sign-Up Expired',
        message: res.message,
      });
      return;
    }
    if (res.status >= 400 && res.status < 500) {
      setNeedsRecovery(false);
      setStatus('expired');
      setFeedback({
        variant: 'red',
        title: 'Sign-Up Session Unavailable',
        message: res.message,
      });
      return;
    }
    if (res.canRetryUsername) {
      setNeedsRecovery(false);
      setFeedback({
        variant: 'amber',
        title: 'Please Try Your Username Again',
        message:
          'No account was created from your last request. Choose a username and submit again.',
      });
      return;
    }
    setFeedback({
      variant: 'amber',
      title: 'Recovery Pending',
      message: res.message,
    });
  };

  return (
    <div className="st-auth-page">
      <div className="st-auth-page__header">
        <h1 className="st-auth-page__title">Choose your username</h1>
        <p className="st-auth-page__subtitle">
          {verifiedName
            ? `Complete your SmartTask account for ${verifiedName}.`
            : 'Complete your Google sign-up by selecting a unique SmartTask username.'}
        </p>
      </div>

      {feedback ? (
        <AuthAlert variant={feedback.variant} title={feedback.title}>
          <p>{feedback.message}</p>
        </AuthAlert>
      ) : null}

      {needsRecovery ? (
        <Button
          variant="primary"
          className="st-auth-form__submit"
          onClick={handleRecover}
          disabled={isSubmitting || isAutoRecovering}
        >
          {isSubmitting || isAutoRecovering ? 'Checking Session...' : 'Check Session Status'}
        </Button>
      ) : effectiveStatus === 'ready' ? (
        <form className="st-auth-form" onSubmit={handleSubmit} noValidate>
          <FormField
            id="pending-username"
            label="Username"
            required
            hint={`3-30 lowercase letters, numbers, or underscores (${remainingAttempts} valid attempt${remainingAttempts === 1 ? '' : 's'} remaining within the 10-minute window).`}
            error={hasSubmitted ? usernameError : ''}
          >
            <input
              id="pending-username"
              name="username"
              type="text"
              autoComplete="username"
              className={`st-form-field__input ${
                hasSubmitted && usernameError ? 'st-form-field__input--error' : ''
              }`}
              placeholder="alex_rivera"
              value={username}
              onChange={(event) => {
                const next = event.target.value;
                setUsername(next);
                if (hasSubmitted) {
                  setUsernameError(validateUsername(normalizeUsername(next)));
                }
              }}
              disabled={isSubmitting}
            />
          </FormField>

          <Button
            type="submit"
            variant="primary"
            className="st-auth-form__submit"
            disabled={isSubmitting}
          >
            {isSubmitting ? 'Creating Account...' : 'Complete Sign-Up'}
          </Button>
        </form>
      ) : (
        <div className="st-auth-page__actions">
          <Link to="/login" className="st-auth-page__action-link">
            Return to Sign In
          </Link>
        </div>
      )}
    </div>
  );
}

export default GooglePendingSignupPage;
