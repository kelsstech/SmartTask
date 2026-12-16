/*
 * SmartTask Task Requests & Approvals API Client
 *
 * Connects React Team and Project views to `/api/teams/:teamId/task-requests`,
 * `/api/projects/:projectId/task-requests`, and `/api/task-requests/:requestId/*`
 * using HttpOnly session cookies (`credentials: 'include'`) and memory-only
 * session-bound CSRF tokens (`X-CSRF-Token`).
 */

import { clearSessionCsrfMemory, getSession } from './authService.js';

const API_BASE_URL = (
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL) ||
  ''
).replace(/\/+$/, '');

const SERVICE_UNAVAILABLE_MESSAGE =
  'Task request service is currently unavailable. Please try again shortly.';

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

function buildListQueryString({ status, requestType, taskId, mineOnly } = {}) {
  const params = new URLSearchParams();

  if (typeof status === 'string' && status.trim() !== '') {
    const cleanStatus = status.trim().toLowerCase();
    if (cleanStatus !== 'all') {
      params.set('status', cleanStatus);
    }
  }

  if (typeof requestType === 'string' && requestType.trim() !== '') {
    const cleanType = requestType.trim();
    if (cleanType.toLowerCase() !== 'all') {
      params.set('requestType', cleanType);
    }
  }

  if (taskId !== undefined && taskId !== null && String(taskId).trim() !== '') {
    params.set('taskId', String(taskId).trim());
  }

  if (mineOnly === true) {
    params.set('mineOnly', 'true');
  } else if (mineOnly === false) {
    // Default backend behavior returns authorized scope; omit false unless requested.
  }

  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

function buildSubmitBody({ requestType, taskId, payload, requesterReason } = {}) {
  const body = {
    requestType,
    payload: payload !== undefined ? payload : {},
    requesterReason,
  };

  if (taskId !== undefined && taskId !== null && String(taskId).trim() !== '') {
    body.taskId = Number(taskId);
  }

  return body;
}

export function createTaskRequestService({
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

  async function rawRequestFetch(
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
          'Unable to complete the task request.',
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

  async function requestProtectedMutation(
    path,
    { method = 'POST', body = {} } = {},
  ) {
    const tokenRes = await resolveSessionCsrfToken();
    if (!tokenRes.ok) {
      return tokenRes;
    }

    const res = await rawRequestFetch(path, {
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

  async function listTeamTaskRequests(teamId, query = {}) {
    const suffix = buildListQueryString(query);
    return rawRequestFetch(
      `/api/teams/${encodeURIComponent(teamId)}/task-requests${suffix}`,
      { method: 'GET' },
    );
  }

  async function submitTeamTaskRequest(teamId, payloadInput = {}) {
    return requestProtectedMutation(
      `/api/teams/${encodeURIComponent(teamId)}/task-requests`,
      {
        method: 'POST',
        body: buildSubmitBody(payloadInput),
      },
    );
  }

  async function listProjectTaskRequests(projectId, query = {}) {
    const suffix = buildListQueryString(query);
    return rawRequestFetch(
      `/api/projects/${encodeURIComponent(projectId)}/task-requests${suffix}`,
      { method: 'GET' },
    );
  }

  async function submitProjectTaskRequest(projectId, payloadInput = {}) {
    return requestProtectedMutation(
      `/api/projects/${encodeURIComponent(projectId)}/task-requests`,
      {
        method: 'POST',
        body: buildSubmitBody(payloadInput),
      },
    );
  }

  async function getTaskRequest(requestId) {
    return rawRequestFetch(
      `/api/task-requests/${encodeURIComponent(requestId)}`,
      { method: 'GET' },
    );
  }

  async function approveTaskRequest(
    requestId,
    { decisionNotes, assigneeUserId } = {},
  ) {
    const body = {};
    if (
      decisionNotes !== undefined &&
      decisionNotes !== null &&
      String(decisionNotes).trim() !== ''
    ) {
      body.decisionNotes = String(decisionNotes).trim();
    }
    if (
      assigneeUserId !== undefined &&
      assigneeUserId !== null &&
      String(assigneeUserId).trim() !== ''
    ) {
      body.assigneeUserId = Number(assigneeUserId);
    }

    return requestProtectedMutation(
      `/api/task-requests/${encodeURIComponent(requestId)}/approve`,
      {
        method: 'POST',
        body,
      },
    );
  }

  async function rejectTaskRequest(requestId, { decisionNotes } = {}) {
    const body = {};
    if (
      decisionNotes !== undefined &&
      decisionNotes !== null &&
      String(decisionNotes).trim() !== ''
    ) {
      body.decisionNotes = String(decisionNotes).trim();
    }

    return requestProtectedMutation(
      `/api/task-requests/${encodeURIComponent(requestId)}/reject`,
      {
        method: 'POST',
        body,
      },
    );
  }

  async function cancelTaskRequest(requestId, { reason } = {}) {
    const body = {};
    if (reason !== undefined && reason !== null && String(reason).trim() !== '') {
      body.reason = String(reason).trim();
    }

    return requestProtectedMutation(
      `/api/task-requests/${encodeURIComponent(requestId)}/cancel`,
      {
        method: 'POST',
        body,
      },
    );
  }

  return {
    listTeamTaskRequests,
    submitTeamTaskRequest,
    listProjectTaskRequests,
    submitProjectTaskRequest,
    getTaskRequest,
    approveTaskRequest,
    rejectTaskRequest,
    cancelTaskRequest,
  };
}

const defaultService = createTaskRequestService();

export const {
  listTeamTaskRequests,
  submitTeamTaskRequest,
  listProjectTaskRequests,
  submitProjectTaskRequest,
  getTaskRequest,
  approveTaskRequest,
  rejectTaskRequest,
  cancelTaskRequest,
} = defaultService;
