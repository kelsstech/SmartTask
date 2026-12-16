/*
 * Pure validation, partitioning, formatting, and API-coordination helpers
 * for Co-Leader Delegation Management.
 * Backend authorization remains authoritative for every request.
 */

import { formatActivityTimestamp } from './teamActivityHelpers.js';
import {
  formatTeamDetailError,
  parseRouteTeamId,
  validateOptionalActionReason,
} from './teamDetailHelpers.js';
import { TEAM_ROLES } from './teamPermissions.js';

export const CO_LEADER_DELEGATION_CATEGORY = 'workload_redistribution';

export const DELEGATION_CATEGORY_LABELS = Object.freeze({
  workload_redistribution: 'Workload Redistribution',
});

export const DELEGATION_EVENT_LABELS = Object.freeze({
  granted: 'Granted',
  revoked: 'Revoked',
  auto_revoked: 'Auto-Revoked',
});

export function formatDelegationCategory(category) {
  if (typeof category !== 'string' || !category.trim()) {
    return 'Unknown Category';
  }
  const normalized = category.trim();
  return DELEGATION_CATEGORY_LABELS[normalized] || normalized;
}

export function formatDelegationEventType(eventType) {
  if (typeof eventType !== 'string' || !eventType.trim()) {
    return 'Updated';
  }
  const normalized = eventType.trim();
  return DELEGATION_EVENT_LABELS[normalized] || normalized;
}

export function formatDelegationTimestamp(isoString, timezone = 'UTC') {
  if (!isoString) {
    return null;
  }
  return formatActivityTimestamp(isoString, timezone);
}

export function formatDelegationPerson(displayName, username, userId = null) {
  if (displayName && username) {
    return `${displayName} (@${username})`;
  }
  if (displayName) {
    return displayName;
  }
  if (username) {
    return `@${username}`;
  }
  if (userId) {
    return `User #${userId}`;
  }
  return 'Unknown User';
}

export function formatDelegationError(res, fallbackMessage) {
  const base = formatTeamDetailError(
    res,
    fallbackMessage || 'Unable to process delegation request.',
  );

  if (res?.code === 'CSRF_INVALID') {
    return {
      ...base,
      variant: 'red',
      status: 403,
      code: 'CSRF_INVALID',
      message:
        res.message ||
        'Security token expired or invalid. Refresh the page and try again.',
    };
  }

  if (res?.status === 422 || res?.code === 'DELEGATION_CATEGORY_NOT_ALLOWED') {
    return {
      ...base,
      variant: 'red',
      status: res?.status || 422,
      code: res?.code || 'VALIDATION_ERROR',
      message:
        res?.message ||
        'Only workload_redistribution Co-Leader delegation is permitted.',
    };
  }

  return base;
}

export function validateGrantDelegationForm({
  targetUserId = '',
  category = CO_LEADER_DELEGATION_CATEGORY,
  reason = '',
} = {}) {
  const errors = {};
  const parsedUserId = parseRouteTeamId(targetUserId);
  if (!parsedUserId) {
    errors.targetUserId =
      'Select an active Team Member to grant Co-Leader delegation.';
  }

  const normalizedCategory =
    typeof category === 'string' ? category.trim() : '';
  if (normalizedCategory !== CO_LEADER_DELEGATION_CATEGORY) {
    errors.category =
      'Only workload_redistribution Co-Leader delegation is permitted.';
  }

  const reasonErr = validateOptionalActionReason(reason);
  if (reasonErr) {
    errors.reason = reasonErr;
  }

  return errors;
}

export function validateRevokeDelegationForm({
  category = CO_LEADER_DELEGATION_CATEGORY,
  reason = '',
} = {}) {
  const errors = {};
  const normalizedCategory =
    typeof category === 'string' ? category.trim() : '';
  if (normalizedCategory !== CO_LEADER_DELEGATION_CATEGORY) {
    errors.category =
      'Only workload_redistribution Co-Leader delegation is permitted.';
  }

  const reasonErr = validateOptionalActionReason(reason);
  if (reasonErr) {
    errors.reason = reasonErr;
  }

  return errors;
}

export function getEligibleDelegationCandidates(members = [], delegations = []) {
  if (!Array.isArray(members)) {
    return [];
  }

  const activeDelegatedUserIds = new Set(
    (Array.isArray(delegations) ? delegations : [])
      .filter(
        (d) =>
          d &&
          d.status === 'active' &&
          (!d.category || d.category === CO_LEADER_DELEGATION_CATEGORY),
      )
      .map((d) => Number(d.userId))
      .filter((id) => Number.isSafeInteger(id) && id > 0),
  );

  return members.filter((member) => {
    if (!member || member.status !== 'active') {
      return false;
    }
    if (member.teamRole === TEAM_ROLES.LEADER) {
      return false;
    }
    return !activeDelegatedUserIds.has(Number(member.userId));
  });
}

export function filterDelegationsForViewer(
  delegations = [],
  { isTeamLeader = false, currentUserId = null } = {},
) {
  if (!Array.isArray(delegations)) {
    return [];
  }

  if (isTeamLeader) {
    return delegations;
  }

  const parsedUserId = parseRouteTeamId(currentUserId);
  return delegations.filter(
    (item) =>
      item &&
      item.status === 'active' &&
      parsedUserId !== null &&
      Number(item.userId) === parsedUserId,
  );
}

export function partitionDelegations(
  delegations = [],
  { isTeamLeader = false, currentUserId = null } = {},
) {
  const scoped = filterDelegationsForViewer(delegations, {
    isTeamLeader,
    currentUserId,
  });

  if (!isTeamLeader) {
    return {
      activeDelegations: [],
      revokedDelegations: [],
      myActiveDelegation: scoped[0] || null,
    };
  }

  const activeDelegations = [];
  const revokedDelegations = [];
  for (const item of scoped) {
    if (item?.status === 'active') {
      activeDelegations.push(item);
    } else if (item) {
      revokedDelegations.push(item);
    }
  }

  return {
    activeDelegations,
    revokedDelegations,
    myActiveDelegation: null,
  };
}

export async function loadTeamDelegationsData({
  teamId,
  isTeamLeader = false,
  includeRevoked = true,
  currentUserId = null,
  listTeamDelegationsFn,
}) {
  const parsedTeamId = parseRouteTeamId(teamId);
  if (!parsedTeamId || typeof listTeamDelegationsFn !== 'function') {
    return {
      ok: false,
      error: formatDelegationError(null, 'Unable to load Co-Leader delegations.'),
    };
  }

  const query = isTeamLeader ? { includeRevoked: Boolean(includeRevoked) } : {};
  const res = await listTeamDelegationsFn(parsedTeamId, query);

  if (!res?.ok) {
    return {
      ok: false,
      error: formatDelegationError(res, 'Unable to load Co-Leader delegations.'),
    };
  }

  const rawDelegations = Array.isArray(res.data?.delegations)
    ? res.data.delegations
    : [];

  return {
    ok: true,
    teamId: res.data?.teamId ?? parsedTeamId,
    delegations: filterDelegationsForViewer(rawDelegations, {
      isTeamLeader,
      currentUserId,
    }),
  };
}

export async function submitGrantDelegationAction({
  teamId,
  targetUserId,
  category = CO_LEADER_DELEGATION_CATEGORY,
  reason = '',
  inFlightLock,
  grantCoLeaderDelegationFn,
}) {
  if (inFlightLock?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  const fieldErrors = validateGrantDelegationForm({
    targetUserId,
    category,
    reason,
  });
  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  const parsedTargetUserId = parseRouteTeamId(targetUserId);
  if (inFlightLock) {
    inFlightLock.current = true;
  }

  try {
    const payload = { category: CO_LEADER_DELEGATION_CATEGORY };
    if (typeof reason === 'string' && reason.trim()) {
      payload.reason = reason.trim();
    }

    const res = await grantCoLeaderDelegationFn(
      teamId,
      parsedTargetUserId,
      payload,
    );

    if (!res?.ok) {
      return {
        ok: false,
        fieldErrors: {},
        error: formatDelegationError(res, 'Unable to grant Co-Leader delegation.'),
      };
    }

    return {
      ok: true,
      delegation: res.data?.delegation || null,
    };
  } finally {
    if (inFlightLock) {
      inFlightLock.current = false;
    }
  }
}

export async function submitRevokeDelegationAction({
  teamId,
  targetUserId,
  category = CO_LEADER_DELEGATION_CATEGORY,
  reason = '',
  inFlightLock,
  revokeCoLeaderDelegationFn,
}) {
  if (inFlightLock?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  const parsedTargetUserId = parseRouteTeamId(targetUserId);
  if (!parsedTargetUserId) {
    return {
      ok: false,
      fieldErrors: {},
      error: formatDelegationError(null, 'Target member is invalid.'),
    };
  }

  const fieldErrors = validateRevokeDelegationForm({ category, reason });
  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  if (inFlightLock) {
    inFlightLock.current = true;
  }

  try {
    const payload = { category: CO_LEADER_DELEGATION_CATEGORY };
    if (typeof reason === 'string' && reason.trim()) {
      payload.reason = reason.trim();
    }

    const res = await revokeCoLeaderDelegationFn(
      teamId,
      parsedTargetUserId,
      payload,
    );

    if (!res?.ok) {
      return {
        ok: false,
        fieldErrors: {},
        error: formatDelegationError(res, 'Unable to revoke Co-Leader delegation.'),
      };
    }

    return {
      ok: true,
      delegation: res.data?.delegation || null,
    };
  } finally {
    if (inFlightLock) {
      inFlightLock.current = false;
    }
  }
}
