/*
 * SmartTask Collaborative Tasks API Client
 *
 * Connects React Team and Project views to `/api/teams/:teamId/tasks`,
 * `/api/projects/:projectId/tasks`, and `/api/collaborative-tasks/:taskId/*`
 * using HttpOnly session cookies (`credentials: 'include'`) and memory-only
 * session-bound CSRF tokens (`X-CSRF-Token`).
 */

import { clearSessionCsrfMemory, getSession } from './authService.js';

const API_BASE_URL = (
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL) ||
  ''
).replace(/\/+$/, '');

const SERVICE_UNAVAILABLE_MESSAGE =
  'Collaborative task service is currently unavailable. Please try again shortly.';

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

function buildTaskListQueryString({
  includeArchived,
  status,
  priority,
  assigneeUserId,
  overdue,
  search,
} = {}) {
  const params = new URLSearchParams();

  if (includeArchived !== undefined) {
    params.set('includeArchived', String(Boolean(includeArchived)));
  }
  if (typeof status === 'string' && status.trim() !== '' && status !== 'all') {
    params.set('status', status.trim());
  }
  if (
    typeof priority === 'string' &&
    priority.trim() !== '' &&
    priority !== 'all'
  ) {
    params.set('priority', priority.trim());
  }
  if (
    assigneeUserId !== undefined &&
    assigneeUserId !== null &&
    String(assigneeUserId).trim() !== '' &&
    assigneeUserId !== 'all'
  ) {
    params.set('assigneeUserId', String(assigneeUserId).trim());
  }
  if (overdue !== undefined && overdue !== null && overdue !== '') {
    params.set('overdue', String(Boolean(overdue)));
  }
  if (typeof search === 'string' && search.trim() !== '') {
    params.set('search', search.trim());
  }

  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

function buildCreateTaskBody({
  title,
  description,
  priority,
  dueDate,
  assigneeUserId,
  assignmentReason,
} = {}) {
  const body = { title };
  if (description !== undefined) {
    body.description = description;
  }
  if (priority !== undefined) {
    body.priority = priority;
  }
  if (dueDate !== undefined) {
    body.dueDate = dueDate;
  }
  if (assigneeUserId !== undefined && assigneeUserId !== null && assigneeUserId !== '') {
    body.assigneeUserId = Number(assigneeUserId);
  } else if (assigneeUserId === null) {
    body.assigneeUserId = null;
  }
  if (
    assignmentReason !== undefined &&
    assignmentReason !== null &&
    String(assignmentReason).trim() !== ''
  ) {
    body.assignmentReason = String(assignmentReason).trim();
  }
  return body;
}

export function createCollaborativeTaskService({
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

  async function rawTaskFetch(
    path,
    { method = 'GET', body, headers = {} } = {},
  ) {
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
          'Unable to complete the collaborative task operation.',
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

  async function requestProtectedTaskMutation(
    path,
    { method = 'POST', body = {} } = {},
  ) {
    const tokenRes = await resolveSessionCsrfToken();
    if (!tokenRes.ok) {
      return tokenRes;
    }

    const res = await rawTaskFetch(path, {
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

  async function listTeamTasks(teamId, query = {}) {
    const suffix = buildTaskListQueryString(query);
    return rawTaskFetch(
      `/api/teams/${encodeURIComponent(teamId)}/tasks${suffix}`,
      { method: 'GET' },
    );
  }

  async function createTeamTask(teamId, payloadInput = {}) {
    return requestProtectedTaskMutation(
      `/api/teams/${encodeURIComponent(teamId)}/tasks`,
      {
        method: 'POST',
        body: buildCreateTaskBody(payloadInput),
      },
    );
  }

  async function listProjectTasks(projectId, query = {}) {
    const suffix = buildTaskListQueryString(query);
    return rawTaskFetch(
      `/api/projects/${encodeURIComponent(projectId)}/tasks${suffix}`,
      { method: 'GET' },
    );
  }

  async function createProjectTask(projectId, payloadInput = {}) {
    return requestProtectedTaskMutation(
      `/api/projects/${encodeURIComponent(projectId)}/tasks`,
      {
        method: 'POST',
        body: buildCreateTaskBody(payloadInput),
      },
    );
  }

  async function getCollaborativeTask(taskId) {
    return rawTaskFetch(
      `/api/collaborative-tasks/${encodeURIComponent(taskId)}`,
      { method: 'GET' },
    );
  }

  async function updateCollaborativeTaskDetails(taskId, updates = {}) {
    return requestProtectedTaskMutation(
      `/api/collaborative-tasks/${encodeURIComponent(taskId)}`,
      {
        method: 'PATCH',
        body: updates,
      },
    );
  }

  async function reassignCollaborativeTask(taskId, { assigneeUserId, reason } = {}) {
    const body = { assigneeUserId: Number(assigneeUserId) };
    if (reason !== undefined && reason !== null && String(reason).trim() !== '') {
      body.reason = String(reason).trim();
    }
    return requestProtectedTaskMutation(
      `/api/collaborative-tasks/${encodeURIComponent(taskId)}/assignee`,
      {
        method: 'PATCH',
        body,
      },
    );
  }

  async function updateCollaborativeTaskProgress(taskId, { progress } = {}) {
    return requestProtectedTaskMutation(
      `/api/collaborative-tasks/${encodeURIComponent(taskId)}/progress`,
      {
        method: 'PATCH',
        body: { progress: Number(progress) },
      },
    );
  }

  async function completeCollaborativeTask(taskId) {
    return requestProtectedTaskMutation(
      `/api/collaborative-tasks/${encodeURIComponent(taskId)}/complete`,
      {
        method: 'POST',
        body: {},
      },
    );
  }

  async function reopenCollaborativeTask(taskId, { progress, reason } = {}) {
    return requestProtectedTaskMutation(
      `/api/collaborative-tasks/${encodeURIComponent(taskId)}/reopen`,
      {
        method: 'POST',
        body: { progress: Number(progress), reason },
      },
    );
  }

  async function archiveCollaborativeTask(taskId) {
    return requestProtectedTaskMutation(
      `/api/collaborative-tasks/${encodeURIComponent(taskId)}/archive`,
      {
        method: 'POST',
        body: {},
      },
    );
  }

  async function restoreCollaborativeTask(
    taskId,
    { replacementAssigneeUserId, reason } = {},
  ) {
    const body = {};
    if (
      replacementAssigneeUserId !== undefined &&
      replacementAssigneeUserId !== null &&
      String(replacementAssigneeUserId).trim() !== ''
    ) {
      body.replacementAssigneeUserId = Number(replacementAssigneeUserId);
    }
    if (reason !== undefined && reason !== null && String(reason).trim() !== '') {
      body.reason = String(reason).trim();
    }
    return requestProtectedTaskMutation(
      `/api/collaborative-tasks/${encodeURIComponent(taskId)}/restore`,
      {
        method: 'POST',
        body,
      },
    );
  }

  async function listCollaborativeTaskDependencies(taskId) {
    return rawTaskFetch(
      `/api/collaborative-tasks/${encodeURIComponent(taskId)}/dependencies`,
      { method: 'GET' },
    );
  }

  async function addCollaborativeTaskDependency(taskId, { prerequisiteTaskId } = {}) {
    return requestProtectedTaskMutation(
      `/api/collaborative-tasks/${encodeURIComponent(taskId)}/dependencies`,
      {
        method: 'POST',
        body: { prerequisiteTaskId: Number(prerequisiteTaskId) },
      },
    );
  }

  async function removeCollaborativeTaskDependency(taskId, prerequisiteTaskId) {
    return requestProtectedTaskMutation(
      `/api/collaborative-tasks/${encodeURIComponent(taskId)}/dependencies/${encodeURIComponent(prerequisiteTaskId)}`,
      {
        method: 'DELETE',
      },
    );
  }

  return {
    listTeamTasks,
    createTeamTask,
    listProjectTasks,
    createProjectTask,
    getCollaborativeTask,
    updateCollaborativeTaskDetails,
    reassignCollaborativeTask,
    updateCollaborativeTaskProgress,
    completeCollaborativeTask,
    reopenCollaborativeTask,
    archiveCollaborativeTask,
    restoreCollaborativeTask,
    listCollaborativeTaskDependencies,
    addCollaborativeTaskDependency,
    removeCollaborativeTaskDependency,
  };
}

const defaultService = createCollaborativeTaskService();

export const {
  listTeamTasks,
  createTeamTask,
  listProjectTasks,
  createProjectTask,
  getCollaborativeTask,
  updateCollaborativeTaskDetails,
  reassignCollaborativeTask,
  updateCollaborativeTaskProgress,
  completeCollaborativeTask,
  reopenCollaborativeTask,
  archiveCollaborativeTask,
  restoreCollaborativeTask,
  listCollaborativeTaskDependencies,
  addCollaborativeTaskDependency,
  removeCollaborativeTaskDependency,
} = defaultService;
