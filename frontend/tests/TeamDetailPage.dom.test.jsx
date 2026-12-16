import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes } from 'react-router';

import TeamDetailPage from '../src/pages/TeamDetailPage.jsx';
import { AuthContext } from '../src/contexts/authContext.js';
import * as teamService from '../src/services/teamService.js';
import * as taskRequestService from '../src/services/taskRequestService.js';
import * as collaborativeTaskService from '../src/services/collaborativeTaskService.js';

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
  listTeamDelegations: vi.fn(),
  grantCoLeaderDelegation: vi.fn(),
  revokeCoLeaderDelegation: vi.fn(),
}));

vi.mock('../src/services/taskRequestService.js', () => ({
  listTeamTaskRequests: vi.fn(),
  submitTeamTaskRequest: vi.fn(),
  listProjectTaskRequests: vi.fn(),
  submitProjectTaskRequest: vi.fn(),
  getTaskRequest: vi.fn(),
  approveTaskRequest: vi.fn(),
  rejectTaskRequest: vi.fn(),
  cancelTaskRequest: vi.fn(),
}));

vi.mock('../src/services/collaborativeTaskService.js', () => ({
  listTeamTasks: vi.fn(),
  createTeamTask: vi.fn(),
  listProjectTasks: vi.fn(),
  createProjectTask: vi.fn(),
  getCollaborativeTask: vi.fn(),
  updateCollaborativeTaskDetails: vi.fn(),
  reassignCollaborativeTask: vi.fn(),
  updateCollaborativeTaskProgress: vi.fn(),
  completeCollaborativeTask: vi.fn(),
  reopenCollaborativeTask: vi.fn(),
  archiveCollaborativeTask: vi.fn(),
  restoreCollaborativeTask: vi.fn(),
  listCollaborativeTaskDependencies: vi.fn(),
  addCollaborativeTaskDependency: vi.fn(),
  removeCollaborativeTaskDependency: vi.fn(),
}));

const OWNER_USER = {
  id: 1,
  username: 'owner_u',
  displayName: 'Owner User',
  email: 'owner@example.test',
  accountRole: 'standard_user',
};

const LEADER_USER = {
  id: 2,
  username: 'leader_u',
  displayName: 'Leader User',
  email: 'leader@example.test',
  accountRole: 'standard_user',
};

const MEMBER_USER = {
  id: 3,
  username: 'member_u',
  displayName: 'Member User',
  email: 'member@example.test',
  accountRole: 'standard_user',
};

function makeTeam(actorRole = 'owner', overrides = {}) {
  const membershipByRole = {
    owner: {
      id: 101,
      userId: 1,
      teamRole: 'team_member',
      status: 'active',
      isOwner: true,
      isTeamLeader: false,
      joinedAt: '2026-12-01T00:00:00.000Z',
    },
    leader: {
      id: 102,
      userId: 2,
      teamRole: 'team_leader',
      status: 'active',
      isOwner: false,
      isTeamLeader: true,
      joinedAt: '2026-12-02T00:00:00.000Z',
    },
    member: {
      id: 103,
      userId: 3,
      teamRole: 'team_member',
      status: 'active',
      isOwner: false,
      isTeamLeader: false,
      joinedAt: '2026-12-03T00:00:00.000Z',
    },
  };

  return {
    id: 10,
    name: 'Core Engineering',
    slug: 'core-engineering',
    ownerUserId: 1,
    timezone: 'UTC',
    status: 'active',
    membership: membershipByRole[actorRole],
    ...overrides,
  };
}

const MEMBERS_WITH_ONE_LEADER = [
  {
    membershipId: 101,
    userId: 1,
    username: 'owner_u',
    displayName: 'Owner User',
    teamRole: 'team_member',
    status: 'active',
    isOwner: true,
    isTeamLeader: false,
    joinedAt: '2026-12-01T00:00:00.000Z',
  },
  {
    membershipId: 102,
    userId: 2,
    username: 'leader_u',
    displayName: 'Leader User',
    teamRole: 'team_leader',
    status: 'active',
    isOwner: false,
    isTeamLeader: true,
    joinedAt: '2026-12-02T00:00:00.000Z',
  },
  {
    membershipId: 103,
    userId: 3,
    username: 'member_u',
    displayName: 'Member User',
    teamRole: 'team_member',
    status: 'active',
    isOwner: false,
    isTeamLeader: false,
    joinedAt: '2026-12-03T00:00:00.000Z',
  },
  {
    membershipId: 104,
    userId: 4,
    username: 'peer_u',
    displayName: 'Peer Member',
    teamRole: 'team_member',
    status: 'active',
    isOwner: false,
    isTeamLeader: false,
    joinedAt: '2026-12-04T00:00:00.000Z',
  },
];

const SAMPLE_INVITATIONS = [
  {
    id: 701,
    teamId: 10,
    inviteeEmail: 'invitee@example.test',
    proposedRole: 'team_member',
    status: 'pending',
    createdAt: '2026-12-10T00:00:00.000Z',
    expiresAt: '2026-12-20T00:00:00.000Z',
  },
];

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderTeamDetail({
  initialPath = '/teams/10',
  user = OWNER_USER,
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
          <Route path="/teams/:teamId" element={<TeamDetailPage />} />
          <Route path="/teams" element={<div>Teams Directory</div>} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>,
  );
}

describe('TeamDetailPage DOM & Keyboard Accessibility', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView?.mockClear?.();

    teamService.listTeamActivity.mockResolvedValue({
      ok: true,
      data: { activities: [], pagination: { limit: 25, hasMore: false, nextCursor: null } },
    });
    teamService.listTeamDelegations.mockResolvedValue({
      ok: true,
      data: { teamId: 10, delegations: [] },
    });
    collaborativeTaskService.listTeamTasks.mockResolvedValue({
      ok: true,
      data: { tasks: [] },
    });
    taskRequestService.listTeamTaskRequests.mockResolvedValue({
      ok: true,
      data: { requests: [] },
    });
  });

  it('A. renders loading status and then resolves team details and active member roster', async () => {
    const deferredTeam = createDeferred();
    teamService.getTeam.mockReturnValueOnce(deferredTeam.promise);
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: MEMBERS_WITH_ONE_LEADER },
    });
    teamService.listTeamInvitations.mockResolvedValueOnce({
      ok: true,
      data: { invitations: SAMPLE_INVITATIONS },
    });

    renderTeamDetail({ user: OWNER_USER });

    expect(screen.getByRole('heading', { name: 'Loading Team' })).toBeTruthy();
    expect(screen.getByText(/Verifying team access/i)).toBeTruthy();

    deferredTeam.resolve({ ok: true, data: { team: makeTeam('owner') } });

    expect(
      await screen.findByRole('heading', { name: 'Core Engineering' }),
    ).toBeTruthy();
    expect(screen.getByText('Owner User')).toBeTruthy();
    expect(screen.getByText('Leader User')).toBeTruthy();
    expect(screen.getByText('Peer Member')).toBeTruthy();
  });

  it('B/C. renders complete tablist/tab/tabpanel ARIA relationships and shows Invitations tab for Owner/Leader', async () => {
    teamService.getTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: makeTeam('owner') },
    });
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: MEMBERS_WITH_ONE_LEADER },
    });
    teamService.listTeamInvitations.mockResolvedValueOnce({
      ok: true,
      data: { invitations: SAMPLE_INVITATIONS },
    });

    renderTeamDetail({ user: OWNER_USER });

    const tablist = await screen.findByRole('tablist', { name: 'Team sections' });
    const tabs = within(tablist).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual([
      'Members & Governance',
      'Invitations',
      'Settings & Archive',
      'Activity Feed',
    ]);

    const membersTab = tabs[0];
    const panel = screen.getByRole('tabpanel');
    expect(membersTab.getAttribute('aria-selected')).toBe('true');
    expect(membersTab.tabIndex).toBe(0);
    expect(membersTab.getAttribute('aria-controls')).toBe(panel.id);
    expect(panel.getAttribute('aria-labelledby')).toBe(membersTab.id);

    for (const inactiveTab of tabs.slice(1)) {
      expect(inactiveTab.getAttribute('aria-selected')).toBe('false');
      expect(inactiveTab.tabIndex).toBe(-1);
    }
  });

  it('D/E. supports wrapping ArrowRight, ArrowLeft, Home, and End keyboard navigation across tabs', async () => {
    const user = userEvent.setup();
    teamService.getTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: makeTeam('owner') },
    });
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: MEMBERS_WITH_ONE_LEADER },
    });
    teamService.listTeamInvitations.mockResolvedValueOnce({
      ok: true,
      data: { invitations: SAMPLE_INVITATIONS },
    });

    renderTeamDetail({ user: OWNER_USER });

    const membersTab = await screen.findByRole('tab', {
      name: 'Members & Governance',
    });
    const invitationsTab = screen.getByRole('tab', { name: 'Invitations' });
    const settingsTab = screen.getByRole('tab', { name: 'Settings & Archive' });
    const activityTab = screen.getByRole('tab', { name: 'Activity Feed' });

    membersTab.focus();
    expect(document.activeElement).toBe(membersTab);

    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(invitationsTab);
    expect(invitationsTab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(
      invitationsTab.id,
    );

    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(settingsTab);

    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(activityTab);

    // Wrap right from last tab back to first tab
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(membersTab);
    expect(membersTab.tabIndex).toBe(0);

    // Wrap left from first tab back to last tab
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(activityTab);
    expect(activityTab.getAttribute('aria-selected')).toBe('true');

    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(membersTab);
    expect(membersTab.getAttribute('aria-selected')).toBe('true');

    await user.keyboard('{End}');
    expect(document.activeElement).toBe(activityTab);
    expect(activityTab.getAttribute('aria-selected')).toBe('true');
  });

  it('F. hides Invitations tab and skips listTeamInvitations for ordinary team_member, resetting stale route tabs', async () => {
    const user = userEvent.setup();

    // First route: Team 10 as Owner (4 tabs), select Invitations
    teamService.getTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: makeTeam('owner') },
    });
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: MEMBERS_WITH_ONE_LEADER },
    });
    teamService.listTeamInvitations.mockResolvedValueOnce({
      ok: true,
      data: { invitations: SAMPLE_INVITATIONS },
    });

    // Second route: Team 11 where Owner is NOT owner/leader (ordinary member)
    const team11Member = makeTeam('member', {
      id: 11,
      name: 'Product Ops',
      ownerUserId: 99,
      membership: {
        id: 201,
        userId: 1,
        teamRole: 'team_member',
        status: 'active',
        isOwner: false,
        isTeamLeader: false,
      },
    });
    teamService.getTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: team11Member },
    });
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: {
        members: [
          {
            membershipId: 201,
            userId: 1,
            username: 'owner_u',
            displayName: 'Owner User',
            teamRole: 'team_member',
            status: 'active',
            isOwner: false,
            isTeamLeader: false,
          },
        ],
      },
    });

    renderTeamDetail({
      user: OWNER_USER,
      extraLinks: <Link to="/teams/11">Go Team 11</Link>,
    });

    const invitationsTab = await screen.findByRole('tab', {
      name: 'Invitations',
    });
    await user.click(invitationsTab);
    expect(invitationsTab.getAttribute('aria-selected')).toBe('true');

    await user.click(screen.getByRole('link', { name: 'Go Team 11' }));

    expect(
      await screen.findByRole('heading', { name: 'Product Ops' }),
    ).toBeTruthy();

    expect(screen.queryByRole('tab', { name: 'Invitations' })).toBeNull();
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual([
      'Members & Governance',
      'Settings & Archive',
      'Activity Feed',
    ]);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel')).toBeTruthy();
    expect(teamService.listTeamInvitations).toHaveBeenCalledTimes(1);
  });

  it('manages Remove Member confirmation focus entry, blocks Escape while pending, restores trigger on Cancel/Escape, and focuses banner on completion', async () => {
    const user = userEvent.setup();
    const teamAsLeader = makeTeam('leader');

    teamService.getTeam.mockResolvedValue({
      ok: true,
      data: { team: teamAsLeader },
    });
    teamService.listTeamMembers
      .mockResolvedValueOnce({
        ok: true,
        data: { members: MEMBERS_WITH_ONE_LEADER },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          members: MEMBERS_WITH_ONE_LEADER.filter((m) => m.userId !== 4),
        },
      });
    teamService.listTeamInvitations.mockResolvedValue({
      ok: true,
      data: { invitations: SAMPLE_INVITATIONS },
    });

    const deferredRemove = createDeferred();
    teamService.removeTeamMember.mockReturnValueOnce(deferredRemove.promise);

    renderTeamDetail({ user: LEADER_USER });

    const peerNameNode = await screen.findByText('Peer Member');
    const peerRow = peerNameNode.closest('li');
    const removeBtn = within(peerRow).getByRole('button', { name: 'Remove' });

    await user.click(removeBtn);

    const reasonInput = screen.getByLabelText('Removal Reason (Optional)');
    expect(document.activeElement).toBe(reasonInput);
    expect(reasonInput.getAttribute('aria-describedby')).toBe(
      'remove-member-reason-hint',
    );

    // Escape closes when idle and restores focus to trigger button
    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('region', { name: 'Confirm member removal' }),
    ).toBeNull();
    expect(document.activeElement).toBe(removeBtn);

    // Re-open, submit removal, verify Escape is blocked while pending
    await user.click(removeBtn);
    await user.click(
      screen.getByRole('button', { name: 'Confirm Remove Member' }),
    );
    expect(screen.getByRole('button', { name: 'Removing...' })).toBeTruthy();

    await user.keyboard('{Escape}');
    expect(
      screen.getByRole('region', { name: 'Confirm member removal' }),
    ).toBeTruthy();

    deferredRemove.resolve({ ok: true, data: { removedUserId: 4 } });

    const bannerTitle = await screen.findByText('Member Removed');
    const bannerWrapper = bannerTitle.closest('[tabindex="-1"]');
    expect(bannerWrapper).toBeTruthy();
    expect(
      within(bannerWrapper).getByRole('group'),
    ).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(bannerWrapper);
    });
  });

  it('manages Leave Team confirmation focus entry, accessible form label, and Escape focus restoration', async () => {
    const user = userEvent.setup();

    teamService.getTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: makeTeam('member') },
    });
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: MEMBERS_WITH_ONE_LEADER },
    });

    renderTeamDetail({ user: MEMBER_USER });

    const leaveBtn = await screen.findByRole('button', { name: 'Leave Team' });
    await user.click(leaveBtn);

    const leaveForm = screen.getByRole('form', { name: 'Confirm leaving team' });
    expect(leaveForm).toBeTruthy();

    const leaveReasonInput = screen.getByLabelText('Reason (Optional)');
    expect(document.activeElement).toBe(leaveReasonInput);
    expect(leaveReasonInput.getAttribute('aria-describedby')).toBe(
      'leave-team-reason-hint',
    );

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('form', { name: 'Confirm leaving team' })).toBeNull();
    const restoredLeaveBtn = screen.getByRole('button', { name: 'Leave Team' });
    expect(document.activeElement).toBe(restoredLeaveBtn);
  });

  it('validates Invite and Settings forms with accessible labels, aria-invalid, and aria-describedby error references, and announces 409 conflicts with role="alert"', async () => {
    const user = userEvent.setup();
    const zeroLeaderMembers = [MEMBERS_WITH_ONE_LEADER[0], MEMBERS_WITH_ONE_LEADER[2]];

    teamService.getTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: makeTeam('owner') },
    });
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: zeroLeaderMembers },
    });
    teamService.listTeamInvitations.mockResolvedValueOnce({
      ok: true,
      data: { invitations: SAMPLE_INVITATIONS },
    });
    teamService.archiveTeam.mockResolvedValueOnce({
      ok: false,
      status: 409,
      code: 'TEAM_HAS_PENDING_REQUESTS',
      message: 'Blocked.',
    });

    renderTeamDetail({ user: OWNER_USER });

    // Appoint Initial Leader form validation
    const appointSelect = await screen.findByLabelText(/Select Active Member/i);
    expect(
      within(appointSelect)
        .getAllByRole('option')
        .map((opt) => opt.textContent),
    ).toEqual(['Choose a member...', 'Member User (@member_u)']);
    expect(appointSelect.getAttribute('aria-describedby')).toBe(
      'appoint-initial-leader-hint',
    );
    expect(appointSelect.getAttribute('aria-invalid')).toBeNull();

    await user.click(
      screen.getByRole('button', { name: 'Appoint Initial Leader' }),
    );
    expect(appointSelect.getAttribute('aria-invalid')).toBe('true');
    expect(appointSelect.getAttribute('aria-describedby')).toBe(
      'appoint-initial-leader-error',
    );
    expect(
      document.getElementById('appoint-initial-leader-error')?.textContent,
    ).toMatch(/Select an active non-owner member/i);

    // Invitations tab form validation
    await user.click(screen.getByRole('tab', { name: 'Invitations' }));
    const inviteInput = screen.getByLabelText(/Invitee Email/i);
    expect(inviteInput.getAttribute('aria-invalid')).toBeNull();
    expect(inviteInput.getAttribute('aria-describedby')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Send Invitation' }));
    expect(inviteInput.getAttribute('aria-invalid')).toBe('true');
    expect(inviteInput.getAttribute('aria-describedby')).toBe(
      'invite-email-error',
    );
    expect(
      document.getElementById('invite-email-error')?.getAttribute('role'),
    ).toBe('alert');

    // Settings tab validation + 409 Archive conflict role="alert"
    await user.click(screen.getByRole('tab', { name: 'Settings & Archive' }));
    const nameInput = screen.getByLabelText(/Team Name/i);
    expect(nameInput.getAttribute('aria-describedby')).toBe(
      'team-settings-name-hint',
    );

    await user.clear(nameInput);
    await user.click(screen.getByRole('button', { name: 'Save Settings' }));
    expect(nameInput.getAttribute('aria-invalid')).toBe('true');
    expect(nameInput.getAttribute('aria-describedby')).toBe(
      'team-settings-name-error',
    );

    await user.click(screen.getByRole('button', { name: 'Archive Team' }));
    await user.click(
      screen.getByRole('button', { name: 'Confirm Archive Team' }),
    );

    const conflictHeading = await screen.findByText('Cannot Archive Team');
    const conflictAlert = conflictHeading.closest('[role="alert"]');
    expect(conflictAlert).toBeTruthy();
    expect(conflictAlert.textContent).toMatch(/Pending task requests/i);
  });

  it('announces Promote to Leader outcome only after reloadDetail completes and documents known focus drop to body', async () => {
    const user = userEvent.setup();
    const deferredReload = createDeferred();

    teamService.getTeam
      .mockResolvedValueOnce({
        ok: true,
        data: { team: makeTeam('leader') },
      })
      .mockReturnValueOnce(deferredReload.promise);
    teamService.listTeamMembers.mockResolvedValue({
      ok: true,
      data: { members: MEMBERS_WITH_ONE_LEADER },
    });
    teamService.listTeamInvitations.mockResolvedValue({
      ok: true,
      data: { invitations: SAMPLE_INVITATIONS },
    });
    teamService.changeTeamMemberRole.mockResolvedValueOnce({
      ok: true,
      data: {
        changed: true,
        membership: { ...MEMBERS_WITH_ONE_LEADER[3], teamRole: 'team_leader' },
      },
    });

    renderTeamDetail({ user: LEADER_USER });

    const peerRow = (await screen.findByText('Peer Member')).closest('li');
    const promoteBtn = within(peerRow).getByRole('button', {
      name: 'Promote to Leader',
    });

    await user.click(promoteBtn);

    // During reloadDetail(), loading view is rendered and success banner is NOT mounted prematurely
    expect(screen.getByRole('heading', { name: 'Loading Team' })).toBeTruthy();
    expect(screen.queryByText('Member Role Updated')).toBeNull();

    deferredReload.resolve({ ok: true, data: { team: makeTeam('leader') } });

    const statusBannerText = await screen.findByText('Member Role Updated');
    expect(statusBannerText.closest('[role="status"]')).toBeTruthy();
    // Known limitation: reloadDetail() unmounts the clicked button during loading and does not restore row focus
    expect(document.activeElement).toBe(document.body);
  });
});
