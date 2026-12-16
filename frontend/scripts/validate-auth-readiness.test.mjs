import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_AUTHENTICATED_ROUTE,
  resolveSafePostAuthPath,
} from '../src/utils/authRedirect.js';
import {
  ALL_NAV_ITEMS,
  CORE_DASHBOARD_MODULES,
  getRouteMeta,
  getVisibleNavigationGroups,
  isPreviewModulesEnabled,
  NAVIGATION_GROUPS,
} from '../src/utils/navigationConfig.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_DIR = path.resolve(__dirname, '../src');

function readSrc(relativePath) {
  return fs.readFileSync(path.join(SRC_DIR, relativePath), 'utf8');
}

test('resolveSafePostAuthPath allows safe internal routes and blocks external or auth-loop redirects', () => {
  assert.equal(DEFAULT_AUTHENTICATED_ROUTE, '/tasks');
  assert.equal(resolveSafePostAuthPath(undefined), '/tasks');
  assert.equal(resolveSafePostAuthPath(null), '/tasks');
  assert.equal(resolveSafePostAuthPath(''), '/tasks');
  assert.equal(resolveSafePostAuthPath('/'), '/tasks');
  assert.equal(resolveSafePostAuthPath({ pathname: '/' }), '/tasks');

  assert.equal(resolveSafePostAuthPath({ pathname: '/tasks' }), '/tasks');
  assert.equal(
    resolveSafePostAuthPath({ pathname: '/tasks', search: '?tab=solo', hash: '#list' }),
    '/tasks?tab=solo#list',
  );
  assert.equal(resolveSafePostAuthPath({ pathname: '/projects' }), '/projects');

  for (const unsafe of [
    'https://evil.example/tasks',
    'http://127.0.0.1:5000/tasks',
    '//evil.example/tasks',
    '/\\evil.example',
    'javascript:alert(1)',
    'tasks',
    '/tasks\nLocation: https://evil.example',
    '/login',
    '/register',
    '/verify-email',
    '/forgot-password',
    '/reset-password',
    '/onboarding',
    '/google-pending-signup',
  ]) {
    assert.equal(
      resolveSafePostAuthPath(unsafe),
      '/tasks',
      `Expected unsafe or auth-loop path "${unsafe}" to fall back to /tasks`,
    );
    assert.equal(
      resolveSafePostAuthPath({ pathname: unsafe }),
      '/tasks',
      `Expected location object "${unsafe}" to fall back to /tasks`,
    );
  }
});

test('auth routes, guards, and landing pages route authenticated users to /tasks and hide deferred MVP options', () => {
  const appSource = readSrc('App.jsx');
  const protectedRouteSource = readSrc('components/auth/ProtectedRoute.jsx');
  const loginSource = readSrc('pages/auth/LoginPage.jsx');
  const registerSource = readSrc('pages/auth/RegisterPage.jsx');
  const verifySource = readSrc('pages/auth/VerifyEmailPage.jsx');
  const pendingGoogleSource = readSrc('pages/auth/GooglePendingSignupPage.jsx');

  assert.match(appSource, /<Route\s+element=\{<ProtectedRoute\s*\/>\}>/);
  assert.match(appSource, /<Route\s+index\s+element=\{<Navigate\s+to="\/tasks"\s+replace\s*\/>\}/);
  assert.match(appSource, /<Route\s+path="tasks"\s+element=\{<MyTasksPage\s*\/>\}/);

  assert.match(protectedRouteSource, /resolveSafePostAuthPath/);
  assert.match(protectedRouteSource, /<Navigate\s+to="\/login"\s+replace/);

  assert.equal(loginSource.includes('/dashboard'), false);
  assert.equal(loginSource.includes('/onboarding'), false);
  assert.match(loginSource, /to="\/forgot-password"/);
  assert.equal(loginSource.includes('GoogleAuthButton'), false);
  assert.match(loginSource, /resolveSafePostAuthPath/);
  assert.match(loginSource, /to="\/register"/);
  assert.match(loginSource, /to="\/verify-email"/);

  assert.equal(registerSource.includes('GoogleAuthButton'), false);

  assert.equal(verifySource.includes("'/dashboard'"), false);
  assert.equal(verifySource.includes('"/dashboard"'), false);
  assert.match(verifySource, /navigate\('\/tasks',\s*\{\s*replace:\s*true\s*\}\)/);

  assert.equal(pendingGoogleSource.includes("'/dashboard'"), false);
});

test('unavailable forgot-password, reset-password, and onboarding pages do not call nonexistent API endpoints', () => {
  const authServiceSource = readSrc('services/authService.js');
  const forgotSource = readSrc('pages/auth/ForgotPasswordPage.jsx');
  const resetSource = readSrc('pages/auth/ResetPasswordPage.jsx');
  const onboardingSource = readSrc('pages/auth/OnboardingPage.jsx');

  for (const deadEndpoint of [
    '/api/auth/forgot-password',
    '/api/auth/reset-password',
    '/api/auth/onboarding',
  ]) {
    assert.equal(
      authServiceSource.includes(deadEndpoint),
      false,
      `Did not expect dead endpoint ${deadEndpoint} in authService.js`,
    );
  }

  assert.equal(forgotSource.includes('requestPasswordReset'), false);
  assert.match(forgotSource, /to="\/login"/);

  assert.equal(resetSource.includes('resetPassword'), false);
  assert.match(resetSource, /to="\/login"/);

  assert.equal(onboardingSource.includes('submitOnboarding'), false);
  assert.match(onboardingSource, /to="\/tasks"/);
  assert.match(onboardingSource, /to="\/login"/);
});

test('navigation metadata, sidebar, and Dashboard display all core modules with accurate live vs Coming Soon status', () => {
  const sidebarSource = readSrc('layouts/Sidebar.jsx');
  const dashboardSource = readSrc('pages/DashboardPage.jsx');
  assert.equal(sidebarSource.includes('No live backend'), false);
  assert.match(sidebarSource, /st-sidebar__status/);

  const tasksMeta = getRouteMeta('/tasks');
  assert.equal(tasksMeta.badgeText, 'Solo Tasks Live');
  assert.equal(tasksMeta.isImplemented, true);
  assert.equal(tasksMeta.availabilityStatus, 'live');

  const dashboardMeta = getRouteMeta('/dashboard');
  assert.equal(dashboardMeta.badgeText, 'Solo Workspace Overview');
  assert.equal(dashboardMeta.availabilityStatus, 'live');

  const teamsMeta = getRouteMeta('/teams');
  assert.equal(teamsMeta.badgeText, 'Teams Live');
  assert.equal(teamsMeta.availabilityStatus, 'live');
  assert.equal(teamsMeta.isImplemented, true);

  for (const path of ['/projects', '/calendar', '/chat']) {
    const meta = getRouteMeta(path);
    assert.equal(meta.badgeText, 'Coming Soon');
    assert.equal(meta.availabilityStatus, 'coming_soon');
    assert.equal(meta.isImplemented, false);
  }

  const riskMeta = getRouteMeta('/deadline-risks');
  assert.equal(riskMeta.title, 'AI Deadline Risk');
  assert.equal(riskMeta.badgeText, 'Under Development');
  assert.equal(riskMeta.availabilityStatus, 'under_development');
  assert.equal(riskMeta.isImplemented, false);

  for (const planned of ALL_NAV_ITEMS.filter((item) => !item.isImplemented)) {
    assert.ok(
      planned.badgeText === 'Coming Soon' ||
        planned.badgeText === 'Under Development',
    );
  }

  assert.deepEqual(
    CORE_DASHBOARD_MODULES.map((item) => item.title),
    ['My Tasks', 'Teams', 'Projects', 'Calendar', 'Chat', 'AI Deadline Risk'],
  );

  assert.equal(dashboardSource.includes('illustrativeDashboardData'), false);
  assert.match(dashboardSource, /listSoloTasks/);
  assert.match(dashboardSource, /CORE_DASHBOARD_MODULES/);
});

test('Solo MVP surface hardening routes back links to /tasks, removes deferred promises, and gates preview fixtures', () => {
  const appSource = readSrc('App.jsx');
  const authLayoutSource = readSrc('layouts/AuthLayout.jsx');
  const placeholderSource = readSrc('pages/ModulePlaceholderPage.jsx');
  const loginSource = readSrc('pages/auth/LoginPage.jsx');
  const myTasksSource = readSrc('pages/MyTasksPage.jsx');
  const sidebarSource = readSrc('layouts/Sidebar.jsx');

  assert.equal(authLayoutSource.includes('to="/dashboard"'), false);
  assert.match(authLayoutSource, /to="\/tasks"/);
  assert.match(authLayoutSource, /Back to Solo Workspace/);
  assert.equal(authLayoutSource.includes('Google OpenID Connect'), false);

  assert.equal(placeholderSource.includes('to="/dashboard"'), false);
  assert.match(placeholderSource, /to="\/tasks"/);
  assert.match(placeholderSource, /Return to Solo Workspace/);
  assert.match(placeholderSource, /Coming Soon/);
  assert.match(placeholderSource, /Under Development/);

  assert.equal(loginSource.toLowerCase().includes('team tasks'), false);
  assert.equal(loginSource.toLowerCase().includes('deadline risk'), false);

  assert.match(myTasksSource, /isPreviewModulesEnabled/);
  assert.match(myTasksSource, /Solo Tasks \(Live\)/);
  assert.match(myTasksSource, /In Progress \(Live\)/);
  assert.match(myTasksSource, /Completed \(Live\)/);
  assert.match(myTasksSource, /workspaceMetrics\.solo\.completed/);
  assert.match(myTasksSource, /Overdue \(Live\)/);
  assert.match(
    myTasksSource,
    /previewModulesEnabled\s*\?\s*\(\s*<StatCard[\s\S]*?Pending Requests \(Preview\)/,
  );
  assert.match(
    myTasksSource,
    /previewModulesEnabled\s*\?\s*\(\s*<div className="st-tabs"[\s\S]*?Team & Project Tasks[\s\S]*?Requests & Approvals/,
  );
  assert.match(
    myTasksSource,
    /isPreviewTab\s*\?\s*\(\s*<section[\s\S]*?UI Preview Role Switcher/,
  );

  assert.equal(isPreviewModulesEnabled(), false);
  assert.equal(isPreviewModulesEnabled({}), false);
  assert.equal(
    isPreviewModulesEnabled({ VITE_ENABLE_PREVIEW_MODULES: 'false' }),
    false,
  );
  assert.equal(
    isPreviewModulesEnabled({ VITE_ENABLE_PREVIEW_MODULES: '1' }),
    false,
  );
  assert.equal(
    isPreviewModulesEnabled({ VITE_ENABLE_PREVIEW_MODULES: 'true' }),
    true,
  );

  assert.deepEqual(getVisibleNavigationGroups(), NAVIGATION_GROUPS);

  assert.match(sidebarSource, /getVisibleNavigationGroups/);
  assert.match(appSource, /<Route path="dashboard" element=\{<DashboardPage \/>\}/);
  assert.match(appSource, /previewModulesEnabled\s*\?\s*\(/);
  assert.match(appSource, /activePlaceholderItems\.map/);
});
