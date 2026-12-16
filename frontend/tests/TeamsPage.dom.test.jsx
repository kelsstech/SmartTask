import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';

import TeamsPage from '../src/pages/TeamsPage.jsx';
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

const SAMPLE_USER = {
  id: 1,
  username: 'member_one',
  displayName: 'Member One',
  email: 'member1@example.test',
  timezone: 'Asia/Manila',
  accountRole: 'standard_user',
};

const OWNER_TEAM = {
  id: 10,
  name: 'Core Engineering',
  slug: 'core-engineering',
  ownerUserId: 1,
  timezone: 'UTC',
  status: 'active',
  membership: {
    id: 50,
    teamRole: 'team_member',
    status: 'active',
    isOwner: true,
    isTeamLeader: false,
    joinedAt: '2026-12-10T00:00:00.000Z',
  },
};

const LEADER_TEAM = {
  id: 11,
  name: 'Design Ops',
  slug: 'design-ops',
  ownerUserId: 9,
  timezone: 'Asia/Manila',
  status: 'active',
  membership: {
    id: 51,
    teamRole: 'team_leader',
    status: 'active',
    isOwner: false,
    isTeamLeader: true,
    joinedAt: '2026-12-11T00:00:00.000Z',
  },
};

const INVITATION_WITHOUT_TOKEN = {
  id: 300,
  teamId: 12,
  teamName: 'Product QA',
  proposedRole: 'team_leader',
  status: 'pending',
  expiresAt: '2026-12-22T00:00:00.000Z',
};

const AUTHORIZED_RAW_TOKEN = 'OpaqueAuthorizedToken_XYZ789';

const INVITATION_WITH_TOKEN = {
  id: 301,
  teamId: 13,
  teamName: 'Security Guild',
  proposedRole: 'team_member',
  status: 'pending',
  expiresAt: '2026-12-23T00:00:00.000Z',
  rawToken: AUTHORIZED_RAW_TOKEN,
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

function renderTeamsPage({
  user = SAMPLE_USER,
  refreshSession = vi.fn(),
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
      <MemoryRouter initialEntries={['/teams']}>
        <Routes>
          <Route path="/teams" element={<TeamsPage />} />
          <Route path="/teams/:teamId" element={<div>Team Detail Route</div>} />
          <Route
            path="/team-invitations/respond"
            element={<div>Respond Route</div>}
          />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>,
  );
}

describe('TeamsPage DOM & Keyboard Accessibility', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('A. announces loading states, renders teams and role badges, and gates invitation respond links by rawToken', async () => {
    const deferredTeams = createDeferred();
    const deferredInvitations = createDeferred();
    teamService.listTeams.mockReturnValueOnce(deferredTeams.promise);
    teamService.listPendingInvitations.mockReturnValueOnce(
      deferredInvitations.promise,
    );

    const { container } = renderTeamsPage();

    const refreshBtn = screen.getByRole('button', { name: 'Refreshing...' });
    expect(refreshBtn.disabled).toBe(true);

    const teamsStatus = screen
      .getByText('Loading your teams...')
      .closest('[role="status"]');
    expect(teamsStatus).toBeTruthy();
    expect(teamsStatus.getAttribute('aria-live')).toBe('polite');

    const invitesStatus = screen
      .getByText('Checking pending invitations...')
      .closest('[role="status"]');
    expect(invitesStatus).toBeTruthy();

    deferredTeams.resolve({
      ok: true,
      data: { teams: [OWNER_TEAM, LEADER_TEAM] },
    });
    deferredInvitations.resolve({
      ok: true,
      data: {
        invitations: [INVITATION_WITHOUT_TOKEN, INVITATION_WITH_TOKEN],
      },
    });

    const ownerLink = await screen.findByRole('link', {
      name: 'Core Engineering',
    });
    expect(ownerLink.getAttribute('href')).toBe('/teams/10');
    expect(screen.getByRole('button', { name: 'Refresh' }).disabled).toBe(false);
    expect(screen.getByText('2 Teams')).toBeTruthy();
    expect(screen.getByText('2 Pending')).toBeTruthy();

    const ownerCard = ownerLink.closest('li');
    expect(within(ownerCard).getByText('Team Owner')).toBeTruthy();
    expect(within(ownerCard).getByText('Team Member')).toBeTruthy();
    expect(within(ownerCard).getByText('Active')).toBeTruthy();
    expect(
      within(ownerCard).getByText(/Team Owner governance active/i),
    ).toBeTruthy();
    expect(
      within(ownerCard).getByRole('link', { name: 'Open Team' }).getAttribute('href'),
    ).toBe('/teams/10');

    const leaderLink = screen.getByRole('link', { name: 'Design Ops' });
    expect(leaderLink.getAttribute('href')).toBe('/teams/11');
    const leaderCard = leaderLink.closest('li');
    expect(within(leaderCard).getByText('Team Leader')).toBeTruthy();
    expect(
      within(leaderCard).queryByText(/Team Owner governance active/i),
    ).toBeNull();
    expect(
      within(leaderCard).getByRole('link', { name: 'Open Team' }).getAttribute('href'),
    ).toBe('/teams/11');

    // Invitation without rawToken must not fabricate a Respond link
    const qaInviteRow = screen.getByText('Product QA').closest('li');
    expect(within(qaInviteRow).getByText('Team Leader')).toBeTruthy();
    expect(
      within(qaInviteRow).getByText(/Use the invitation link sent to your email/i),
    ).toBeTruthy();
    expect(
      within(qaInviteRow).queryByRole('link', { name: 'Respond to Invitation' }),
    ).toBeNull();

    // Invitation with rawToken renders explicit link without exposing token in text
    const guildInviteRow = screen.getByText('Security Guild').closest('li');
    const respondLink = within(guildInviteRow).getByRole('link', {
      name: 'Respond to Invitation',
    });
    expect(respondLink.getAttribute('href')).toBe(
      `/team-invitations/respond?token=${encodeURIComponent(AUTHORIZED_RAW_TOKEN)}`,
    );
    expect(container.textContent.includes(AUTHORIZED_RAW_TOKEN)).toBe(false);
  });

  it('B. renders empty states and triggers refreshSession() on 401 responses', async () => {
    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [] },
    });
    teamService.listPendingInvitations.mockResolvedValueOnce({
      ok: true,
      data: { invitations: [] },
    });

    const firstRender = renderTeamsPage();

    expect(
      await screen.findByRole('heading', { name: 'No teams yet' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('heading', { name: 'No pending invitations' }),
    ).toBeTruthy();
    expect(screen.getByText('0 Teams')).toBeTruthy();
    expect(screen.getByText('0 Pending')).toBeTruthy();

    firstRender.unmount();

    const refreshSession = vi.fn();
    teamService.listTeams.mockResolvedValueOnce({
      ok: false,
      unavailable: false,
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Session expired.',
    });
    teamService.listPendingInvitations.mockResolvedValueOnce({
      ok: true,
      data: { invitations: [] },
    });

    renderTeamsPage({ refreshSession });

    expect(await screen.findByText('Unable to Load Teams')).toBeTruthy();
    expect(refreshSession).toHaveBeenCalledTimes(1);
  });

  it('C. renders team and invitation error alerts with correct roles and supports independent retries', async () => {
    const user = userEvent.setup();

    // 1. Service-unavailable teams error uses role="status" (variant blue) and recovers on retry
    teamService.listTeams
      .mockResolvedValueOnce({
        ok: false,
        unavailable: true,
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Teams service temporarily down.',
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teams: [OWNER_TEAM] },
      })
      .mockResolvedValueOnce({
        ok: false,
        unavailable: false,
        status: 403,
        code: 'EMAIL_VERIFICATION_REQUIRED',
        message: 'Verify your email first.',
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teams: [OWNER_TEAM] },
      });

    teamService.listPendingInvitations
      .mockResolvedValueOnce({
        ok: true,
        data: { invitations: [] },
      })
      .mockResolvedValueOnce({
        ok: false,
        unavailable: false,
        status: 403,
        code: 'EMAIL_VERIFICATION_REQUIRED',
        message: 'Verify email to view pending invitations.',
      })
      .mockResolvedValueOnce({
        ok: false,
        unavailable: false,
        status: 403,
        code: 'EMAIL_VERIFICATION_REQUIRED',
        message: 'Verify email to view pending invitations.',
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { invitations: [INVITATION_WITHOUT_TOKEN] },
      });

    renderTeamsPage();

    const unavailableTitle = await screen.findByText('Unable to Load Teams');
    const unavailableAlert = unavailableTitle.closest('[role="status"]');
    expect(unavailableAlert).toBeTruthy();
    expect(unavailableAlert.textContent).toMatch(/Teams service temporarily down/i);

    await user.click(
      screen.getByRole('button', { name: 'Retry Loading Teams' }),
    );

    expect(
      await screen.findByRole('link', { name: 'Core Engineering' }),
    ).toBeTruthy();
    const invNoticeTitle = screen.getByText('Pending Invitations Notice');
    expect(invNoticeTitle.closest('[role="status"]')).toBeTruthy();
    expect(
      screen.getByText('Verify email to view pending invitations.'),
    ).toBeTruthy();

    // Trigger team 403 error (non-unavailable -> role="alert") via Refresh, then recover invitations via Retry
    await user.click(screen.getByRole('button', { name: 'Refresh' }));

    const forbiddenTitle = await screen.findByText('Unable to Load Teams');
    expect(forbiddenTitle.closest('[role="alert"]')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(
      await screen.findByRole('link', { name: 'Core Engineering' }),
    ).toBeTruthy();
    expect(await screen.findByText('Product QA')).toBeTruthy();
  });

  it('D. validates Create Team inputs with aria-required, aria-invalid, dynamic aria-describedby, and 409 SLUG_TAKEN feedback', async () => {
    const user = userEvent.setup();
    teamService.listTeams.mockResolvedValue({
      ok: true,
      data: { teams: [] },
    });
    teamService.listPendingInvitations.mockResolvedValue({
      ok: true,
      data: { invitations: [] },
    });
    teamService.createTeam.mockResolvedValueOnce({
      ok: false,
      unavailable: false,
      status: 409,
      code: 'SLUG_TAKEN',
      message: 'A team with this slug already exists.',
    });

    renderTeamsPage();

    await screen.findByRole('heading', { name: 'No teams yet' });

    const nameInput = screen.getByLabelText(/Team Name/i);
    const slugInput = screen.getByLabelText(/Custom Slug/i);
    const timezoneInput = screen.getByLabelText(/Team Timezone/i);

    expect(nameInput.getAttribute('aria-required')).toBe('true');
    expect(slugInput.getAttribute('aria-required')).toBeNull();
    expect(timezoneInput.getAttribute('aria-required')).toBeNull();
    expect(timezoneInput.value).toBe('Asia/Manila');

    expect(nameInput.getAttribute('aria-describedby')).toBe(
      'create-team-name-hint',
    );
    expect(slugInput.getAttribute('aria-describedby')).toBe(
      'create-team-slug-hint',
    );
    expect(timezoneInput.getAttribute('aria-describedby')).toBe(
      'create-team-timezone-hint',
    );
    expect(document.getElementById('create-team-name-hint')).toBeTruthy();
    expect(document.getElementById('create-team-slug-hint')).toBeTruthy();
    expect(document.getElementById('create-team-timezone-hint')).toBeTruthy();

    expect(nameInput.getAttribute('aria-invalid')).toBe('false');
    expect(slugInput.getAttribute('aria-invalid')).toBe('false');
    expect(timezoneInput.getAttribute('aria-invalid')).toBe('false');

    await user.type(slugInput, 'Bad Slug!');
    await user.clear(timezoneInput);
    await user.type(timezoneInput, 'Mars/Olympus');
    await user.click(screen.getByRole('button', { name: 'Create Team' }));

    expect(teamService.createTeam).not.toHaveBeenCalled();

    expect(nameInput.getAttribute('aria-invalid')).toBe('true');
    expect(slugInput.getAttribute('aria-invalid')).toBe('true');
    expect(timezoneInput.getAttribute('aria-invalid')).toBe('true');

    expect(nameInput.getAttribute('aria-describedby')).toBe(
      'create-team-name-error',
    );
    expect(slugInput.getAttribute('aria-describedby')).toBe(
      'create-team-slug-error',
    );
    expect(timezoneInput.getAttribute('aria-describedby')).toBe(
      'create-team-timezone-error',
    );

    const nameErr = document.getElementById('create-team-name-error');
    const slugErr = document.getElementById('create-team-slug-error');
    const tzErr = document.getElementById('create-team-timezone-error');
    expect(nameErr?.getAttribute('role')).toBe('alert');
    expect(slugErr?.getAttribute('role')).toBe('alert');
    expect(tzErr?.getAttribute('role')).toBe('alert');
    expect(nameErr?.textContent).toMatch(/Team name is required/i);
    expect(slugErr?.textContent).toMatch(/Slug must be 2–160 characters/i);
    expect(tzErr?.textContent).toMatch(/valid IANA timezone/i);

    // Live revalidation clears errors and restores hint associations
    await user.type(nameInput, 'Platform Core');
    await user.clear(slugInput);
    await user.type(slugInput, 'platform-core');
    await user.clear(timezoneInput);
    await user.type(timezoneInput, 'UTC');

    expect(nameInput.getAttribute('aria-invalid')).toBe('false');
    expect(slugInput.getAttribute('aria-invalid')).toBe('false');
    expect(timezoneInput.getAttribute('aria-invalid')).toBe('false');
    expect(nameInput.getAttribute('aria-describedby')).toBe(
      'create-team-name-hint',
    );
    expect(slugInput.getAttribute('aria-describedby')).toBe(
      'create-team-slug-hint',
    );
    expect(timezoneInput.getAttribute('aria-describedby')).toBe(
      'create-team-timezone-hint',
    );

    // 409 SLUG_TAKEN maps to both inline slug error and Create Team alert banner
    await user.click(screen.getByRole('button', { name: 'Create Team' }));

    expect(teamService.createTeam).toHaveBeenCalledTimes(1);
    const conflictBannerTitle = await screen.findByText('Could Not Create Team');
    const conflictBanner = conflictBannerTitle.closest('[role="alert"]');
    expect(conflictBanner).toBeTruthy();
    expect(conflictBanner.textContent).toMatch(/slug already exists/i);
    expect(slugInput.getAttribute('aria-invalid')).toBe('true');
    expect(slugInput.getAttribute('aria-describedby')).toBe(
      'create-team-slug-error',
    );
    expect(
      document.getElementById('create-team-slug-error')?.textContent,
    ).toMatch(/slug already exists/i);
  });

  it('E. handles pending Create Team state, blocks duplicate submissions, resets form, and supports listTeams refresh fallback', async () => {
    const user = userEvent.setup();
    const deferredCreate = createDeferred();
    const createdTeam = {
      id: 77,
      name: 'Platform Core',
      slug: 'platform-core',
      ownerUserId: 1,
      timezone: 'Asia/Manila',
      status: 'active',
      membership: {
        id: 500,
        teamRole: 'team_member',
        status: 'active',
        isOwner: true,
        isTeamLeader: false,
        joinedAt: '2026-12-15T00:00:00.000Z',
      },
    };

    teamService.listTeams
      .mockResolvedValueOnce({ ok: true, data: { teams: [] } })
      .mockResolvedValueOnce({ ok: true, data: { teams: [createdTeam] } });
    teamService.listPendingInvitations.mockResolvedValue({
      ok: true,
      data: { invitations: [] },
    });
    teamService.createTeam.mockReturnValueOnce(deferredCreate.promise);

    const firstRender = renderTeamsPage();

    await screen.findByRole('heading', { name: 'No teams yet' });

    const nameInput = screen.getByLabelText(/Team Name/i);
    const slugInput = screen.getByLabelText(/Custom Slug/i);
    const timezoneInput = screen.getByLabelText(/Team Timezone/i);

    await user.type(nameInput, '  Platform Core  ');
    await user.type(slugInput, 'platform-core');
    await user.click(screen.getByRole('button', { name: 'Create Team' }));

    const creatingBtn = screen.getByRole('button', { name: 'Creating Team...' });
    expect(creatingBtn.disabled).toBe(true);
    expect(creatingBtn.getAttribute('aria-busy')).toBe('true');
    expect(nameInput.disabled).toBe(true);
    expect(slugInput.disabled).toBe(true);
    expect(timezoneInput.disabled).toBe(true);

    // Duplicate form submit while in flight must be ignored
    fireEvent.submit(nameInput.closest('form'));
    expect(teamService.createTeam).toHaveBeenCalledTimes(1);

    deferredCreate.resolve({ ok: true, data: { team: createdTeam } });

    const createdNoticeTitle = await screen.findByText('Team Created');
    expect(createdNoticeTitle.closest('[role="status"]')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Open Platform Core' }).getAttribute('href'),
    ).toBe('/teams/77');

    expect(nameInput.value).toBe('');
    expect(slugInput.value).toBe('');
    expect(timezoneInput.value).toBe('Asia/Manila');
    expect(screen.getByText('1 Team')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Platform Core' }).getAttribute('href'),
    ).toBe('/teams/77');

    firstRender.unmount();

    // Fallback when post-create listTeams() fails: createdTeam still prepended
    teamService.listTeams
      .mockResolvedValueOnce({ ok: true, data: { teams: [OWNER_TEAM] } })
      .mockResolvedValueOnce({
        ok: false,
        unavailable: true,
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Temporary refresh failure.',
      });
    teamService.createTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: createdTeam },
    });

    renderTeamsPage();

    await screen.findByRole('link', { name: 'Core Engineering' });

    await user.type(screen.getByLabelText(/Team Name/i), 'Platform Core');
    await user.click(screen.getByRole('button', { name: 'Create Team' }));

    expect(await screen.findByText('Team Created')).toBeTruthy();
    expect(screen.getByText('2 Teams')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Platform Core' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Core Engineering' })).toBeTruthy();
    expect(screen.queryByText('Unable to Load Teams')).toBeNull();
  });

  it('F. skips state updates and refreshSession when unmounted during an in-flight overview request', async () => {
    const user = userEvent.setup();
    const refreshSession = vi.fn();
    const deferredRetryTeams = createDeferred();
    const deferredRetryInvites = createDeferred();

    teamService.listTeams
      .mockResolvedValueOnce({
        ok: false,
        unavailable: true,
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Initial outage.',
      })
      .mockReturnValueOnce(deferredRetryTeams.promise);
    teamService.listPendingInvitations
      .mockResolvedValueOnce({ ok: true, data: { invitations: [] } })
      .mockReturnValueOnce(deferredRetryInvites.promise);

    const { unmount } = renderTeamsPage({ refreshSession });

    const retryBtn = await screen.findByRole('button', {
      name: 'Retry Loading Teams',
    });
    await user.click(retryBtn);

    unmount();

    deferredRetryTeams.resolve({
      ok: false,
      unavailable: false,
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Session expired after unmount.',
    });
    deferredRetryInvites.resolve({ ok: true, data: { invitations: [] } });

    await Promise.resolve();
    await Promise.resolve();

    expect(refreshSession).not.toHaveBeenCalled();
  });

  it('G. ignores out-of-order stale overview responses so newer teams, invitations, and errors stay intact', async () => {
    const refreshSession = vi.fn();
    const deferredTeams1 = createDeferred();
    const deferredInvites1 = createDeferred();
    const deferredTeams2 = createDeferred();
    const deferredInvites2 = createDeferred();

    teamService.listTeams
      .mockResolvedValueOnce({
        ok: false,
        unavailable: true,
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Initial outage.',
      })
      .mockReturnValueOnce(deferredTeams1.promise)
      .mockReturnValueOnce(deferredTeams2.promise);

    teamService.listPendingInvitations
      .mockResolvedValueOnce({ ok: true, data: { invitations: [] } })
      .mockReturnValueOnce(deferredInvites1.promise)
      .mockReturnValueOnce(deferredInvites2.promise);

    renderTeamsPage({ refreshSession });

    const retryBtn = await screen.findByRole('button', {
      name: 'Retry Loading Teams',
    });

    // Trigger two overlapping fetchOverview calls synchronously before React unmounts retryBtn
    act(() => {
      retryBtn.click();
      retryBtn.click();
    });

    // Request #2 resolves first with newer data
    deferredTeams2.resolve({
      ok: true,
      data: { teams: [LEADER_TEAM] },
    });
    deferredInvites2.resolve({
      ok: true,
      data: { invitations: [INVITATION_WITHOUT_TOKEN] },
    });

    expect(
      await screen.findByRole('link', { name: 'Design Ops' }),
    ).toBeTruthy();
    expect(screen.getByText('Product QA')).toBeTruthy();

    // Older Request #1 resolves afterward with a stale 401 error
    deferredTeams1.resolve({
      ok: false,
      unavailable: false,
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Stale error.',
    });
    deferredInvites1.resolve({ ok: true, data: { invitations: [] } });

    await Promise.resolve();
    await Promise.resolve();

    expect(screen.getByRole('link', { name: 'Design Ops' })).toBeTruthy();
    expect(screen.getByText('Product QA')).toBeTruthy();
    expect(screen.queryByText('Unable to Load Teams')).toBeNull();
    expect(refreshSession).not.toHaveBeenCalled();
  });

  it('H. invalidates pending overview requests on team creation so older pre-creation lists cannot overwrite the created team', async () => {
    const user = userEvent.setup();
    const deferredInitialTeams = createDeferred();
    const deferredInitialInvites = createDeferred();
    const createdTeam = {
      id: 88,
      name: 'Delta Ops',
      slug: 'delta-ops',
      ownerUserId: 1,
      timezone: 'Asia/Manila',
      status: 'active',
      membership: {
        id: 600,
        teamRole: 'team_member',
        status: 'active',
        isOwner: true,
        isTeamLeader: false,
        joinedAt: '2026-12-15T00:00:00.000Z',
      },
    };

    teamService.listTeams
      .mockReturnValueOnce(deferredInitialTeams.promise)
      .mockResolvedValueOnce({ ok: true, data: { teams: [createdTeam] } });
    teamService.listPendingInvitations.mockReturnValueOnce(
      deferredInitialInvites.promise,
    );
    teamService.createTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: createdTeam },
    });

    renderTeamsPage();

    expect(screen.getByText('Loading your teams...')).toBeTruthy();

    await user.type(screen.getByLabelText(/Team Name/i), 'Delta Ops');
    await user.click(screen.getByRole('button', { name: 'Create Team' }));

    expect(await screen.findByText('Team Created')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Delta Ops' })).toBeTruthy();
    expect(screen.queryByText('Loading your teams...')).toBeNull();

    // Older overview request resolves afterward with pre-creation teams
    deferredInitialTeams.resolve({
      ok: true,
      data: { teams: [OWNER_TEAM] },
    });
    deferredInitialInvites.resolve({
      ok: true,
      data: { invitations: [INVITATION_WITHOUT_TOKEN] },
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(screen.getByRole('link', { name: 'Delta Ops' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Core Engineering' })).toBeNull();
    expect(screen.getByText('1 Team')).toBeTruthy();
  });
});
