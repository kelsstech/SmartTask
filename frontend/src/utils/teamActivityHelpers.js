/*
 * Pure validation, cursor-merging, formatting, and error helpers for TeamActivityFeed.
 * Never fabricates events, cursors, or missing actor identities.
 */

import { ACTIVITY_CATEGORIES } from './teamPermissions.js';
import { formatTeamDetailError, parseRouteTeamId } from './teamDetailHelpers.js';

export const ACTIVITY_PAGE_LIMIT = 25;

export const ACTIVITY_CATEGORY_OPTIONS = Object.freeze([
  { value: 'all', label: 'All Categories' },
  { value: 'team_membership', label: 'Team Membership' },
  { value: 'project_membership', label: 'Project Membership' },
  { value: 'delegation', label: 'Delegations' },
  { value: 'task', label: 'Tasks' },
]);

const CATEGORY_SET = new Set(ACTIVITY_CATEGORIES);

const CATEGORY_BADGES = Object.freeze({
  team_membership: { label: 'Team Membership', variant: 'blue' },
  project_membership: { label: 'Project Membership', variant: 'green' },
  delegation: { label: 'Delegation', variant: 'amber' },
  task: { label: 'Task', variant: 'neutral' },
});

export function getActivityCategoryBadge(category) {
  return (
    CATEGORY_BADGES[category] || {
      label: category || 'Activity',
      variant: 'neutral',
    }
  );
}

export function resolveSafeTimezone(timezone) {
  const candidate = typeof timezone === 'string' && timezone.trim() ? timezone.trim() : 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate });
    return candidate;
  } catch {
    return 'UTC';
  }
}

export function formatActivityTimestamp(isoString, timezone = 'UTC') {
  if (!isoString) {
    return 'Unknown time';
  }
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return 'Unknown time';
  }

  const safeTz = resolveSafeTimezone(timezone);
  const formatted = parsed.toLocaleString('en-US', {
    timeZone: safeTz,
    month: 'short',
    day: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${formatted} (${safeTz})`;
}

export function toFilterBoundaryIso(rawValue, boundary = 'start') {
  if (typeof rawValue !== 'string' || !rawValue.trim()) {
    return { ok: true, value: null };
  }
  const trimmed = rawValue.trim();

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [year, month, day] = trimmed.split('-').map(Number);
    const check = new Date(Date.UTC(year, month - 1, day));
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      return { ok: false, error: 'Enter a valid calendar date.' };
    }
    const iso =
      boundary === 'end'
        ? `${trimmed}T23:59:59.999Z`
        : `${trimmed}T00:00:00.000Z`;
    return { ok: true, value: iso };
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return { ok: false, error: 'Enter a valid date or ISO-8601 timestamp.' };
  }
  return { ok: true, value: parsed.toISOString() };
}

export function validateAndBuildActivityParams({
  category = 'all',
  projectId = '',
  actorUserId = '',
  fromDate = '',
  toDate = '',
  limit = ACTIVITY_PAGE_LIMIT,
} = {}) {
  const errors = {};
  const params = {
    limit:
      Number.isInteger(limit) && limit >= 1 && limit <= 100
        ? limit
        : ACTIVITY_PAGE_LIMIT,
  };

  const cleanCategory = typeof category === 'string' ? category.trim() : 'all';
  if (cleanCategory && cleanCategory !== 'all') {
    if (!CATEGORY_SET.has(cleanCategory)) {
      errors.category = 'Select a supported activity category.';
    } else {
      params.category = cleanCategory;
    }
  }

  const cleanProjectId =
    projectId !== null && projectId !== undefined ? String(projectId).trim() : '';
  if (cleanProjectId) {
    const parsedProj = parseRouteTeamId(cleanProjectId);
    if (!parsedProj) {
      errors.projectId = 'Project ID must be a positive integer.';
    } else {
      params.projectId = parsedProj;
    }
  }

  const cleanActorId =
    actorUserId !== null && actorUserId !== undefined
      ? String(actorUserId).trim()
      : '';
  if (cleanActorId) {
    const parsedActor = parseRouteTeamId(cleanActorId);
    if (!parsedActor) {
      errors.actorUserId = 'Actor ID must be a positive integer.';
    } else {
      params.actorUserId = parsedActor;
    }
  }

  const fromRes = toFilterBoundaryIso(fromDate, 'start');
  if (!fromRes.ok) {
    errors.fromDate = fromRes.error;
  }

  const toRes = toFilterBoundaryIso(toDate, 'end');
  if (!toRes.ok) {
    errors.toDate = toRes.error;
  }

  if (fromRes.ok && toRes.ok && fromRes.value && toRes.value) {
    if (new Date(fromRes.value).getTime() > new Date(toRes.value).getTime()) {
      errors.fromDate = 'From date must be on or before To date.';
    }
  }

  if (fromRes.ok && fromRes.value) {
    params.from = fromRes.value;
  }
  if (toRes.ok && toRes.value) {
    params.to = toRes.value;
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors, params: null };
  }

  return { ok: true, errors: {}, params };
}

export function mergeUniqueActivities(existing = [], incoming = []) {
  const seen = new Set();
  const merged = [];

  for (const item of existing) {
    if (item && item.id && !seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  for (const item of incoming) {
    if (item && item.id && !seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }

  return merged;
}

export function collectAvailableActorOptions(members = [], activities = []) {
  const byId = new Map();

  for (const m of members || []) {
    if (m && m.userId) {
      byId.set(Number(m.userId), {
        userId: Number(m.userId),
        label: m.displayName
          ? `${m.displayName} (@${m.username})`
          : m.username
            ? `@${m.username}`
            : `User #${m.userId}`,
      });
    }
  }

  for (const act of activities || []) {
    const actor = act?.actor;
    if (actor && actor.userId && !byId.has(Number(actor.userId))) {
      byId.set(Number(actor.userId), {
        userId: Number(actor.userId),
        label: actor.displayName
          ? `${actor.displayName}${actor.username ? ` (@${actor.username})` : ''}`
          : actor.username
            ? `@${actor.username}`
            : `User #${actor.userId}`,
      });
    }
  }

  return [...byId.values()].sort((a, b) => a.label.localeCompare(b.label));
}

export function collectDiscoveredProjectOptions(activities = []) {
  const byId = new Map();
  for (const act of activities || []) {
    const projectId = act?.scope?.projectId;
    if (projectId && !byId.has(Number(projectId))) {
      byId.set(Number(projectId), {
        projectId: Number(projectId),
        label: act.scope.projectName
          ? `${act.scope.projectName} (#${projectId})`
          : `Project #${projectId}`,
      });
    }
  }
  return [...byId.values()].sort((a, b) => a.label.localeCompare(b.label));
}

export function formatActorDisplay(actor) {
  if (!actor || !actor.userId) {
    return null;
  }
  if (actor.displayName && actor.username) {
    return `${actor.displayName} (@${actor.username})`;
  }
  return actor.displayName || (actor.username ? `@${actor.username}` : `User #${actor.userId}`);
}

export function extractSafeActivityMetadataChips(activity) {
  const meta = activity?.metadata;
  if (!meta || typeof meta !== 'object') {
    return [];
  }

  const chips = [];
  if (activity.scope?.scopeType === 'project' && activity.scope.projectName) {
    chips.push(`Project: ${activity.scope.projectName}`);
  }
  if (Array.isArray(meta.changedFields) && meta.changedFields.length > 0) {
    chips.push(`Updated: ${meta.changedFields.join(', ')}`);
  }
  if (typeof meta.priority === 'string') {
    chips.push(`Priority: ${meta.priority}`);
  }
  if (typeof meta.workflowStatus === 'string') {
    chips.push(`Status: ${meta.workflowStatus}`);
  }
  if (typeof meta.progressPercent === 'number') {
    chips.push(`Progress: ${meta.progressPercent}%`);
  }
  if (typeof meta.reason === 'string' && meta.reason.trim()) {
    chips.push(`Reason: ${meta.reason.trim()}`);
  }
  return chips;
}

function normalizeTeamActivityError(res, fallbackMessage) {
  const normalizedInput =
    res && typeof res === 'object'
      ? {
          ...res,
          code: res.code ?? res.error?.code,
          message: res.message ?? res.error?.message,
        }
      : res;
  const base = formatTeamDetailError(normalizedInput, fallbackMessage);
  const resolvedCode = base.code ?? normalizedInput?.code ?? null;
  const resolvedStatus = base.status ?? normalizedInput?.status ?? 0;

  return {
    variant: base.variant,
    status: resolvedStatus,
    code: resolvedCode,
    message: base.message,
    unavailable: Boolean(base.unavailable),
    requiresSessionRefresh: Boolean(
      base.requiresSessionRefresh || resolvedStatus === 401,
    ),
    isForbidden: resolvedStatus === 403,
    isNotFound: resolvedStatus === 404,
    isArchived:
      resolvedCode === 'TEAM_ARCHIVED' ||
      (resolvedStatus === 409 && resolvedCode === 'TEAM_ARCHIVED'),
  };
}

/**
 * Coordinates paginated activity loading with stale-request protection and
 * duplicate Load More locking.
 */
export async function fetchTeamActivityPage({
  teamId,
  params,
  cursor = null,
  requestId,
  latestRequestRef,
  inFlightRef,
  listTeamActivityFn,
}) {
  if (cursor !== null && inFlightRef?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  if (inFlightRef) {
    inFlightRef.current = true;
  }

  try {
    const query = cursor ? { ...params, cursor } : { ...params };
    const res = await listTeamActivityFn(teamId, query);

    if (latestRequestRef && latestRequestRef.current !== requestId) {
      return { ok: false, stale: true };
    }

    if (!res?.ok) {
      return {
        ok: false,
        error: normalizeTeamActivityError(
          res,
          'Unable to load team activity right now.',
        ),
      };
    }

    const activities = Array.isArray(res.data?.activities)
      ? res.data.activities
      : [];
    const pagination = res.data?.pagination || {};
    const hasMore = Boolean(pagination.hasMore && pagination.nextCursor);
    const nextCursor = hasMore ? pagination.nextCursor : null;

    return {
      ok: true,
      activities,
      pagination: {
        limit: pagination.limit || params.limit || ACTIVITY_PAGE_LIMIT,
        hasMore,
        nextCursor,
      },
    };
  } finally {
    if (inFlightRef) {
      inFlightRef.current = false;
    }
  }
}
