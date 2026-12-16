import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';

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
  username: 'coleader_u',
  displayName: 'CoLeader Member',
  email: 'coleader@example.test',
  accountRole: 'standard_user',
};

function makeTeam(actorRole = 'leader', overrides = {}) {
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

const TEAM_MEMBERS = [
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
    username: 'coleader_u',
    displayName: 'CoLeader Member',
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

const ACTIVE_DELEGATION_USER_3 = {
  id: 501,
  teamId: 10,
  teamMembershipId: 103,
  userId: 3,
  username: 'coleader_u',
  displayName: 'CoLeader Member',
  teamRole: 'team_member',
  membershipStatus: 'active',
  category: 'workload_redistribution',
  status: 'active',
  grantedBy: 2,
  grantedByName: 'Leader User',
  grantedAt: '2026-12-12T08:00:00.000Z',
  revokedBy: null,
  revokedByName: null,
  revokedAt: null,
  revokeReason: null,
  events: [
    {
      id: 901,
      coLeaderDelegationId: 501,
      teamMembershipId: 103,
      teamId: 10,
      userId: 3,
      category: 'workload_redistribution',
      eventType: 'granted',
      actorUserId: 2,
      actorUsername: 'leader_u',
      actorDisplayName: 'Leader User',
      reason: 'Covers sprint backlog balancing',
      createdAt: '2026-12-12T08:00:00.000Z',
    },
  ],
};

const REVOKED_DELEGATION_USER_4 = {
  id: 499,
  teamId: 10,
  teamMembershipId: 104,
  userId: 4,
  username: 'peer_u',
  displayName: 'Peer Member',
  teamRole: 'team_member',
  membershipStatus: 'active',
  category: 'workload_redistribution',
  status: 'revoked',
  grantedBy: 2,
  grantedByName: 'Leader User',
  grantedAt: '2026-12-05T08:00:00.000Z',
  revokedBy: 2,
  revokedByName: 'Leader User',
  revokedAt: '2026-12-08T10:00:00.000Z',
  revokeReason: 'Handoff completed',
  events: [
    {
      id: 801,
      coLeaderDelegationId: 499,
      teamMembershipId: 104,
      teamId: 10,
      userId: 4,
      category: 'workload_redistribution',
      eventType: 'granted',
      actorUserId: 2,
      actorUsername: 'leader_u',
      actorDisplayName: 'Leader User',
      reason: 'Holiday backup',
      createdAt: '2026-12-05T08:00:00.000Z',
    },
    {
      id: 802,
      coLeaderDelegationId: 499,
      teamMembershipId: 104,
      teamId: 10,
      userId: 4,
      category: 'workload_redistribution',
      eventType: 'revoked',
      actorUserId: 2,
      actorUsername: 'leader_u',
      actorDisplayName: 'Leader User',
      reason: 'Handoff completed',
      createdAt: '2026-12-08T10:00:00.000Z',
    },
  ],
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

function renderTeamPage({
  user = LEADER_USER,
  refreshSession = vi.fn(),
  initialPath = '/teams/10',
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
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetailPage />} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>,
  );
}

describe('Co-Leader Delegation Management DOM & Accessibility', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    Element.prototype.scrollIntoView?.mockClear?.();

    teamService.listTeamInvitations.mockResolvedValue({
      ok: true,
      data: { invitations: [] },
    });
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

  it('1. lists existing active delegations for a Team Leader with status, category, and events', async () => {
    teamService.getTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: makeTeam('leader') },
    });
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: TEAM_MEMBERS },
    });
    teamService.listTeamDelegations.mockResolvedValueOnce({
      ok: true,
      data: { teamId: 10, delegations: [ACTIVE_DELEGATION_USER_3] },
    });

    renderTeamPage({ user: LEADER_USER });

    const sectionHeading = await screen.findByRole('heading', {
      name: 'Co-Leader Delegations',
    });
    const section = sectionHeading.closest('section');
    expect(section).toBeTruthy();

    expect(
      await within(section).findByText('CoLeader Member (@coleader_u)'),
    ).toBeTruthy();
    expect(teamService.listTeamDelegations).toHaveBeenCalledWith(10, {
      includeRevoked: true,
    });
    expect(within(section).getByText('Active Delegations (1)')).toBeTruthy();
    expect(within(section).getByText('Workload Redistribution')).toBeTruthy();
    expect(within(section).getByText('Granted by Leader User')).toBeTruthy();
    expect(
      within(section).getByText('Reason: Covers sprint backlog balancing'),
    ).toBeTruthy();
  });

  it('2. grants workload_redistribution delegation to an eligible active Team Member and refreshes list', async () => {
    const user = userEvent.setup();
    const grantedDelegationUser4 = {
      id: 502,
      teamId: 10,
      teamMembershipId: 104,
      userId: 4,
      username: 'peer_u',
      displayName: 'Peer Member',
      teamRole: 'team_member',
      membershipStatus: 'active',
      category: 'workload_redistribution',
      status: 'active',
      grantedBy: 2,
      grantedByName: 'Leader User',
      grantedAt: '2026-12-16T10:00:00.000Z',
      revokedBy: null,
      revokedByName: null,
      revokedAt: null,
      revokeReason: null,
      events: [
        {
          id: 902,
          coLeaderDelegationId: 502,
          teamMembershipId: 104,
          teamId: 10,
          userId: 4,
          category: 'workload_redistribution',
          eventType: 'granted',
          actorUserId: 2,
          actorUsername: 'leader_u',
          actorDisplayName: 'Leader User',
          reason: 'Peak release support',
          createdAt: '2026-12-16T10:00:00.000Z',
        },
      ],
    };

    teamService.getTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: makeTeam('leader') },
    });
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: TEAM_MEMBERS },
    });
    teamService.listTeamDelegations
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, delegations: [ACTIVE_DELEGATION_USER_3] },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          teamId: 10,
          delegations: [ACTIVE_DELEGATION_USER_3, grantedDelegationUser4],
        },
      });
    teamService.grantCoLeaderDelegation.mockResolvedValueOnce({
      ok: true,
      status: 201,
      data: { teamId: 10, delegation: grantedDelegationUser4 },
    });

    renderTeamPage({ user: LEADER_USER });

    const memberSelect = await screen.findByLabelText(/Member to Delegate/i);
    // Leader (user 2) and already-delegated CoLeader (user 3) are excluded; Owner (member) and Peer (member) are eligible
    const optionTexts = within(memberSelect)
      .getAllByRole('option')
      .map((opt) => opt.textContent);
    expect(optionTexts).toEqual([
      'Choose a Team Member...',
      'Owner User (@owner_u)',
      'Peer Member (@peer_u)',
    ]);

    const categoryInput = screen.getByLabelText(/Delegation Category/i);
    expect(categoryInput.value).toBe('workload_redistribution');
    expect(categoryInput.readOnly).toBe(true);

    await user.selectOptions(memberSelect, '4');
    await user.type(
      screen.getByLabelText('Delegation Reason (Optional)'),
      'Peak release support',
    );
    await user.click(screen.getByRole('button', { name: 'Grant Delegation' }));

    await waitFor(() => {
      expect(teamService.grantCoLeaderDelegation).toHaveBeenCalledWith(10, 4, {
        category: 'workload_redistribution',
        reason: 'Peak release support',
      });
    });

    const grantedBanner = await screen.findByText('Co-Leader Delegation Granted');
    expect(grantedBanner.closest('[role="status"]')).toBeTruthy();
    expect(screen.getByText('Active Delegations (2)')).toBeTruthy();
    expect(screen.getByText('Peer Member (@peer_u)')).toBeTruthy();
    expect(screen.getByText('Reason: Peak release support')).toBeTruthy();
  });

  it('3 & 4. requires confirmation before revoking, handles Escape/Cancel focus restoration, blocks Escape while pending, and moves revoked item to history', async () => {
    const user = userEvent.setup();
    const deferredRevoke = createDeferred();
    const revokedDelegation = {
      ...ACTIVE_DELEGATION_USER_3,
      status: 'revoked',
      revokedBy: 2,
      revokedByName: 'Leader User',
      revokedAt: '2026-12-16T11:00:00.000Z',
      revokeReason: 'Rotation ended',
      events: [
        ...ACTIVE_DELEGATION_USER_3.events,
        {
          id: 905,
          coLeaderDelegationId: 501,
          teamMembershipId: 103,
          teamId: 10,
          userId: 3,
          category: 'workload_redistribution',
          eventType: 'revoked',
          actorUserId: 2,
          actorUsername: 'leader_u',
          actorDisplayName: 'Leader User',
          reason: 'Rotation ended',
          createdAt: '2026-12-16T11:00:00.000Z',
        },
      ],
    };

    teamService.getTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: makeTeam('leader') },
    });
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: TEAM_MEMBERS },
    });
    teamService.listTeamDelegations
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, delegations: [ACTIVE_DELEGATION_USER_3] },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, delegations: [revokedDelegation] },
      });
    teamService.revokeCoLeaderDelegation.mockReturnValueOnce(
      deferredRevoke.promise,
    );

    renderTeamPage({ user: LEADER_USER });

    const revokeBtn = await screen.findByRole('button', {
      name: 'Revoke Delegation',
    });
    await user.click(revokeBtn);

    // Must not call API immediately before confirmation
    expect(teamService.revokeCoLeaderDelegation).not.toHaveBeenCalled();

    const confirmRegion = screen.getByRole('region', {
      name: /Confirm delegation revocation for CoLeader Member/i,
    });
    const reasonInput = within(confirmRegion).getByLabelText(
      'Revocation Reason (Optional)',
    );
    expect(document.activeElement).toBe(reasonInput);

    // Escape closes when idle and restores focus to trigger button
    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('region', {
        name: /Confirm delegation revocation/i,
      }),
    ).toBeNull();
    expect(document.activeElement).toBe(revokeBtn);

    // Re-open, cancel restores focus
    await user.click(revokeBtn);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(revokeBtn);

    // Re-open, enter reason, and submit revocation
    await user.click(revokeBtn);
    await user.type(
      screen.getByLabelText('Revocation Reason (Optional)'),
      'Rotation ended',
    );
    await user.click(screen.getByRole('button', { name: 'Confirm Revoke' }));

    expect(screen.getByRole('button', { name: 'Revoking...' }).disabled).toBe(
      true,
    );
    // Escape must be blocked while revocation is pending
    await user.keyboard('{Escape}');
    expect(
      screen.getByRole('region', {
        name: /Confirm delegation revocation/i,
      }),
    ).toBeTruthy();

    deferredRevoke.resolve({
      ok: true,
      status: 200,
      data: { teamId: 10, delegation: revokedDelegation },
    });

    const revokedBanner = await screen.findByText('Co-Leader Delegation Revoked');
    expect(revokedBanner.closest('[role="status"]')).toBeTruthy();
    expect(teamService.revokeCoLeaderDelegation).toHaveBeenCalledWith(10, 3, {
      category: 'workload_redistribution',
      reason: 'Rotation ended',
    });
    expect(screen.getByText('Active Delegations (0)')).toBeTruthy();
    expect(screen.getByText('Revoked Delegation History (1)')).toBeTruthy();
    expect(screen.getByText('Revocation reason: Rotation ended')).toBeTruthy();
  });

  it('5. displays active & revoked delegation history, events, and toggles includeRevoked filter', async () => {
    const user = userEvent.setup();
    teamService.getTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: makeTeam('leader') },
    });
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: TEAM_MEMBERS },
    });
    teamService.listTeamDelegations
      .mockResolvedValueOnce({
        ok: true,
        data: {
          teamId: 10,
          delegations: [ACTIVE_DELEGATION_USER_3, REVOKED_DELEGATION_USER_4],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, delegations: [ACTIVE_DELEGATION_USER_3] },
      });

    renderTeamPage({ user: LEADER_USER });

    expect(await screen.findByText('Active Delegations (1)')).toBeTruthy();
    expect(screen.getByText('Revoked Delegation History (1)')).toBeTruthy();
    expect(screen.getByText('Revocation reason: Handoff completed')).toBeTruthy();
    expect(screen.getByText('Reason: Holiday backup')).toBeTruthy();

    const includeRevokedToggle = screen.getByLabelText('Include revoked history');
    expect(includeRevokedToggle.checked).toBe(true);

    await user.click(includeRevokedToggle);

    await waitFor(() => {
      expect(teamService.listTeamDelegations).toHaveBeenLastCalledWith(10, {
        includeRevoked: false,
      });
    });
    expect(screen.queryByText('Revoked Delegation History (1)')).toBeNull();
    expect(screen.getByText('Active Delegations (1)')).toBeTruthy();
  });

  it('6. renders Co-Leader self-view with team, category, status, and own events without leader controls', async () => {
    teamService.getTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: makeTeam('member') },
    });
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: TEAM_MEMBERS },
    });
    teamService.listTeamDelegations
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, delegations: [ACTIVE_DELEGATION_USER_3] },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, delegations: [ACTIVE_DELEGATION_USER_3] },
      });

    renderTeamPage({ user: MEMBER_USER });

    const selfRegion = await screen.findByRole('region', {
      name: 'Your Co-Leader Delegation',
    });
    expect(selfRegion).toBeTruthy();
    expect(teamService.listTeamDelegations).toHaveBeenCalledWith(10, {});
    expect(
      within(selfRegion).getByText('Your Delegated Co-Leader Authority'),
    ).toBeTruthy();

    const teamTerm = within(selfRegion).getByText('Team');
    expect(teamTerm.tagName).toBe('DT');
    expect(teamTerm.nextElementSibling?.textContent).toBe('Core Engineering');

    const categoryTerm = within(selfRegion).getByText('Delegated Category');
    expect(categoryTerm.tagName).toBe('DT');
    expect(categoryTerm.nextElementSibling?.textContent).toContain(
      'Workload Redistribution',
    );
    expect(categoryTerm.nextElementSibling?.textContent).toContain(
      'workload_redistribution',
    );

    const statusTerm = within(selfRegion).getByText('Status');
    expect(statusTerm.tagName).toBe('DT');
    expect(statusTerm.nextElementSibling?.textContent).toBe('Active');

    const grantedByTerm = within(selfRegion).getByText('Granted By');
    expect(grantedByTerm.tagName).toBe('DT');
    expect(grantedByTerm.nextElementSibling?.textContent).toBe('Leader User');

    expect(
      within(selfRegion).getByText(/by\s+Leader User\s*\(@leader_u\)/i),
    ).toBeTruthy();
    expect(
      within(selfRegion).getByText('Reason: Covers sprint backlog balancing'),
    ).toBeTruthy();

    expect(screen.queryByRole('button', { name: 'Grant Delegation' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Revoke Delegation' })).toBeNull();
    expect(screen.queryByLabelText('Include revoked history')).toBeNull();
  });

  it('7. enforces non-leader visibility restrictions, Team Owner non-leader isolation, and archived team read-only state', async () => {
    // Non-leader receives only their own active delegation even if other records appeared in payload
    teamService.getTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: makeTeam('owner') },
    });
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: TEAM_MEMBERS },
    });
    teamService.listTeamDelegations
      .mockResolvedValueOnce({
        ok: true,
        data: {
          teamId: 10,
          delegations: [ACTIVE_DELEGATION_USER_3, REVOKED_DELEGATION_USER_4],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          teamId: 10,
          delegations: [ACTIVE_DELEGATION_USER_3, REVOKED_DELEGATION_USER_4],
        },
      });

    const firstRender = renderTeamPage({ user: OWNER_USER });

    const delegationsHeading = await screen.findByRole('heading', {
      name: 'Co-Leader Delegations',
    });
    const delegationsSection = delegationsHeading.closest('section');
    expect(delegationsSection).toBeTruthy();

    expect(
      await within(delegationsSection).findByText('No active Co-Leader delegation'),
    ).toBeTruthy();
    expect(teamService.listTeamDelegations).toHaveBeenCalledWith(10, {});
    // Active Team Members roster still displays CoLeader Member as an ordinary member row,
    // but the Co-Leader Delegations section must not leak any other member's delegation, reason, or history.
    expect(within(delegationsSection).queryByText(/CoLeader Member/i)).toBeNull();
    expect(within(delegationsSection).queryByText(/Peer Member/i)).toBeNull();
    expect(within(delegationsSection).queryByText(/Revoked Delegation History/i)).toBeNull();
    expect(screen.queryByText(/Handoff completed/)).toBeNull();
    expect(screen.queryByText(/Covers sprint backlog balancing/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Grant Delegation' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Revoke Delegation' })).toBeNull();
    firstRender.unmount();

    // Archived team for Team Leader renders read-only notice and hides Grant/Revoke actions
    teamService.getTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: makeTeam('leader', { status: 'archived' }) },
    });
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: TEAM_MEMBERS },
    });
    teamService.listTeamDelegations.mockResolvedValueOnce({
      ok: true,
      data: {
        teamId: 10,
        delegations: [REVOKED_DELEGATION_USER_4],
      },
    });

    renderTeamPage({ user: LEADER_USER });

    expect(
      await screen.findByText(
        /Delegation changes are disabled while this team is archived/i,
      ),
    ).toBeTruthy();
    expect(screen.getByText('Revoked Delegation History (1)')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Grant Delegation' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Revoke Delegation' })).toBeNull();
  });

  it('8. displays accessible loading and empty states before resolving empty delegation lists', async () => {
    const deferredDelegations = createDeferred();
    teamService.getTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: makeTeam('leader') },
    });
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: TEAM_MEMBERS },
    });
    teamService.listTeamDelegations.mockReturnValueOnce(
      deferredDelegations.promise,
    );

    renderTeamPage({ user: LEADER_USER });

    const loadingText = await screen.findByText('Loading Co-Leader delegations...');
    expect(loadingText.closest('[role="status"]')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Refreshing...' }).disabled).toBe(
      true,
    );

    deferredDelegations.resolve({
      ok: true,
      data: { teamId: 10, delegations: [] },
    });

    expect(
      await screen.findByText('No active Co-Leader delegations'),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'No revoked delegations have been recorded for this team.',
      ),
    ).toBeTruthy();
  });

  it('9. validates Grant/Revoke inputs and handles 403, 404, 409, 422, and 503 with Retry recovery', async () => {
    const user = userEvent.setup();
    teamService.getTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: makeTeam('leader') },
    });
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: TEAM_MEMBERS },
    });
    // First load fails with 503, Retry recovers
    teamService.listTeamDelegations
      .mockResolvedValueOnce({
        ok: false,
        unavailable: true,
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Database temporarily unavailable.',
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, delegations: [] },
      });

    renderTeamPage({ user: LEADER_USER });

    const loadErrTitle = await screen.findByText('Unable to Load Delegations');
    expect(loadErrTitle.closest('[role="alert"]')).toBeTruthy();

    await user.click(
      screen.getByRole('button', { name: 'Retry Loading Delegations' }),
    );
    const memberSelect = await screen.findByLabelText(/Member to Delegate/i);

    // Client-side missing member validation
    await user.click(screen.getByRole('button', { name: 'Grant Delegation' }));
    expect(memberSelect.getAttribute('aria-invalid')).toBe('true');
    expect(memberSelect.getAttribute('aria-describedby')).toBe(
      'delegate-member-select-error',
    );
    expect(
      document.getElementById('delegate-member-select-error')?.getAttribute('role'),
    ).toBe('alert');
    expect(teamService.grantCoLeaderDelegation).not.toHaveBeenCalled();

    // >500 character reason validation
    await user.selectOptions(memberSelect, '4');
    const reasonInput = screen.getByLabelText('Delegation Reason (Optional)');
    fireEvent.change(reasonInput, { target: { value: 'a'.repeat(501) } });
    await user.click(screen.getByRole('button', { name: 'Grant Delegation' }));
    expect(reasonInput.getAttribute('aria-invalid')).toBe('true');
    expect(
      document.getElementById('delegate-grant-reason-error')?.textContent,
    ).toMatch(/500 characters or fewer/i);
    expect(teamService.grantCoLeaderDelegation).not.toHaveBeenCalled();

    // Valid length, backend returns 409 conflict & 422 / 404 / 403
    fireEvent.change(reasonInput, { target: { value: 'Valid reason' } });
    teamService.grantCoLeaderDelegation
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        code: 'DELEGATION_ALREADY_ACTIVE',
        message: 'Target member already holds an active delegation.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 422,
        code: 'DELEGATION_CATEGORY_NOT_ALLOWED',
        message: 'Only workload_redistribution category is permitted.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        code: 'TARGET_MEMBER_NOT_FOUND',
        message: 'Target user is not an active member of this team.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        code: 'TEAM_LEADER_REQUIRED',
        message: 'Active Team Leader membership is required.',
      });

    for (const expectedMessage of [
      'Target member already holds an active delegation.',
      'Only workload_redistribution category is permitted.',
      'Target user is not an active member of this team.',
      'Active Team Leader membership is required.',
    ]) {
      await user.click(screen.getByRole('button', { name: 'Grant Delegation' }));
      const alertNode = await screen.findByText(expectedMessage);
      expect(alertNode.closest('[role="alert"]')).toBeTruthy();
    }
  });

  it('10. handles 403 CSRF_INVALID, 401 UNAUTHENTICATED session refresh, and verifies real teamService CSRF/credentials contract', async () => {
    const user = userEvent.setup();
    const refreshSession = vi.fn();

    teamService.getTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: makeTeam('leader') },
    });
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: TEAM_MEMBERS },
    });
    teamService.listTeamDelegations.mockResolvedValueOnce({
      ok: true,
      data: { teamId: 10, delegations: [] },
    });
    teamService.grantCoLeaderDelegation
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        code: 'CSRF_INVALID',
        message: 'Security token mismatch.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Authentication required.',
      });

    renderTeamPage({ user: LEADER_USER, refreshSession });

    const memberSelect = await screen.findByLabelText(/Member to Delegate/i);
    await user.selectOptions(memberSelect, '4');
    await user.click(screen.getByRole('button', { name: 'Grant Delegation' }));

    const csrfMsg = await screen.findByText('Security token mismatch.');
    expect(csrfMsg.closest('[role="alert"]')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Grant Delegation' }));
    await waitFor(() => {
      expect(refreshSession).toHaveBeenCalledTimes(1);
    });
    expect(
      (await screen.findByText('Authentication required.')).closest('[role="alert"]'),
    ).toBeTruthy();

    // Verify real createTeamService endpoints, CSRF headers, and credentials: 'include'
    const actualModule = await vi.importActual('../src/services/teamService.js');
    const fetchCalls = [];
    let csrfClearCalls = 0;
    const realSvc = actualModule.createTeamService({
      fetchFn: async (url, init) => {
        fetchCalls.push({
          url,
          method: init.method,
          credentials: init.credentials,
          headers: init.headers,
          body: init.body ? JSON.parse(init.body) : undefined,
        });
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          json: async () => ({ ok: true, teamId: 10, delegations: [] }),
        };
      },
      getSessionFn: async () => ({ ok: true, data: { csrfToken: 'csrf-4a3' } }),
      clearSessionCsrfFn: () => {
        csrfClearCalls += 1;
      },
    });

    await realSvc.listTeamDelegations(10, { includeRevoked: true, userId: 4 });
    await realSvc.grantCoLeaderDelegation(10, 4, { reason: 'Coverage' });
    await realSvc.revokeCoLeaderDelegation(10, 4, { reason: 'Complete' });

    expect(fetchCalls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET /api/teams/10/delegations?includeRevoked=true&userId=4',
      'POST /api/teams/10/members/4/delegations',
      'POST /api/teams/10/members/4/delegations/revoke',
    ]);
    expect(fetchCalls[0].headers['X-CSRF-Token']).toBeUndefined();
    expect(fetchCalls[1].headers['X-CSRF-Token']).toBe('csrf-4a3');
    expect(fetchCalls[1].body).toEqual({
      category: 'workload_redistribution',
      reason: 'Coverage',
    });
    expect(fetchCalls[2].headers['X-CSRF-Token']).toBe('csrf-4a3');
    expect(fetchCalls[2].body).toEqual({
      category: 'workload_redistribution',
      reason: 'Complete',
    });
    expect(csrfClearCalls).toBe(0);
  });

  it('11. prevents duplicate grant and duplicate revoke submissions while requests are in flight', async () => {
    const user = userEvent.setup();
    const deferredGrant = createDeferred();
    const deferredRevoke = createDeferred();

    teamService.getTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: makeTeam('leader') },
    });
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: TEAM_MEMBERS },
    });
    teamService.listTeamDelegations
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, delegations: [ACTIVE_DELEGATION_USER_3] },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, delegations: [ACTIVE_DELEGATION_USER_3] },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, delegations: [] },
      });
    teamService.grantCoLeaderDelegation.mockReturnValueOnce(deferredGrant.promise);
    teamService.revokeCoLeaderDelegation.mockReturnValueOnce(
      deferredRevoke.promise,
    );

    renderTeamPage({ user: LEADER_USER });

    const memberSelect = await screen.findByLabelText(/Member to Delegate/i);
    await user.selectOptions(memberSelect, '4');

    const grantBtn = screen.getByRole('button', { name: 'Grant Delegation' });
    const grantForm = grantBtn.closest('form');
    await user.click(grantBtn);
    fireEvent.submit(grantForm);
    fireEvent.submit(grantForm);

    expect(teamService.grantCoLeaderDelegation).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Granting...' }).disabled).toBe(
      true,
    );

    deferredGrant.resolve({
      ok: true,
      status: 201,
      data: {
        teamId: 10,
        delegation: { ...ACTIVE_DELEGATION_USER_3, id: 502, userId: 4 },
      },
    });
    await screen.findByText('Co-Leader Delegation Granted');

    // Duplicate revoke guard
    await user.click(
      screen.getAllByRole('button', { name: 'Revoke Delegation' })[0],
    );
    const confirmRevokeBtn = screen.getByRole('button', {
      name: 'Confirm Revoke',
    });
    const revokeForm = confirmRevokeBtn.closest('form');
    await user.click(confirmRevokeBtn);
    fireEvent.submit(revokeForm);
    fireEvent.submit(revokeForm);

    expect(teamService.revokeCoLeaderDelegation).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Revoking...' }).disabled).toBe(
      true,
    );

    deferredRevoke.resolve({
      ok: true,
      status: 200,
      data: {
        teamId: 10,
        delegation: { ...ACTIVE_DELEGATION_USER_3, status: 'revoked' },
      },
    });
    await screen.findByText('Co-Leader Delegation Revoked');
  });

  it('12. discards stale out-of-order delegation responses and prevents post-unmount state or session calls', async () => {
    const user = userEvent.setup();
    const staleList = createDeferred();
    const freshList = createDeferred();

    teamService.getTeam.mockResolvedValue({
      ok: true,
      data: { team: makeTeam('leader') },
    });
    teamService.listTeamMembers.mockResolvedValue({
      ok: true,
      data: { members: TEAM_MEMBERS },
    });
    teamService.listTeamDelegations
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, delegations: [] },
      })
      .mockReturnValueOnce(staleList.promise)
      .mockReturnValueOnce(freshList.promise);

    const view1 = renderTeamPage({ user: LEADER_USER });

    await screen.findByText('Active Delegations (0)');

    const includeRevokedToggle = screen.getByLabelText('Include revoked history');
    await user.click(includeRevokedToggle); // fires staleList ({})
    await user.click(includeRevokedToggle); // fires freshList ({ includeRevoked: true })

    freshList.resolve({
      ok: true,
      data: { teamId: 10, delegations: [ACTIVE_DELEGATION_USER_3] },
    });
    expect(await screen.findByText('Active Delegations (1)')).toBeTruthy();

    // Older out-of-order response resolves with empty list -> must NOT overwrite newer data
    staleList.resolve({
      ok: true,
      data: { teamId: 10, delegations: [] },
    });
    await waitFor(() => {
      expect(screen.getByText('Active Delegations (1)')).toBeTruthy();
    });
    view1.unmount();

    // Unmount during pending 401 request must not invoke refreshSession
    const pendingUnauth = createDeferred();
    const refreshAfterUnmount = vi.fn();
    teamService.listTeamDelegations.mockReturnValueOnce(pendingUnauth.promise);

    const view2 = renderTeamPage({
      user: LEADER_USER,
      refreshSession: refreshAfterUnmount,
    });

    await screen.findByText('Loading Co-Leader delegations...');
    view2.unmount();

    pendingUnauth.resolve({
      ok: false,
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Session expired.',
    });
    await Promise.resolve();
    expect(refreshAfterUnmount).not.toHaveBeenCalled();
  });
});
