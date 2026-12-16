/*
 * SmartTask Projects API Client
 *
 * Connects React Projects views to `/api/teams/:teamId/projects` and `/api/projects`
 * using HttpOnly session cookies (`credentials: 'include'`) and memory-only
 * session-bound CSRF tokens (`X-CSRF-Token`).
 */

import { clearSessionCsrfMemory, getSession } from './authService.js';

const API_BASE_URL = (
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL) ||
  ''
).replace(/\/+$/, '');

const SERVICE_UNAVAILABLE_MESSAGE =
  'Projects service is currently unavailable. Please try again shortly.';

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

export function createProjectService({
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

  async function rawProjectFetch(path, { method = 'GET', body, headers = {} } = {}) {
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
          'Unable to complete the project request.',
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

  async function requestProtectedProjectMutation(
    path,
    { method = 'POST', body = {} } = {},
  ) {
    const tokenRes = await resolveSessionCsrfToken();
    if (!tokenRes.ok) {
      return tokenRes;
    }

    const res = await rawProjectFetch(path, {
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

  // --- Phase 3A Core Projects ---

  async function listTeamProjects(teamId) {
    return rawProjectFetch(
      `/api/teams/${encodeURIComponent(teamId)}/projects`,
      { method: 'GET' },
    );
  }

  async function createProject(teamId, { name, description, timezone } = {}) {
    const payload = { name };
    if (description !== undefined) {
      payload.description = description;
    }
    if (timezone !== undefined) {
      payload.timezone = timezone;
    }

    return requestProtectedProjectMutation(
      `/api/teams/${encodeURIComponent(teamId)}/projects`,
      {
        method: 'POST',
        body: payload,
      },
    );
  }

  async function getProject(projectId) {
    return rawProjectFetch(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'GET',
    });
  }

  async function updateProject(projectId, updates = {}) {
    return requestProtectedProjectMutation(
      `/api/projects/${encodeURIComponent(projectId)}`,
      {
        method: 'PATCH',
        body: updates,
      },
    );
  }

  async function archiveProject(projectId) {
    return requestProtectedProjectMutation(
      `/api/projects/${encodeURIComponent(projectId)}/archive`,
      {
        method: 'POST',
        body: {},
      },
    );
  }

  // --- Phase 3B Project Memberships ---

  async function listProjectMembers(projectId) {
    return rawProjectFetch(
      `/api/projects/${encodeURIComponent(projectId)}/members`,
      { method: 'GET' },
    );
  }

  async function listProjectTasks(
    projectId,
    {
      includeArchived,
      status,
      priority,
      assigneeUserId,
      overdue,
      search,
    } = {},
  ) {
    const params = new URLSearchParams();
    if (includeArchived !== undefined) {
      params.set('includeArchived', String(Boolean(includeArchived)));
    }
    if (status) {
      params.set('status', String(status));
    }
    if (priority) {
      params.set('priority', String(priority));
    }
    if (assigneeUserId !== undefined && assigneeUserId !== null && assigneeUserId !== '') {
      params.set('assigneeUserId', String(assigneeUserId));
    }
    if (overdue !== undefined) {
      params.set('overdue', String(Boolean(overdue)));
    }
    if (typeof search === 'string' && search.trim()) {
      params.set('search', search.trim());
    }

    const queryString = params.toString();
    const suffix = queryString ? `?${queryString}` : '';
    return rawProjectFetch(
      `/api/projects/${encodeURIComponent(projectId)}/tasks${suffix}`,
      { method: 'GET' },
    );
  }

  async function addProjectMember(
    projectId,
    { userId, projectRole, reason } = {},
  ) {
    const payload = { userId };
    if (projectRole !== undefined) {
      payload.projectRole = projectRole;
    }
    if (reason !== undefined) {
      payload.reason = reason;
    }

    return requestProtectedProjectMutation(
      `/api/projects/${encodeURIComponent(projectId)}/members`,
      {
        method: 'POST',
        body: payload,
      },
    );
  }

  async function changeProjectMemberRole(
    projectId,
    userId,
    { projectRole, reason } = {},
  ) {
    const payload = { projectRole };
    if (reason !== undefined) {
      payload.reason = reason;
    }

    return requestProtectedProjectMutation(
      `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}/role`,
      {
        method: 'PATCH',
        body: payload,
      },
    );
  }

  async function removeProjectMember(
    projectId,
    userId,
    { reason, replacementLeaderUserId, taskHandovers } = {},
  ) {
    const payload = {};
    if (reason !== undefined) {
      payload.reason = reason;
    }
    if (replacementLeaderUserId !== undefined) {
      payload.replacementLeaderUserId = replacementLeaderUserId;
    }
    if (taskHandovers !== undefined) {
      payload.taskHandovers = taskHandovers;
    }

    return requestProtectedProjectMutation(
      `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}/remove`,
      {
        method: 'POST',
        body: payload,
      },
    );
  }

  return {
    listTeamProjects,
    createProject,
    getProject,
    updateProject,
    archiveProject,
    listProjectMembers,
    listProjectTasks,
    addProjectMember,
    changeProjectMemberRole,
    removeProjectMember,
  };
}

const defaultService = createProjectService();

export const {
  listTeamProjects,
  createProject,
  getProject,
  updateProject,
  archiveProject,
  listProjectMembers,
  listProjectTasks,
  addProjectMember,
  changeProjectMemberRole,
  removeProjectMember,
} = defaultService;
