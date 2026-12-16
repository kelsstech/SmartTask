import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import AuthAlert from '../../components/auth/AuthAlert.jsx';
import FormField from '../../components/auth/FormField.jsx';
import PasswordInput from '../../components/auth/PasswordInput.jsx';
import Button from '../../components/Button.jsx';
import Icon from '../../components/Icon.jsx';
import { registerWithEmail } from '../../services/authService.js';
import {
  normalizeUsername,
  validateEmail,
  validateFullName,
  validateNewPassword,
  validatePasswordConfirmation,
  validateUsername,
} from '../../utils/authValidation.js';
import './AuthPages.css';

function RegisterPage() {
  const navigate = useNavigate();
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [touched, setTouched] = useState({});
  const [errors, setErrors] = useState({});
  const [feedback, setFeedback] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const validateAll = (
    vals = { fullName, username, email, password, confirmPassword },
  ) => ({
    fullName: validateFullName(vals.fullName, 'Full name'),
    username: validateUsername(vals.username),
    email: validateEmail(vals.email),
    password: validateNewPassword(vals.password),
    confirmPassword: validatePasswordConfirmation(
      vals.password,
      vals.confirmPassword,
    ),
  });

  const handleBlur = (field) => {
    setTouched((prev) => ({ ...prev, [field]: true }));
    setErrors(validateAll());
  };

  const handleRegister = async (event) => {
    event.preventDefault();
    const nextErrors = validateAll();
    setTouched({
      fullName: true,
      username: true,
      email: true,
      password: true,
      confirmPassword: true,
    });
    setErrors(nextErrors);
    setFeedback(null);

    if (
      nextErrors.fullName ||
      nextErrors.username ||
      nextErrors.email ||
      nextErrors.password ||
      nextErrors.confirmPassword
    ) {
      return;
    }

    setIsSubmitting(true);
    const result = await registerWithEmail({
      fullName,
      username: normalizeUsername(username),
      email,
      password,
    });
    setIsSubmitting(false);

    if (result.ok) {
      navigate('/verify-email', {
        state: {
          email: email.trim(),
          justRegistered: true,
          emailDeliveryConfigured: result.data?.emailDeliveryConfigured,
        },
      });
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
          'This browser already has an active session. Sign out before creating another account.',
      });
      return;
    }

    setFeedback({
      variant: result.status === 429 || result.status === 409 ? 'amber' : 'red',
      title:
        result.code === 'USERNAME_TAKEN'
          ? 'Username Unavailable'
          : result.status === 429
            ? 'Too Many Registration Attempts'
            : 'Registration Could Not Be Completed',
      message: result.message,
    });
  };

  return (
    <div className="st-auth-page">
      <div className="st-auth-page__header">
        <h1 className="st-auth-page__title">Create your SmartTask account</h1>
        <p className="st-auth-page__subtitle">
          Open registration with an automatic private Solo Workspace upon
          activation.
        </p>
      </div>

      {feedback ? (
        <AuthAlert variant={feedback.variant} title={feedback.title}>
          {feedback.message}
        </AuthAlert>
      ) : null}

      <form className="st-auth-form" onSubmit={handleRegister} noValidate>
        <FormField
          id="register-name"
          label="Full name"
          required
          error={touched.fullName ? errors.fullName : ''}
        >
          <input
            id="register-name"
            name="fullName"
            type="text"
            autoComplete="name"
            className={`st-form-field__input ${
              touched.fullName && errors.fullName
                ? 'st-form-field__input--error'
                : ''
            }`}
            placeholder="Alex Rivera"
            value={fullName}
            onChange={(event) => {
              const val = event.target.value;
              setFullName(val);
              if (touched.fullName) {
                setErrors((prev) => ({
                  ...prev,
                  fullName: validateFullName(val, 'Full name'),
                }));
              }
            }}
            onBlur={() => handleBlur('fullName')}
            aria-invalid={
              touched.fullName && errors.fullName ? 'true' : 'false'
            }
            aria-describedby={
              touched.fullName && errors.fullName
                ? 'register-name-error'
                : undefined
            }
            disabled={isSubmitting}
          />
        </FormField>

        <FormField
          id="register-username"
          label="Username"
          required
          hint="3-30 characters using lowercase letters, numbers, or underscores (must start with a letter)."
          error={touched.username ? errors.username : ''}
        >
          <input
            id="register-username"
            name="username"
            type="text"
            autoComplete="username"
            className={`st-form-field__input ${
              touched.username && errors.username
                ? 'st-form-field__input--error'
                : ''
            }`}
            placeholder="alex_rivera"
            value={username}
            onChange={(event) => {
              const val = event.target.value;
              setUsername(val);
              if (touched.username) {
                setErrors((prev) => ({
                  ...prev,
                  username: validateUsername(val),
                }));
              }
            }}
            onBlur={() => handleBlur('username')}
            aria-invalid={
              touched.username && errors.username ? 'true' : 'false'
            }
            aria-describedby={
              touched.username && errors.username
                ? 'register-username-error'
                : 'register-username-hint'
            }
            disabled={isSubmitting}
          />
        </FormField>

        <FormField
          id="register-email"
          label="Email address"
          required
          hint="Email/password registrations require email verification before sign-in."
          error={touched.email ? errors.email : ''}
        >
          <input
            id="register-email"
            name="email"
            type="email"
            autoComplete="email"
            className={`st-form-field__input ${
              touched.email && errors.email
                ? 'st-form-field__input--error'
                : ''
            }`}
            placeholder="name@example.com"
            value={email}
            onChange={(event) => {
              const val = event.target.value;
              setEmail(val);
              if (touched.email) {
                setErrors((prev) => ({ ...prev, email: validateEmail(val) }));
              }
            }}
            onBlur={() => handleBlur('email')}
            aria-invalid={touched.email && errors.email ? 'true' : 'false'}
            aria-describedby={
              touched.email && errors.email
                ? 'register-email-error'
                : 'register-email-hint'
            }
            disabled={isSubmitting}
          />
        </FormField>

        <PasswordInput
          id="register-password"
          name="password"
          label="Password"
          value={password}
          onChange={(event) => {
            const val = event.target.value;
            setPassword(val);
            if (touched.password || touched.confirmPassword) {
              setErrors((prev) => ({
                ...prev,
                password: touched.password
                  ? validateNewPassword(val)
                  : prev.password,
                confirmPassword: touched.confirmPassword
                  ? validatePasswordConfirmation(val, confirmPassword)
                  : prev.confirmPassword,
              }));
            }
          }}
          onBlur={() => handleBlur('password')}
          autoComplete="new-password"
          placeholder="At least 15 characters"
          error={touched.password ? errors.password : ''}
          showGuidance
          disabled={isSubmitting}
        />

        <PasswordInput
          id="register-confirm-password"
          name="confirmPassword"
          label="Confirm password"
          value={confirmPassword}
          onChange={(event) => {
            const val = event.target.value;
            setConfirmPassword(val);
            if (touched.confirmPassword) {
              setErrors((prev) => ({
                ...prev,
                confirmPassword: validatePasswordConfirmation(password, val),
              }));
            }
          }}
          onBlur={() => handleBlur('confirmPassword')}
          autoComplete="new-password"
          placeholder="Re-enter your password"
          error={touched.confirmPassword ? errors.confirmPassword : ''}
          disabled={isSubmitting}
        />

        <div className="st-auth-page__box">
          <div className="st-auth-page__box-title">
            <Icon name="shield" size={15} />
            <span>Workspace & Role Policy</span>
          </div>
          <p className="st-auth-page__box-text">
            Activated accounts receive a private Solo Workspace automatically.
            Team and Project roles cannot be selected during public registration
            and require an accepted invitation or authorized assignment.
          </p>
        </div>

        <Button
          type="submit"
          variant="primary"
          className="st-auth-form__submit"
          disabled={isSubmitting}
        >
          {isSubmitting ? 'Creating Account...' : 'Create Account'}
        </Button>
      </form>

      <div className="st-auth-page__footer-links">
        <span>Already have an account?</span>
        <Link to="/login">Sign in</Link>
      </div>
    </div>
  );
}

export default RegisterPage;
