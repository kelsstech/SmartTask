import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  Link,
  MemoryRouter,
  Route,
  Routes,
  useLocation,
} from 'react-router';

import TeamInvitationRespondPage from '../src/pages/TeamInvitationRespondPage.jsx';
import LoginPage from '../src/pages/auth/LoginPage.jsx';
import {
  ProtectedRoute,
  PublicOnlyRoute,
} from '../src/components/auth/ProtectedRoute.jsx';
import { AuthContext } from '../src/contexts/authContext.js';
import * as teamService from '../src/services/teamService.js';

vi.mock('../src/services/teamService.js', () => ({
  createTeam: vi.fn(),
  listTeams: vi.fn(),
  getTeam: vi.fn(),
  updateTeam: vi.fn(),
  archiveTeam: vi.fn(),
  listTeamMembers: vi.fn(),
  appointInitialTeamLeader: vi.fn(),
  changeTeamMemberRole: vi.fn(),
  removeTeamMember: vi.fn(),
  leaveTeam: vi.fn(),
  listPendingInvitations: vi.fn(),
  issueTeamInvitation: vi.fn(),
  listTeamInvitations: vi.fn(),
  revokeTeamInvitation: vi.fn(),
  acceptTeamInvitation: vi.fn(),
  declineTeamInvitation: vi.fn(),
  listTeamActivity: vi.fn(),
}));

const VERIFIED_USER = {
  id: 1,
  username: 'invitee_one',
  displayName: 'Invitee One',
  email: 'invitee@example.test',
  timezone: 'UTC',
  accountRole: 'standard_user',
};

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderRespondPage({
  initialPath = '/team-invitations/respond',
  user = VERIFIED_USER,
  refreshSession = vi.fn(),
  extraLinks = null,
} = {}) {
  const authValue = {
    authStatus: 'authenticated',
    user,
    needsOnboarding: false,
    authError: '',
    refreshSession,
    confirmSession: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
  };

  return render(
    <AuthContext.Provider value={authValue}>
      <MemoryRouter initialEntries={[initialPath]}>
        {extraLinks}
        <Routes>
          <Route
            path="/team-invitations/respond"
            element={<TeamInvitationRespondPage />}
          />
          <Route path="/teams" element={<div>Teams Directory</div>} />
          <Route path="/teams/:teamId" element={<div>Team Workspace</div>} />
          <Route path="/tasks" element={<div>My Tasks Workspace</div>} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>,
  );
}

function ProtectedLocationProbe() {
  const location = useLocation();
  return (
    <>
      <div data-testid="current-route">
        {location.pathname}
        {location.search}
      </div>
      <div data-testid="respond-page-surface">
        <TeamInvitationRespondPage />
      </div>
    </>
  );
}

function AuthRedirectHarness({ initialEntries }) {
  const [authState, setAuthState] = useState({
    authStatus: 'unauthenticated',
    user: null,
  });

  const authValue = {
    authStatus: authState.authStatus,
    user: authState.user,
    needsOnboarding: false,
    authError: '',
    refreshSession: vi.fn(),
    confirmSession: vi.fn(),
    login: vi.fn(async () => {
      setAuthState({
        authStatus: 'authenticated',
        user: VERIFIED_USER,
      });
      return { ok: true };
    }),
    logout: vi.fn(),
  };

  return (
    <AuthContext.Provider value={authValue}>
      <MemoryRouter initialEntries={initialEntries}>
        <Routes>
          <Route element={<PublicOnlyRoute />}>
            <Route path="/login" element={<LoginPage />} />
          </Route>
          <Route element={<ProtectedRoute />}>
            <Route
              path="/team-invitations/respond"
              element={<ProtectedLocationProbe />}
            />
          </Route>
          <Route path="/tasks" element={<div>My Tasks Fallback</div>} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>
  );
}

describe('TeamInvitationRespondPage DOM & Keyboard Accessibility', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('1. defaults to manual-entry mode when URL token is missing and blocks empty-token submissions', async () => {
    const user = userEvent.setup();

    renderRespondPage({ initialPath: '/team-invitations/respond' });

    expect(
      screen.getByRole('heading', { name: 'Enter Invitation Token' }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Use token from invitation link' }),
    ).toBeNull();

    const tokenInput = screen.getByLabelText(/Invitation Token/i);
    expect(tokenInput.getAttribute('aria-required')).toBe('true');
    expect(tokenInput.getAttribute('aria-invalid')).toBeNull();
    expect(tokenInput.getAttribute('aria-describedby')).toBe(
      'team-invitation-token-hint',
    );
    expect(
      document.getElementById('team-invitation-token-hint')?.textContent,
    ).toMatch(/Paste the raw token/i);

    await user.click(screen.getByRole('button', { name: 'Accept Invitation' }));
    expect(teamService.acceptTeamInvitation).not.toHaveBeenCalled();
    expect(teamService.declineTeamInvitation).not.toHaveBeenCalled();

    expect(tokenInput.getAttribute('aria-invalid')).toBe('true');
    expect(tokenInput.getAttribute('aria-describedby')).toBe(
      'team-invitation-token-error',
    );
    const errorEl = document.getElementById('team-invitation-token-error');
    expect(errorEl?.getAttribute('role')).toBe('alert');
    expect(errorEl?.textContent).toMatch(/Enter the invitation token/i);

    // Typing clears validation error and restores hint association
    await user.type(tokenInput, 'TypedToken_001');
    expect(tokenInput.getAttribute('aria-invalid')).toBeNull();
    expect(tokenInput.getAttribute('aria-describedby')).toBe(
      'team-invitation-token-hint',
    );

    await user.clear(tokenInput);
    await user.type(tokenInput, '   ');
    await user.click(screen.getByRole('button', { name: 'Decline Invitation' }));
    expect(teamService.declineTeamInvitation).not.toHaveBeenCalled();
    expect(tokenInput.getAttribute('aria-invalid')).toBe('true');
  });

  it('2. keeps URL tokens hidden from text and inputs, supports mode switching, and transfers focus cleanly', async () => {
    const user = userEvent.setup();
    const urlToken = 'UrlSecretToken_ABC123';

    const { container } = renderRespondPage({
      initialPath: `/team-invitations/respond?token=${urlToken}`,
    });

    expect(
      screen.getByRole('heading', { name: 'Invitation Link Detected' }),
    ).toBeTruthy();
    const notice = screen
      .getByText(/An invitation token was loaded securely/i)
      .closest('[role="status"]');
    expect(notice).toBeTruthy();

    expect(screen.queryByLabelText(/Invitation Token/i)).toBeNull();
    expect(container.textContent.includes(urlToken)).toBe(false);

    const switchToManualBtn = screen.getByRole('button', {
      name: 'Enter a different token manually',
    });
    await user.click(switchToManualBtn);

    const tokenInput = screen.getByLabelText(/Invitation Token/i);
    expect(tokenInput.value).toBe('');
    expect(document.activeElement).toBe(tokenInput);
    expect(container.textContent.includes(urlToken)).toBe(false);

    const useLinkBtn = screen.getByRole('button', {
      name: 'Use token from invitation link',
    });
    await user.click(useLinkBtn);

    expect(
      screen.getByRole('heading', { name: 'Invitation Link Detected' }),
    ).toBeTruthy();
    const restoredSwitchBtn = screen.getByRole('button', {
      name: 'Enter a different token manually',
    });
    expect(document.activeElement).toBe(restoredSwitchBtn);
    expect(container.textContent.includes(urlToken)).toBe(false);
  });

  it('3. resets manual mode when navigating to a different URL token and tests same-token route re-entry', async () => {
    const user = userEvent.setup();
    const firstToken = 'AlphaUrlToken_111';
    const secondToken = 'BetaUrlToken_222';

    teamService.acceptTeamInvitation.mockResolvedValue({
      ok: true,
      data: {
        ok: true,
        invitation: {
          id: 12,
          teamId: 20,
          teamName: 'Beta Team',
          proposedRole: 'team_member',
          status: 'accepted',
        },
        membership: { id: 88, teamRole: 'team_member', status: 'active' },
      },
    });

    const firstRender = renderRespondPage({
      initialPath: `/team-invitations/respond?token=${firstToken}`,
      extraLinks: (
        <>
          <Link to={`/team-invitations/respond?token=${secondToken}`}>
            Switch Token Link
          </Link>
          <Link to="/team-invitations/respond">Clear Token Link</Link>
          <Link to={`/team-invitations/respond?token=${firstToken}`}>
            Return First Token Link
          </Link>
        </>
      ),
    });

    await user.click(
      screen.getByRole('button', { name: 'Enter a different token manually' }),
    );
    expect(screen.getByLabelText(/Invitation Token/i)).toBeTruthy();

    // Navigating to a different ?token= must reset back to URL-token mode
    await user.click(screen.getByRole('link', { name: 'Switch Token Link' }));
    expect(
      screen.getByRole('heading', { name: 'Invitation Link Detected' }),
    ).toBeTruthy();
    expect(screen.queryByLabelText(/Invitation Token/i)).toBeNull();

    // Same-token re-entry: ?token=Alpha -> manual -> no token -> ?token=Alpha
    await user.click(
      screen.getByRole('link', { name: 'Return First Token Link' }),
    );
    expect(
      screen.getByRole('heading', { name: 'Invitation Link Detected' }),
    ).toBeTruthy();
    await user.click(
      screen.getByRole('button', { name: 'Enter a different token manually' }),
    );
    await user.click(screen.getByRole('link', { name: 'Clear Token Link' }));
    expect(
      screen.getByRole('heading', { name: 'Enter Invitation Token' }),
    ).toBeTruthy();
    expect(screen.getByLabelText(/Invitation Token/i).value).toBe('');

    await user.click(
      screen.getByRole('link', { name: 'Return First Token Link' }),
    );
    expect(
      screen.getByRole('heading', { name: 'Invitation Link Detected' }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('heading', { name: 'Enter Invitation Token' }),
    ).toBeNull();
    expect(screen.queryByLabelText(/Invitation Token/i)).toBeNull();
    expect(firstRender.container.textContent.includes(firstToken)).toBe(false);
    expect(firstRender.container.textContent.includes(secondToken)).toBe(false);

    await user.click(
      screen.getByRole('button', { name: 'Enter a different token manually' }),
    );
    expect(screen.getByLabelText(/Invitation Token/i).value).toBe('');
    expect(firstRender.container.textContent.includes(firstToken)).toBe(false);

    firstRender.unmount();

    // Fresh URL-token navigation with ?token=secondToken accepts using secondToken
    renderRespondPage({
      initialPath: `/team-invitations/respond?token=${secondToken}`,
    });
    await user.click(screen.getByRole('button', { name: 'Accept Invitation' }));
    expect(teamService.acceptTeamInvitation).toHaveBeenCalledWith(secondToken);
  });

  it('4. handles Accept and Decline pending states, disables controls, prevents duplicates, and shows outcome navigation links', async () => {
    const user = userEvent.setup();
    const deferredAccept = createDeferred();
    const acceptToken = 'AcceptToken_AAA111';
    teamService.acceptTeamInvitation.mockReturnValueOnce(deferredAccept.promise);

    const acceptRender = renderRespondPage({
      initialPath: `/team-invitations/respond?token=${acceptToken}`,
    });

    const acceptBtn = screen.getByRole('button', { name: 'Accept Invitation' });
    await user.click(acceptBtn);

    const acceptingBtn = screen.getByRole('button', {
      name: 'Accepting Invitation...',
    });
    const declineBtn = screen.getByRole('button', { name: 'Decline Invitation' });
    const switchBtn = screen.getByRole('button', {
      name: 'Enter a different token manually',
    });

    expect(acceptingBtn.disabled).toBe(true);
    expect(acceptingBtn.getAttribute('aria-busy')).toBe('true');
    expect(declineBtn.disabled).toBe(true);
    expect(switchBtn.disabled).toBe(true);

    // Attempted duplicate interactions while pending do not dispatch extra calls
    await user.click(declineBtn);
    await user.click(acceptingBtn);
    expect(teamService.acceptTeamInvitation).toHaveBeenCalledTimes(1);
    expect(teamService.acceptTeamInvitation).toHaveBeenCalledWith(acceptToken);
    expect(teamService.declineTeamInvitation).not.toHaveBeenCalled();

    deferredAccept.resolve({
      ok: true,
      data: {
        ok: true,
        invitation: {
          id: 50,
          teamId: 12,
          teamName: 'Alpha Team',
          proposedRole: 'team_member',
          status: 'accepted',
        },
        membership: { id: 99, teamRole: 'team_member', status: 'active' },
      },
    });

    expect(
      await screen.findByRole('heading', { name: 'Invitation Accepted' }),
    ).toBeTruthy();
    const acceptedAlert = screen
      .getByText('Membership Activated')
      .closest('[role="status"]');
    expect(acceptedAlert).toBeTruthy();
    expect(acceptedAlert.textContent).toMatch(/Alpha Team/);
    expect(acceptedAlert.textContent).toMatch(/Team Member/);
    expect(
      screen.getByRole('link', { name: 'Open Team Workspace' }).getAttribute('href'),
    ).toBe('/teams/12');
    expect(
      screen.getByRole('link', { name: 'Back to Teams' }).getAttribute('href'),
    ).toBe('/teams');
    expect(
      screen.getByRole('link', { name: 'Go to My Tasks' }).getAttribute('href'),
    ).toBe('/tasks');

    acceptRender.unmount();

    // Decline flow
    const deferredDecline = createDeferred();
    const declineToken = 'DeclineToken_BBB222';
    teamService.declineTeamInvitation.mockReturnValueOnce(
      deferredDecline.promise,
    );

    renderRespondPage({
      initialPath: `/team-invitations/respond?token=${declineToken}`,
    });

    await user.click(screen.getByRole('button', { name: 'Decline Invitation' }));

    const decliningBtn = screen.getByRole('button', {
      name: 'Declining Invitation...',
    });
    expect(decliningBtn.disabled).toBe(true);
    expect(decliningBtn.getAttribute('aria-busy')).toBe('true');
    expect(
      screen.getByRole('button', { name: 'Accept Invitation' }).disabled,
    ).toBe(true);
    expect(
      screen.getByRole('button', { name: 'Enter a different token manually' })
        .disabled,
    ).toBe(true);
    expect(teamService.declineTeamInvitation).toHaveBeenCalledTimes(1);
    expect(teamService.declineTeamInvitation).toHaveBeenCalledWith(declineToken);

    deferredDecline.resolve({
      ok: true,
      data: {
        ok: true,
        invitation: {
          id: 51,
          teamId: 12,
          teamName: 'Alpha Team',
          status: 'declined',
        },
      },
    });

    expect(
      await screen.findByRole('heading', { name: 'Invitation Declined' }),
    ).toBeTruthy();
    const declinedAlert = screen
      .getByText(/You declined the invitation to/i)
      .closest('[role="status"]');
    expect(declinedAlert).toBeTruthy();
    expect(declinedAlert.textContent).toMatch(/Alpha Team/);
    expect(
      screen.queryByRole('link', { name: 'Open Team Workspace' }),
    ).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Back to Teams' }).getAttribute('href'),
    ).toBe('/teams');
    expect(
      screen.getByRole('link', { name: 'Go to My Tasks' }).getAttribute('href'),
    ).toBe('/tasks');
  });

  it('5. maps API errors cleanly, refreshes session on 401, and replaces an expired URL token manually without exposing tokens', async () => {
    const user = userEvent.setup();
    const expiredUrlToken = 'ExpiredUrlToken_000';
    const replacementManualToken = 'FreshManualToken_777';
    const refreshSession = vi.fn();

    teamService.acceptTeamInvitation
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        code: 'INVALID_INVITATION_TOKEN',
        message: 'Malformed token.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Session expired.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        code: 'EMAIL_VERIFICATION_REQUIRED',
        message: 'Verify your email first.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        code: 'INVITATION_NOT_FOUND',
        message: 'Not found for this account.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        code: 'INVITATION_NOT_PENDING',
        message: 'Invitation already revoked.',
      })
      .mockResolvedValueOnce({
        ok: false,
        unavailable: true,
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Service down.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 410,
        code: 'INVITATION_EXPIRED',
        message: 'This invitation has expired.',
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          ok: true,
          invitation: {
            id: 77,
            teamId: 19,
            teamName: 'Core QA',
            proposedRole: 'team_member',
            status: 'accepted',
          },
          membership: { id: 91, teamRole: 'team_member', status: 'active' },
        },
      });

    const { container } = renderRespondPage({
      initialPath: `/team-invitations/respond?token=${expiredUrlToken}`,
      refreshSession,
    });

    const acceptBtn = screen.getByRole('button', { name: 'Accept Invitation' });

    // 400 Invalid Token -> role="alert"
    await user.click(acceptBtn);
    expect(
      (await screen.findByText('Invalid Invitation Token')).closest('[role="alert"]'),
    ).toBeTruthy();

    // 401 Unauthenticated -> triggers refreshSession()
    await user.click(acceptBtn);
    expect(await screen.findByText('Authentication Required')).toBeTruthy();
    expect(refreshSession).toHaveBeenCalledTimes(1);

    // 403 Email verification required
    await user.click(acceptBtn);
    expect(await screen.findByText('Email Verification Required')).toBeTruthy();

    // 404 Not found -> role="alert"
    await user.click(acceptBtn);
    expect(
      (await screen.findByText('Invitation Not Found')).closest('[role="alert"]'),
    ).toBeTruthy();

    // 409 Non-pending
    await user.click(acceptBtn);
    expect(await screen.findByText('Invitation Already Handled')).toBeTruthy();

    // 503 Unavailable
    await user.click(acceptBtn);
    expect(
      await screen.findByText('Team Invitation Service Unavailable'),
    ).toBeTruthy();

    // 410 Expired URL token -> switch to manual mode and accept with replacement token
    await user.click(acceptBtn);
    expect(await screen.findByText('Invitation Expired')).toBeTruthy();

    await user.click(
      screen.getByRole('button', { name: 'Enter a different token manually' }),
    );
    const manualInput = screen.getByLabelText(/Invitation Token/i);
    expect(document.activeElement).toBe(manualInput);
    expect(screen.queryByText('Invitation Expired')).toBeNull();
    expect(container.textContent.includes(expiredUrlToken)).toBe(false);

    await user.type(manualInput, replacementManualToken);
    await user.click(screen.getByRole('button', { name: 'Accept Invitation' }));

    expect(
      await screen.findByRole('heading', { name: 'Invitation Accepted' }),
    ).toBeTruthy();
    expect(teamService.acceptTeamInvitation).toHaveBeenLastCalledWith(
      replacementManualToken,
    );
    expect(container.textContent.includes(expiredUrlToken)).toBe(false);
    expect(container.textContent.includes(replacementManualToken)).toBe(false);
  });

  it('6. backend contract: displays Team Leader role when backend invitation returns proposedRole: "team_leader"', async () => {
    const user = userEvent.setup();
    const leaderToken = 'LeaderInviteToken_888';

    // Exact shape returned by backend serializeInvitation() + serializeAppointedMembership()
    teamService.acceptTeamInvitation.mockResolvedValueOnce({
      ok: true,
      data: {
        ok: true,
        invitation: {
          id: 300,
          teamId: 12,
          teamName: 'Product QA',
          proposedRole: 'team_leader',
          status: 'accepted',
        },
        membership: {
          id: 99,
          teamId: 12,
          userId: 1,
          teamRole: 'team_leader',
          status: 'active',
          isOwner: false,
          isTeamLeader: true,
        },
      },
    });

    renderRespondPage({
      initialPath: `/team-invitations/respond?token=${leaderToken}`,
    });

    await user.click(screen.getByRole('button', { name: 'Accept Invitation' }));

    const activatedAlert = (
      await screen.findByText('Membership Activated')
    ).closest('[role="status"]');
    expect(activatedAlert).toBeTruthy();
    expect(activatedAlert.textContent).toMatch(/Product QA/);
    // Known defect in TeamInvitationRespondPage.jsx:139 (reads proposedTeamRole instead of proposedRole)
    expect(activatedAlert.textContent).toMatch(/Team Leader/);
  });

  it('7. ProtectedRoute redirects unauthenticated invitation links to /login and restores the full ?token= URL after login', async () => {
    const user = userEvent.setup();
    const redirectToken = 'RedirectToken_555';

    teamService.acceptTeamInvitation.mockResolvedValueOnce({
      ok: true,
      data: {
        ok: true,
        invitation: {
          id: 88,
          teamId: 33,
          teamName: 'Growth Ops',
          proposedRole: 'team_member',
          status: 'accepted',
        },
        membership: { id: 70, teamRole: 'team_member', status: 'active' },
      },
    });

    render(
      <AuthRedirectHarness
        initialEntries={[`/team-invitations/respond?token=${redirectToken}`]}
      />,
    );

    expect(
      await screen.findByRole('heading', { name: 'Welcome Back' }),
    ).toBeTruthy();

    await user.type(
      screen.getByLabelText(/Email address or username/i),
      'invitee@example.test',
    );
    await user.type(screen.getByLabelText(/^Password/i), 'ValidPassword123!');
    await user.click(screen.getByRole('button', { name: 'Sign In' }));

    await waitFor(() => {
      expect(screen.getByTestId('current-route').textContent).toBe(
        `/team-invitations/respond?token=${redirectToken}`,
      );
    });
    expect(
      screen.getByRole('heading', { name: 'Invitation Link Detected' }),
    ).toBeTruthy();

    const respondSurface = screen.getByTestId('respond-page-surface');
    expect(respondSurface.textContent.includes(redirectToken)).toBe(false);
    for (const control of respondSurface.querySelectorAll('input, textarea, select')) {
      expect(control.value.includes(redirectToken)).toBe(false);
    }
    for (const el of respondSurface.querySelectorAll(
      '[aria-label], [aria-description], [placeholder], [title], [aria-labelledby], [aria-describedby], label',
    )) {
      expect((el.getAttribute('aria-label') || '').includes(redirectToken)).toBe(false);
      expect((el.getAttribute('aria-description') || '').includes(redirectToken)).toBe(false);
      expect((el.getAttribute('placeholder') || '').includes(redirectToken)).toBe(false);
      expect((el.getAttribute('title') || '').includes(redirectToken)).toBe(false);
      for (const refAttr of ['aria-labelledby', 'aria-describedby']) {
        const refIds = (el.getAttribute(refAttr) || '').split(/\s+/).filter(Boolean);
        for (const refId of refIds) {
          const refText = document.getElementById(refId)?.textContent || '';
          expect(refText.includes(redirectToken)).toBe(false);
        }
      }
    }

    await user.click(screen.getByRole('button', { name: 'Accept Invitation' }));
    expect(teamService.acceptTeamInvitation).toHaveBeenCalledWith(redirectToken);
    expect(
      await screen.findByRole('heading', { name: 'Invitation Accepted' }),
    ).toBeTruthy();
    expect(respondSurface.textContent.includes(redirectToken)).toBe(false);
  });
});
