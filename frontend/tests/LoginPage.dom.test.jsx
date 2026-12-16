import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';

import AuthLayout from '../src/layouts/AuthLayout.jsx';
import LoginPage from '../src/pages/auth/LoginPage.jsx';
import { AuthContext } from '../src/contexts/authContext.js';
import * as authService from '../src/services/authService.js';

vi.mock('../src/services/authService.js', async () => {
  const actual = await vi.importActual('../src/services/authService.js');
  return {
    ...actual,
    getGoogleAuthStartUrl: vi.fn(actual.getGoogleAuthStartUrl),
  };
});

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderLogin({
  initialEntry = '/login',
  authStatus = 'unauthenticated',
  user = null,
  login = vi.fn(),
  logout = vi.fn(),
  onGoogleNavigate = vi.fn(),
} = {}) {
  const authValue = {
    authStatus,
    user,
    needsOnboarding: false,
    authError: '',
    refreshSession: vi.fn(),
    confirmSession: vi.fn(),
    login,
    logout,
  };

  return {
    login,
    logout,
    onGoogleNavigate,
    ...render(
      <AuthContext.Provider value={authValue}>
        <MemoryRouter initialEntries={[initialEntry]}>
          <Routes>
            <Route element={<AuthLayout />}>
              <Route
                path="/login"
                element={<LoginPage onGoogleNavigate={onGoogleNavigate} />}
              />
              <Route path="/register" element={<div>Register Route</div>} />
              <Route
                path="/forgot-password"
                element={<div>Forgot Password Route</div>}
              />
              <Route
                path="/verify-email"
                element={<div>Verify Email Route</div>}
              />
            </Route>
            <Route path="/tasks" element={<div>Tasks Route</div>} />
            <Route path="/teams" element={<div>Teams Route</div>} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    ),
  };
}

describe('LoginPage Design #3 (Dark Mode Pro)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the Dark Mode Pro layout, branding, auth controls, disabled controls, and legal text strictly on /login', () => {
    const { container } = renderLogin();

    expect(container.querySelector('.st-auth-layout--dark-pro')).toBeTruthy();
    expect(container.querySelector('.st-login-dark__brand-pane')).toBeTruthy();
    expect(container.querySelector('.st-login-dark__card')).toBeTruthy();

    expect(screen.getByText('SmartTask')).toBeTruthy();
    expect(screen.getByText('Dream. Plan. Achieve.')).toBeTruthy();
    expect(screen.getByText(/Turn your ideas/i)).toBeTruthy();
    expect(screen.getByText(/into action\./i)).toBeTruthy();
    expect(
      screen.getByText(
        'A powerful workspace to manage tasks, teams, and projects.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Boost productivity')).toBeTruthy();
    expect(screen.getByText('Stay organized')).toBeTruthy();
    expect(screen.getByText('Achieve more')).toBeTruthy();

    expect(
      screen.getByRole('heading', { name: 'Welcome Back', level: 1 }),
    ).toBeTruthy();
    expect(screen.getByText('Sign in to continue')).toBeTruthy();

    const googleButton = screen.getByRole('button', {
      name: /Continue with Google/i,
    });
    expect(googleButton.disabled).toBe(false);

    const microsoftButton = screen.getByRole('button', {
      name: /Continue with Microsoft/i,
    });
    expect(microsoftButton.disabled).toBe(true);
    expect(microsoftButton.getAttribute('aria-describedby')).toBe(
      'login-microsoft-unavailable',
    );

    expect(screen.getByRole('separator').textContent).toContain('or');

    const rememberCheckbox = screen.getByLabelText(/Remember me/i);
    expect(rememberCheckbox.disabled).toBe(true);
    expect(rememberCheckbox.checked).toBe(false);

    const forgotLink = screen.getByRole('link', { name: 'Forgot password?' });
    expect(forgotLink.getAttribute('href')).toBe('/forgot-password');

    const signUpLink = screen.getByRole('link', { name: 'Sign up' });
    expect(signUpLink.getAttribute('href')).toBe('/register');

    const verifyLink = screen.getByRole('link', { name: 'Verify email' });
    expect(verifyLink.getAttribute('href')).toBe('/verify-email');

    const legal = screen.getByText(
      /Terms of Service · Privacy Policy \(Unavailable\)/i,
    );
    expect(legal.tagName).toBe('P');
    expect(screen.queryByRole('link', { name: /Terms of Service/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /Privacy Policy/i })).toBeNull();
  });

  it('keeps other authentication routes on the existing light AuthLayout appearance', () => {
    const { container } = renderLogin({ initialEntry: '/register' });

    expect(container.querySelector('.st-auth-layout--dark-pro')).toBeNull();
    expect(container.querySelector('.st-auth-layout__top-bar')).toBeTruthy();
    expect(container.querySelector('.st-auth-layout__card')).toBeTruthy();
    expect(container.querySelector('.st-auth-layout__footer')).toBeTruthy();
    expect(screen.getByText('Register Route')).toBeTruthy();
  });

  it('starts Google OAuth using getGoogleAuthStartUrl("login")', async () => {
    const user = userEvent.setup();
    const { onGoogleNavigate } = renderLogin();

    const googleButton = screen.getByRole('button', {
      name: /Continue with Google/i,
    });
    await user.click(googleButton);

    expect(authService.getGoogleAuthStartUrl).toHaveBeenCalledWith('login');
    expect(onGoogleNavigate).toHaveBeenCalledWith('/api/auth/google?mode=login');
  });

  it('validates identifier and password on submit and toggles password visibility cleanly', async () => {
    const user = userEvent.setup();
    const loginMock = vi.fn();
    renderLogin({ login: loginMock });

    const identifierInput = screen.getByLabelText(/Email address or username/i);
    const passwordInput = screen.getByLabelText('Password');
    const toggleBtn = screen.getByRole('button', { name: 'Show password' });
    const submitBtn = screen.getByRole('button', { name: 'Sign In' });

    expect(passwordInput.getAttribute('type')).toBe('password');
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('false');

    await user.click(toggleBtn);
    expect(passwordInput.getAttribute('type')).toBe('text');
    expect(
      screen.getByRole('button', { name: 'Hide password' }).getAttribute('aria-pressed'),
    ).toBe('true');

    await user.click(submitBtn);
    expect(loginMock).not.toHaveBeenCalled();
    expect(identifierInput.getAttribute('aria-invalid')).toBe('true');
    expect(identifierInput.getAttribute('aria-describedby')).toBe(
      'login-identifier-error',
    );
    expect(passwordInput.getAttribute('aria-invalid')).toBe('true');
    expect(passwordInput.getAttribute('aria-describedby')).toBe(
      'login-password-error',
    );
    expect(screen.getByText('Email address or username is required.')).toBeTruthy();
    expect(screen.getByText('Password is required.')).toBeTruthy();
  });

  it('submits valid credentials, disables controls while pending, and redirects safely', async () => {
    const user = userEvent.setup();
    const loginDeferred = createDeferred();
    const loginMock = vi.fn().mockReturnValueOnce(loginDeferred.promise);

    renderLogin({
      initialEntry: { pathname: '/login', state: { from: { pathname: '/teams' } } },
      login: loginMock,
    });

    await user.type(
      screen.getByLabelText(/Email address or username/i),
      'alex@example.com',
    );
    await user.type(screen.getByLabelText('Password'), 'super-secure-password-15');
    await user.click(screen.getByRole('button', { name: 'Sign In' }));

    expect(loginMock).toHaveBeenCalledTimes(1);
    expect(loginMock).toHaveBeenCalledWith({
      identifier: 'alex@example.com',
      password: 'super-secure-password-15',
    });

    expect(
      screen.getByRole('button', { name: 'Signing in...' }).disabled,
    ).toBe(true);
    expect(
      screen.getByRole('button', { name: /Continue with Google/i }).disabled,
    ).toBe(true);

    await act(async () => {
      loginDeferred.resolve({ ok: true });
    });

    expect(await screen.findByText('Teams Route')).toBeTruthy();
  });

  it('preserves OAuth error feedback and EMAIL_NOT_VERIFIED recovery link', async () => {
    const user = userEvent.setup();
    const loginMock = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 403,
      code: 'EMAIL_NOT_VERIFIED',
      message: 'Verify your email first.',
    });

    renderLogin({
      initialEntry: '/login?oauthError=account_link_required',
      login: loginMock,
    });

    expect(screen.getByText('Account Linking Required')).toBeTruthy();

    await user.type(
      screen.getByLabelText(/Email address or username/i),
      'member@example.com',
    );
    await user.type(screen.getByLabelText('Password'), 'valid-passphrase-1234');
    await user.click(screen.getByRole('button', { name: 'Sign In' }));

    expect(await screen.findByText('Email Verification Required')).toBeTruthy();
    const verifyAction = screen.getByRole('link', {
      name: 'Go to Email Verification',
    });
    expect(verifyAction.getAttribute('href')).toBe('/verify-email');
  });
});
