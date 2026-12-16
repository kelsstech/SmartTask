import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import {
  ProtectedRoute,
  PublicOnlyRoute,
} from './components/auth/ProtectedRoute.jsx';
import RouteLoadingFallback from './components/RouteLoadingFallback.jsx';
import { AuthProvider } from './contexts/AuthContext.jsx';
import AppLayout from './layouts/AppLayout.jsx';
import AuthLayout from './layouts/AuthLayout.jsx';
import ForgotPasswordPage from './pages/auth/ForgotPasswordPage.jsx';
import LoginPage from './pages/auth/LoginPage.jsx';
import OnboardingPage from './pages/auth/OnboardingPage.jsx';
import ResetPasswordPage from './pages/auth/ResetPasswordPage.jsx';
import ModulePlaceholderPage from './pages/ModulePlaceholderPage.jsx';
import NotFoundPage from './pages/NotFoundPage.jsx';
import { PLACEHOLDER_NAV_ITEMS } from './utils/navigationConfig.js';

const GooglePendingSignupPage = lazy(
  () => import('./pages/auth/GooglePendingSignupPage.jsx'),
);
const RegisterPage = lazy(() => import('./pages/auth/RegisterPage.jsx'));
const VerifyEmailPage = lazy(() => import('./pages/auth/VerifyEmailPage.jsx'));
const PreviewWorkspaceLayout = lazy(
  () => import('./layouts/PreviewWorkspaceLayout.jsx'),
);
const DashboardPage = lazy(() => import('./pages/DashboardPage.jsx'));
const SettingsPage = lazy(() => import('./pages/SettingsPage.jsx'));
const MyTasksPage = lazy(() => import('./pages/MyTasksPage.jsx'));
const ProjectsPage = lazy(() => import('./pages/ProjectsPage.jsx'));
const TeamsPage = lazy(() => import('./pages/TeamsPage.jsx'));
const TeamDetailPage = lazy(() => import('./pages/TeamDetailPage.jsx'));
const TeamInvitationRespondPage = lazy(
  () => import('./pages/TeamInvitationRespondPage.jsx'),
);

function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route element={<AuthLayout />}>
          <Route element={<PublicOnlyRoute />}>
            <Route path="login" element={<LoginPage />} />
            <Route path="register" element={<RegisterPage />} />
            <Route path="forgot-password" element={<ForgotPasswordPage />} />
            <Route path="reset-password" element={<ResetPasswordPage />} />
          </Route>
          <Route path="verify-email" element={<VerifyEmailPage />} />
          <Route path="onboarding" element={<OnboardingPage />} />
          <Route
            path="google-pending-signup"
            element={<GooglePendingSignupPage />}
          />
        </Route>

        <Route element={<ProtectedRoute />}>
          <Route path="/" element={<AppLayout />}>
            <Route index element={<Navigate to="/tasks" replace />} />
            <Route path="dashboard" element={<DashboardPage />} />
            <Route
              path="settings"
              element={
                <Suspense
                  fallback={<RouteLoadingFallback message="Loading Settings..." />}
                >
                  <SettingsPage />
                </Suspense>
              }
            />
            <Route element={<PreviewWorkspaceLayout />}>
              <Route path="tasks" element={<MyTasksPage />} />
            </Route>
            <Route
              path="projects"
              element={
                <Suspense
                  fallback={
                    <RouteLoadingFallback message="Loading Projects..." />
                  }
                >
                  <ProjectsPage />
                </Suspense>
              }
            />
            <Route
              path="teams"
              element={
                <Suspense
                  fallback={
                    <RouteLoadingFallback message="Loading Teams..." />
                  }
                >
                  <TeamsPage />
                </Suspense>
              }
            />
            <Route
              path="teams/:teamId"
              element={
                <Suspense
                  fallback={
                    <RouteLoadingFallback message="Loading Team..." />
                  }
                >
                  <TeamDetailPage />
                </Suspense>
              }
            />
            <Route
              path="team-invitations/respond"
              element={<TeamInvitationRespondPage />}
            />
            {PLACEHOLDER_NAV_ITEMS.filter((item) => item.path !== '/settings').map((item) => (
              <Route
                key={item.id}
                path={item.path.replace(/^\//, '')}
                element={<ModulePlaceholderPage module={item} />}
              />
            ))}
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Route>
      </Routes>
    </AuthProvider>
  );
}

export default App;
