/*
 * SmartTask Teams API Client
 *
 * Connects the React Teams views to `/api/teams` and `/api/team-invitations`
 * using HttpOnly session cookies (`credentials: 'include'`) and memory-only
 * session-bound CSRF tokens (`X-CSRF-Token`).
 */

import { clearSessionCsrfMemory, getSession } from './authService.js';

const API_BASE_URL = (
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL) ||
  ''
).replace(/\/+$/, '');

const SERVICE_UNAVAILABLE_MESSAGE =
  'Teams service is currently unavailable. Please try again shortly.';

function normalizeErrorResponse(status, data, fallbackMessage) {
  return {
    ok: false,
    unavailable: status >= 500,
    status,
    code: data?.code || null,
    message:
      typeof data?.message === 'string' && data.message.trim()
        ? data.message
        : fallbackMessage,
  };
}

function extractRawToken(tokenOrPayload) {
  if (typeof tokenOrPayload === 'string') {
    return tokenOrPayload.trim();
  }
  if (
    tokenOrPayload &&
    typeof tokenOrPayload === 'object' &&
    typeof tokenOrPayload.token === 'string'
  ) {
    return tokenOrPayload.token.trim();
  }
  return '';
}

export function createTeamService({
  fetchFn = (...args) => globalThis.fetch(...args),
  getSessionFn = getSession,
  clearSessionCsrfFn = clearSessionCsrfMemory,
  apiBaseUrl = API_BASE_URL,
} = {}) {
  const normalizedBaseUrl = String(apiBaseUrl || '').replace(/\/+$/, '');

  async function resolveSessionCsrfToken() {
    const sessionRes = await getSessionFn();
    if (!sessionRes || !sessionRes.ok) {
      return (
        sessionRes || {
          ok: false,
          unavailable: true,
          status: 0,
          code: 'SERVICE_UNAVAILABLE',
          message: SERVICE_UNAVAILABLE_MESSAGE,
        }
      );
    }

    const token = sessionRes.data?.csrfToken || null;
    if (!token) {
      return {
        ok: false,
        unavailable: false,
        status: 403,
        code: 'CSRF_INVALID',
        message:
          'Unable to initialize session security token. Please refresh and try again.',
      };
    }

    return { ok: true, token };
  }

  async function rawTeamFetch(path, { method = 'GET', body, headers = {} } = {}) {
    const url = `${normalizedBaseUrl}${path}`;
    const hasBody = body !== undefined;

    try {
      const response = await fetchFn(url, {
        method,
        credentials: 'include',
        headers: {
          Accept: 'application/json',
          ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        ...(hasBody ? { body: JSON.stringify(body) } : {}),
      });

      const contentType = response.headers?.get?.('content-type') || '';
      const isJson = contentType.includes('application/json');

      if (!isJson) {
        return {
          ok: false,
          unavailable: true,
          status: response.status,
          code: 'SERVICE_UNAVAILABLE',
          message: SERVICE_UNAVAILABLE_MESSAGE,
        };
      }

      const data = await response.json();

      if (!response.ok) {
        if (response.status === 401) {
          clearSessionCsrfFn();
        }
        return normalizeErrorResponse(
          response.status,
          data,
          'Unable to complete the team request.',
        );
      }

      return {
        ok: true,
        unavailable: false,
        status: response.status,
        data,
      };
    } catch {
      return {
        ok: false,
        unavailable: true,
        status: 0,
        code: 'NETWORK_ERROR',
        message: SERVICE_UNAVAILABLE_MESSAGE,
      };
    }
  }

  async function requestProtectedTeamMutation(
    path,
    { method = 'POST', body = {} } = {},
  ) {
    const tokenRes = await resolveSessionCsrfToken();
    if (!tokenRes.ok) {
      return tokenRes;
    }

    const res = await rawTeamFetch(path, {
      method,
      body,
      headers: {
        'X-CSRF-Token': tokenRes.token,
      },
    });

    if (
      !res.ok &&
      (res.code === 'CSRF_EXPIRED' ||
        res.code === 'CSRF_KEY_RETIRED' ||
        res.code === 'CSRF_INVALID')
    ) {
      clearSessionCsrfFn();
      await Promise.resolve(getSessionFn()).catch(() => null);
    }

    return res;
  }

  // --- Teams ---

  async function createTeam({ name, slug, timezone } = {}) {
    const payload = { name };
    if (slug !== undefined) {
      payload.slug = slug;
    }
    if (timezone !== undefined) {
      payload.timezone = timezone;
    }
    return requestProtectedTeamMutation('/api/teams', {
      method: 'POST',
      body: payload,
    });
  }

  async function listTeams() {
    return rawTeamFetch('/api/teams', { method: 'GET' });
  }

  async function getTeam(teamId) {
    return rawTeamFetch(`/api/teams/${encodeURIComponent(teamId)}`, {
      method: 'GET',
    });
  }

  async function updateTeam(teamId, updates = {}) {
    return requestProtectedTeamMutation(
      `/api/teams/${encodeURIComponent(teamId)}`,
      {
        method: 'PATCH',
        body: updates,
      },
    );
  }

  async function archiveTeam(teamId) {
    return requestProtectedTeamMutation(
      `/api/teams/${encodeURIComponent(teamId)}/archive`,
      {
        method: 'POST',
        body: {},
      },
    );
  }

  async function listTeamMembers(teamId) {
    return rawTeamFetch(`/api/teams/${encodeURIComponent(teamId)}/members`, {
      method: 'GET',
    });
  }

  async function appointInitialTeamLeader(teamId, userIdOrPayload) {
    const userId =
      userIdOrPayload && typeof userIdOrPayload === 'object'
        ? userIdOrPayload.userId
        : userIdOrPayload;

    return requestProtectedTeamMutation(
      `/api/teams/${encodeURIComponent(teamId)}/leader`,
      {
        method: 'POST',
        body: { userId },
      },
    );
  }

  async function changeTeamMemberRole(
    teamId,
    userId,
    { teamRole, reason } = {},
  ) {
    const payload = { teamRole };
    if (reason !== undefined) {
      payload.reason = reason;
    }

    return requestProtectedTeamMutation(
      `/api/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}/role`,
      {
        method: 'PATCH',
        body: payload,
      },
    );
  }

  async function removeTeamMember(
    teamId,
    userId,
    { reason, projectLeaderReplacements, taskHandovers } = {},
  ) {
    const payload = {};
    if (reason !== undefined) {
      payload.reason = reason;
    }
    if (projectLeaderReplacements !== undefined) {
      payload.projectLeaderReplacements = projectLeaderReplacements;
    }
    if (taskHandovers !== undefined) {
      payload.taskHandovers = taskHandovers;
    }

    return requestProtectedTeamMutation(
      `/api/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}/remove`,
      {
        method: 'POST',
        body: payload,
      },
    );
  }

  async function leaveTeam(teamId, { reason } = {}) {
    const payload = {};
    if (reason !== undefined) {
      payload.reason = reason;
    }

    return requestProtectedTeamMutation(
      `/api/teams/${encodeURIComponent(teamId)}/leave`,
      {
        method: 'POST',
        body: payload,
      },
    );
  }

  // --- Team Invitations ---

  async function listPendingInvitations() {
    return rawTeamFetch('/api/team-invitations/pending', { method: 'GET' });
  }

  async function issueTeamInvitation(
    teamId,
    { email, proposedRole, role } = {},
  ) {
    const resolvedProposedRole = proposedRole !== undefined ? proposedRole : role;
    const payload = { email };
    if (resolvedProposedRole !== undefined) {
      payload.proposedRole = resolvedProposedRole;
    }

    return requestProtectedTeamMutation(
      `/api/teams/${encodeURIComponent(teamId)}/invitations`,
      {
        method: 'POST',
        body: payload,
      },
    );
  }

  async function listTeamInvitations(teamId, { status } = {}) {
    const normalizedStatus =
      typeof status === 'string' ? status.trim().toLowerCase() : '';
    const query =
      normalizedStatus && normalizedStatus !== 'all'
        ? `?status=${encodeURIComponent(normalizedStatus)}`
        : '';

    return rawTeamFetch(
      `/api/teams/${encodeURIComponent(teamId)}/invitations${query}`,
      { method: 'GET' },
    );
  }

  async function revokeTeamInvitation(teamId, invitationId) {
    return requestProtectedTeamMutation(
      `/api/teams/${encodeURIComponent(teamId)}/invitations/${encodeURIComponent(invitationId)}/revoke`,
      {
        method: 'POST',
        body: {},
      },
    );
  }

  async function acceptTeamInvitation(tokenOrPayload) {
    const token = extractRawToken(tokenOrPayload);
    if (!token) {
      return {
        ok: false,
        unavailable: false,
        status: 400,
        code: 'INVALID_INVITATION_TOKEN',
        message: 'A valid invitation token is required.',
      };
    }

    return requestProtectedTeamMutation('/api/team-invitations/accept', {
      method: 'POST',
      body: { token },
    });
  }

  async function declineTeamInvitation(tokenOrPayload) {
    const token = extractRawToken(tokenOrPayload);
    if (!token) {
      return {
        ok: false,
        unavailable: false,
        status: 400,
        code: 'INVALID_INVITATION_TOKEN',
        message: 'A valid invitation token is required.',
      };
    }

    return requestProtectedTeamMutation('/api/team-invitations/decline', {
      method: 'POST',
      body: { token },
    });
  }

  // --- Team Activity ---

  async function listTeamActivity(
    teamId,
    { limit, cursor, category, projectId, actorUserId, from, to } = {},
  ) {
    const params = new URLSearchParams();

    if (
      limit !== undefined &&
      limit !== null &&
      String(limit).trim() !== ''
    ) {
      params.set('limit', String(limit).trim());
    }
    if (typeof cursor === 'string' && cursor.trim() !== '') {
      params.set('cursor', cursor.trim());
    }
    if (typeof category === 'string' && category.trim() !== '') {
      const cleanCategory = category.trim();
      if (cleanCategory.toLowerCase() !== 'all') {
        params.set('category', cleanCategory);
      }
    }
    if (
      projectId !== undefined &&
      projectId !== null &&
      String(projectId).trim() !== ''
    ) {
      params.set('projectId', String(projectId).trim());
    }
    if (
      actorUserId !== undefined &&
      actorUserId !== null &&
      String(actorUserId).trim() !== ''
    ) {
      params.set('actorUserId', String(actorUserId).trim());
    }
    if (from instanceof Date && !Number.isNaN(from.getTime())) {
      params.set('from', from.toISOString());
    } else if (typeof from === 'string' && from.trim() !== '') {
      params.set('from', from.trim());
    }
    if (to instanceof Date && !Number.isNaN(to.getTime())) {
      params.set('to', to.toISOString());
    } else if (typeof to === 'string' && to.trim() !== '') {
      params.set('to', to.trim());
    }

    const qs = params.toString();
    const suffix = qs ? `?${qs}` : '';

    return rawTeamFetch(
      `/api/teams/${encodeURIComponent(teamId)}/activity${suffix}`,
      { method: 'GET' },
    );
  }

  // --- Co-Leader Delegations ---

  async function listTeamDelegations(
    teamId,
    { includeRevoked, userId, category } = {},
  ) {
    const params = new URLSearchParams();

    if (
      includeRevoked === true ||
      (typeof includeRevoked === 'string' &&
        includeRevoked.trim().toLowerCase() === 'true')
    ) {
      params.set('includeRevoked', 'true');
    }

    if (
      userId !== undefined &&
      userId !== null &&
      String(userId).trim() !== ''
    ) {
      params.set('userId', String(userId).trim());
    }

    if (typeof category === 'string' && category.trim() !== '') {
      const cleanCategory = category.trim();
      if (cleanCategory.toLowerCase() !== 'all') {
        params.set('category', cleanCategory);
      }
    }

    const qs = params.toString();
    const suffix = qs ? `?${qs}` : '';

    return rawTeamFetch(
      `/api/teams/${encodeURIComponent(teamId)}/delegations${suffix}`,
      { method: 'GET' },
    );
  }

  async function grantCoLeaderDelegation(
    teamId,
    userId,
    { category = 'workload_redistribution', reason } = {},
  ) {
    const resolvedCategory =
      typeof category === 'string' && category.trim()
        ? category.trim()
        : 'workload_redistribution';
    const payload = { category: resolvedCategory };
    if (reason !== undefined && reason !== null && String(reason).trim() !== '') {
      payload.reason = String(reason).trim();
    }

    return requestProtectedTeamMutation(
      `/api/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}/delegations`,
      {
        method: 'POST',
        body: payload,
      },
    );
  }

  async function revokeCoLeaderDelegation(
    teamId,
    userId,
    { category = 'workload_redistribution', reason } = {},
  ) {
    const resolvedCategory =
      typeof category === 'string' && category.trim()
        ? category.trim()
        : 'workload_redistribution';
    const payload = { category: resolvedCategory };
    if (reason !== undefined && reason !== null && String(reason).trim() !== '') {
      payload.reason = String(reason).trim();
    }

    return requestProtectedTeamMutation(
      `/api/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}/delegations/revoke`,
      {
        method: 'POST',
        body: payload,
      },
    );
  }

  return {
    createTeam,
    listTeams,
    getTeam,
    updateTeam,
    archiveTeam,
    listTeamMembers,
    appointInitialTeamLeader,
    changeTeamMemberRole,
    removeTeamMember,
    leaveTeam,
    listPendingInvitations,
    issueTeamInvitation,
    listTeamInvitations,
    revokeTeamInvitation,
    acceptTeamInvitation,
    declineTeamInvitation,
    listTeamActivity,
    listTeamDelegations,
    grantCoLeaderDelegation,
    revokeCoLeaderDelegation,
  };
}

const defaultService = createTeamService();

export const {
  createTeam,
  listTeams,
  getTeam,
  updateTeam,
  archiveTeam,
  listTeamMembers,
  appointInitialTeamLeader,
  changeTeamMemberRole,
  removeTeamMember,
  leaveTeam,
  listPendingInvitations,
  issueTeamInvitation,
  listTeamInvitations,
  revokeTeamInvitation,
  acceptTeamInvitation,
  declineTeamInvitation,
  listTeamActivity,
  listTeamDelegations,
  grantCoLeaderDelegation,
  revokeCoLeaderDelegation,
} = defaultService;
