/*
 * Pure UI permission and role presentation helpers for SmartTask Teams.
 * Backend authorization remains authoritative for every request.
 */

export const TEAM_ROLES = Object.freeze({
  LEADER: 'team_leader',
  MEMBER: 'team_member',
});

export const TEAM_STATUSES = Object.freeze({
  ACTIVE: 'active',
  ARCHIVED: 'archived',
});

export const INVITATION_PROPOSED_ROLES = Object.freeze([
  TEAM_ROLES.MEMBER,
  TEAM_ROLES.LEADER,
]);

export const INVITATION_STATUSES = Object.freeze([
  'pending',
  'accepted',
  'declined',
  'revoked',
  'expired',
]);

export const ACTIVITY_CATEGORIES = Object.freeze([
  'team_membership',
  'project_membership',
  'delegation',
  'task',
]);

function extractMembership(teamOrMembership) {
  if (!teamOrMembership || typeof teamOrMembership !== 'object') {
    return null;
  }
  if (
    teamOrMembership.membership &&
    typeof teamOrMembership.membership === 'object'
  ) {
    return teamOrMembership.membership;
  }
  return teamOrMembership;
}

function toPositiveId(value) {
  if (value === null || value === undefined) {
    return null;
  }
  const num = Number(value);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

export function isTeamActive(team) {
  return Boolean(team && team.status === TEAM_STATUSES.ACTIVE);
}

export function isTeamArchived(team) {
  return Boolean(team && team.status === TEAM_STATUSES.ARCHIVED);
}

export function isActiveTeamMember(teamOrMembership) {
  const membership = extractMembership(teamOrMembership);
  return Boolean(membership && membership.status === 'active');
}

export function isTeamOwner(teamOrMember, currentUserId = null) {
  if (!teamOrMember || typeof teamOrMember !== 'object') {
    return false;
  }

  if (teamOrMember.membership?.isOwner === true || teamOrMember.isOwner === true) {
    return true;
  }

  const ownerId = toPositiveId(teamOrMember.ownerUserId);
  const actorId = toPositiveId(
    currentUserId ?? teamOrMember.userId ?? teamOrMember.membership?.userId,
  );
  return ownerId !== null && actorId !== null && ownerId === actorId;
}

export function isTeamLeader(teamOrMembership) {
  const membership = extractMembership(teamOrMembership);
  if (!membership || membership.status !== 'active') {
    return false;
  }
  return (
    membership.isTeamLeader === true ||
    membership.teamRole === TEAM_ROLES.LEADER
  );
}

export function countActiveTeamLeaders(members = []) {
  if (!Array.isArray(members)) {
    return 0;
  }
  return members.reduce(
    (count, member) => (isTeamLeader(member) ? count + 1 : count),
    0,
  );
}

function resolveActiveLeaderCount(members, explicitCount) {
  if (Number.isInteger(explicitCount) && explicitCount >= 0) {
    return explicitCount;
  }
  if (Array.isArray(members)) {
    return countActiveTeamLeaders(members);
  }
  return null;
}

export function getTeamRoleSummary(teamOrMember, currentUserId = null) {
  const membership = extractMembership(teamOrMember);
  const owner = isTeamOwner(teamOrMember, currentUserId);
  const leader = isTeamLeader(membership);
  const role = membership?.teamRole || TEAM_ROLES.MEMBER;

  const badges = [];
  if (owner) {
    badges.push({ key: 'owner', label: 'Team Owner', variant: 'blue' });
  }
  if (leader) {
    badges.push({ key: 'leader', label: 'Team Leader', variant: 'green' });
  } else {
    badges.push({ key: 'member', label: 'Team Member', variant: 'neutral' });
  }

  const primaryLabel = owner
    ? leader
      ? 'Team Owner · Team Leader'
      : 'Team Owner · Team Member'
    : leader
      ? 'Team Leader'
      : 'Team Member';

  return {
    isOwner: owner,
    isTeamLeader: leader,
    teamRole: role,
    primaryLabel,
    badges,
  };
}

export function canViewTeamActivity(team) {
  return isTeamActive(team) && isActiveTeamMember(team);
}

export function canUpdateTeamSettings(team, currentUserId = null) {
  return (
    isTeamActive(team) &&
    isActiveTeamMember(team) &&
    isTeamOwner(team, currentUserId)
  );
}

export function canArchiveTeam(team, currentUserId = null) {
  return (
    isTeamActive(team) &&
    isActiveTeamMember(team) &&
    isTeamOwner(team, currentUserId)
  );
}

export function canAppointInitialTeamLeader(
  team,
  { members = null, activeLeaderCount = null, currentUserId = null } = {},
) {
  if (
    !isTeamActive(team) ||
    !isActiveTeamMember(team) ||
    !isTeamOwner(team, currentUserId)
  ) {
    return false;
  }

  const leaderCount = resolveActiveLeaderCount(members, activeLeaderCount);
  if (leaderCount === null) {
    return false;
  }

  return leaderCount === 0;
}

export function canManageTeamInvitations(team, currentUserId = null) {
  if (!isTeamActive(team) || !isActiveTeamMember(team)) {
    return false;
  }
  return isTeamOwner(team, currentUserId) || isTeamLeader(team);
}

export function canChangeTeamMemberRole(
  actorTeam,
  targetMember,
  { members = null, activeLeaderCount = null, currentUserId = null } = {},
) {
  // Operational role management is strictly Team Leader only (never Owner alone).
  if (!isTeamActive(actorTeam) || !isTeamLeader(actorTeam)) {
    return false;
  }

  if (!isActiveTeamMember(targetMember)) {
    return false;
  }

  const targetUserId = toPositiveId(targetMember?.userId);
  const ownerUserId = toPositiveId(actorTeam?.ownerUserId);
  if (
    targetMember?.isOwner === true ||
    (ownerUserId !== null && targetUserId === ownerUserId)
  ) {
    return false;
  }

  if (isTeamLeader(targetMember)) {
    const leaderCount = resolveActiveLeaderCount(members, activeLeaderCount);
    if (leaderCount !== null && leaderCount <= 1) {
      return false;
    }
  }

  const actorId = toPositiveId(currentUserId ?? actorTeam?.membership?.userId);
  if (actorId !== null && targetUserId === actorId && isTeamLeader(targetMember)) {
    const leaderCount = resolveActiveLeaderCount(members, activeLeaderCount);
    if (leaderCount === null || leaderCount <= 1) {
      return false;
    }
  }

  return true;
}

export function canRemoveTeamMember(
  actorTeam,
  targetMember,
  { members = null, activeLeaderCount = null, currentUserId = null } = {},
) {
  // Member removal is strictly Team Leader only (never Owner alone).
  if (!isTeamActive(actorTeam) || !isTeamLeader(actorTeam)) {
    return false;
  }

  if (!isActiveTeamMember(targetMember)) {
    return false;
  }

  const targetUserId = toPositiveId(targetMember?.userId);
  const actorUserId = toPositiveId(
    currentUserId ?? actorTeam?.membership?.userId,
  );
  if (actorUserId !== null && targetUserId === actorUserId) {
    return false;
  }

  const ownerUserId = toPositiveId(actorTeam?.ownerUserId);
  if (
    targetMember?.isOwner === true ||
    (ownerUserId !== null && targetUserId === ownerUserId)
  ) {
    return false;
  }

  if (isTeamLeader(targetMember)) {
    const leaderCount = resolveActiveLeaderCount(members, activeLeaderCount);
    if (leaderCount !== null && leaderCount <= 1) {
      return false;
    }
  }

  return true;
}

export function canLeaveTeam(
  team,
  { members = null, activeLeaderCount = null, currentUserId = null } = {},
) {
  if (!isTeamActive(team) || !isActiveTeamMember(team)) {
    return false;
  }

  if (isTeamOwner(team, currentUserId)) {
    return false;
  }

  if (isTeamLeader(team)) {
    const leaderCount = resolveActiveLeaderCount(members, activeLeaderCount);
    if (leaderCount === null || leaderCount <= 1) {
      return false;
    }
  }

  return true;
}

export function getTeamCapabilities(
  team,
  { members = null, activeLeaderCount = null, currentUserId = null } = {},
) {
  return {
    isActive: isTeamActive(team),
    isArchived: isTeamArchived(team),
    isOwner: isTeamOwner(team, currentUserId),
    isTeamLeader: isTeamLeader(team),
    isActiveMember: isActiveTeamMember(team),
    canViewActivity: canViewTeamActivity(team),
    canUpdateSettings: canUpdateTeamSettings(team, currentUserId),
    canArchive: canArchiveTeam(team, currentUserId),
    canAppointInitialLeader: canAppointInitialTeamLeader(team, {
      members,
      activeLeaderCount,
      currentUserId,
    }),
    canManageInvitations: canManageTeamInvitations(team, currentUserId),
    canLeave: canLeaveTeam(team, {
      members,
      activeLeaderCount,
      currentUserId,
    }),
  };
}
