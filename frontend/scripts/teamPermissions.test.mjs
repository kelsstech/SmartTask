import test from 'node:test';
import assert from 'node:assert/strict';

import {
  canAppointInitialTeamLeader,
  canArchiveTeam,
  canChangeTeamMemberRole,
  canLeaveTeam,
  canManageTeamInvitations,
  canRemoveTeamMember,
  canUpdateTeamSettings,
  canViewTeamActivity,
  countActiveTeamLeaders,
  getTeamCapabilities,
  getTeamRoleSummary,
  isTeamLeader,
  isTeamOwner,
  TEAM_ROLES,
} from '../src/utils/teamPermissions.js';

function buildTeam({
  id = 10,
  ownerUserId = 1,
  status = 'active',
  actorUserId = 1,
  teamRole = TEAM_ROLES.MEMBER,
  isOwner = actorUserId === ownerUserId,
  isTeamLeaderFlag = teamRole === TEAM_ROLES.LEADER,
  membershipStatus = 'active',
} = {}) {
  return {
    id,
    name: 'Core Engineering',
    slug: 'core-engineering',
    ownerUserId,
    status,
    membership: {
      id: 100 + actorUserId,
      userId: actorUserId,
      teamRole,
      status: membershipStatus,
      isOwner,
      isTeamLeader: membershipStatus === 'active' && isTeamLeaderFlag,
    },
  };
}

const OWNER_MEMBER_ROW = {
  userId: 1,
  teamRole: TEAM_ROLES.MEMBER,
  status: 'active',
  isOwner: true,
  isTeamLeader: false,
};

const LEADER_ROW = {
  userId: 2,
  teamRole: TEAM_ROLES.LEADER,
  status: 'active',
  isOwner: false,
  isTeamLeader: true,
};

const SECOND_LEADER_ROW = {
  userId: 3,
  teamRole: TEAM_ROLES.LEADER,
  status: 'active',
  isOwner: false,
  isTeamLeader: true,
};

const REGULAR_MEMBER_ROW = {
  userId: 4,
  teamRole: TEAM_ROLES.MEMBER,
  status: 'active',
  isOwner: false,
  isTeamLeader: false,
};

test('teamPermissions keeps Team Owner distinct from Team Leader and models owner-only governance', () => {
  // Team with 0 active leaders: creator is Owner with teamRole = 'team_member'
  const ownerWithoutLeaderRole = buildTeam({
    ownerUserId: 1,
    actorUserId: 1,
    teamRole: TEAM_ROLES.MEMBER,
  });
  const zeroLeaderMembers = [OWNER_MEMBER_ROW, REGULAR_MEMBER_ROW];

  assert.equal(isTeamOwner(ownerWithoutLeaderRole, 1), true);
  assert.equal(isTeamLeader(ownerWithoutLeaderRole), false);
  assert.equal(countActiveTeamLeaders(zeroLeaderMembers), 0);

  const summary = getTeamRoleSummary(ownerWithoutLeaderRole, 1);
  assert.equal(summary.isOwner, true);
  assert.equal(summary.isTeamLeader, false);
  assert.equal(summary.primaryLabel, 'Team Owner · Team Member');

  // Owner-only permissions allowed (including initial leader appointment when 0 leaders exist)
  assert.equal(canUpdateTeamSettings(ownerWithoutLeaderRole, 1), true);
  assert.equal(canArchiveTeam(ownerWithoutLeaderRole, 1), true);
  assert.equal(
    canAppointInitialTeamLeader(ownerWithoutLeaderRole, {
      members: zeroLeaderMembers,
      currentUserId: 1,
    }),
    true,
  );
  assert.equal(canManageTeamInvitations(ownerWithoutLeaderRole, 1), true);
  assert.equal(canViewTeamActivity(ownerWithoutLeaderRole), true);

  // Owner without team_leader role cannot change member roles or remove members or leave team
  assert.equal(
    canChangeTeamMemberRole(ownerWithoutLeaderRole, REGULAR_MEMBER_ROW, {
      members: zeroLeaderMembers,
      currentUserId: 1,
    }),
    false,
  );
  assert.equal(
    canRemoveTeamMember(ownerWithoutLeaderRole, REGULAR_MEMBER_ROW, {
      members: zeroLeaderMembers,
      currentUserId: 1,
    }),
    false,
  );
  assert.equal(
    canLeaveTeam(ownerWithoutLeaderRole, {
      members: zeroLeaderMembers,
      currentUserId: 1,
    }),
    false,
  );

  // Once an active leader exists, appointInitialLeader becomes false
  const withOneLeader = [OWNER_MEMBER_ROW, LEADER_ROW, REGULAR_MEMBER_ROW];
  assert.equal(
    canAppointInitialTeamLeader(ownerWithoutLeaderRole, {
      members: withOneLeader,
      currentUserId: 1,
    }),
    false,
  );
});

test('teamPermissions models non-owner Team Leader operational permissions and owner/last-leader protections', () => {
  const nonOwnerLeader = buildTeam({
    ownerUserId: 1,
    actorUserId: 2,
    teamRole: TEAM_ROLES.LEADER,
  });
  const oneLeaderMembers = [OWNER_MEMBER_ROW, LEADER_ROW, REGULAR_MEMBER_ROW];
  const twoLeaderMembers = [
    OWNER_MEMBER_ROW,
    LEADER_ROW,
    SECOND_LEADER_ROW,
    REGULAR_MEMBER_ROW,
  ];

  // Non-owner Team Leader cannot update settings, archive, or appoint initial leader
  assert.equal(isTeamOwner(nonOwnerLeader, 2), false);
  assert.equal(isTeamLeader(nonOwnerLeader), true);
  assert.equal(canUpdateTeamSettings(nonOwnerLeader, 2), false);
  assert.equal(canArchiveTeam(nonOwnerLeader, 2), false);
  assert.equal(
    canAppointInitialTeamLeader(nonOwnerLeader, {
      members: oneLeaderMembers,
      currentUserId: 2,
    }),
    false,
  );

  // Leader can manage invitations & view activity
  assert.equal(canManageTeamInvitations(nonOwnerLeader, 2), true);
  assert.equal(canViewTeamActivity(nonOwnerLeader), true);

  // Leader can promote/remove ordinary member, but NEVER change Owner role or remove Owner
  assert.equal(
    canChangeTeamMemberRole(nonOwnerLeader, REGULAR_MEMBER_ROW, {
      members: oneLeaderMembers,
      currentUserId: 2,
    }),
    true,
  );
  assert.equal(
    canRemoveTeamMember(nonOwnerLeader, REGULAR_MEMBER_ROW, {
      members: oneLeaderMembers,
      currentUserId: 2,
    }),
    true,
  );
  assert.equal(
    canChangeTeamMemberRole(nonOwnerLeader, OWNER_MEMBER_ROW, {
      members: twoLeaderMembers,
      currentUserId: 2,
    }),
    false,
  );
  assert.equal(
    canRemoveTeamMember(nonOwnerLeader, OWNER_MEMBER_ROW, {
      members: twoLeaderMembers,
      currentUserId: 2,
    }),
    false,
  );

  // Self-removal is disallowed; last active Team Leader cannot leave or be demoted
  assert.equal(
    canRemoveTeamMember(nonOwnerLeader, LEADER_ROW, {
      members: twoLeaderMembers,
      currentUserId: 2,
    }),
    false,
  );
  assert.equal(
    canLeaveTeam(nonOwnerLeader, {
      members: oneLeaderMembers,
      currentUserId: 2,
    }),
    false,
  );
  assert.equal(
    canChangeTeamMemberRole(nonOwnerLeader, LEADER_ROW, {
      members: oneLeaderMembers,
      currentUserId: 2,
    }),
    false,
  );

  // With 2 active leaders, non-owner leader can leave and demote another leader
  assert.equal(
    canLeaveTeam(nonOwnerLeader, {
      members: twoLeaderMembers,
      currentUserId: 2,
    }),
    true,
  );
  assert.equal(
    canChangeTeamMemberRole(nonOwnerLeader, SECOND_LEADER_ROW, {
      members: twoLeaderMembers,
      currentUserId: 2,
    }),
    true,
  );
});

test('teamPermissions models ordinary member permissions and archived-team restrictions', () => {
  const ordinaryMemberTeam = buildTeam({
    ownerUserId: 1,
    actorUserId: 4,
    teamRole: TEAM_ROLES.MEMBER,
  });
  const members = [OWNER_MEMBER_ROW, LEADER_ROW, REGULAR_MEMBER_ROW];

  const caps = getTeamCapabilities(ordinaryMemberTeam, {
    members,
    currentUserId: 4,
  });
  assert.deepEqual(caps, {
    isActive: true,
    isArchived: false,
    isOwner: false,
    isTeamLeader: false,
    isActiveMember: true,
    canViewActivity: true,
    canUpdateSettings: false,
    canArchive: false,
    canAppointInitialLeader: false,
    canManageInvitations: false,
    canLeave: true,
  });

  assert.equal(
    canChangeTeamMemberRole(ordinaryMemberTeam, REGULAR_MEMBER_ROW, {
      members,
      currentUserId: 4,
    }),
    false,
  );
  assert.equal(
    canRemoveTeamMember(ordinaryMemberTeam, OWNER_MEMBER_ROW, {
      members,
      currentUserId: 4,
    }),
    false,
  );

  // Archived team denies every mutation and activity view
  const archivedOwnerTeam = buildTeam({
    ownerUserId: 1,
    actorUserId: 1,
    teamRole: TEAM_ROLES.LEADER,
    status: 'archived',
  });
  const archivedCaps = getTeamCapabilities(archivedOwnerTeam, {
    activeLeaderCount: 0,
    currentUserId: 1,
  });
  assert.equal(archivedCaps.isArchived, true);
  assert.equal(archivedCaps.canViewActivity, false);
  assert.equal(archivedCaps.canUpdateSettings, false);
  assert.equal(archivedCaps.canArchive, false);
  assert.equal(archivedCaps.canAppointInitialLeader, false);
  assert.equal(archivedCaps.canManageInvitations, false);
  assert.equal(archivedCaps.canLeave, false);
});
