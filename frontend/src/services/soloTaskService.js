/*
 * SmartTask Solo Workspace Tasks API Client
 *
 * Connects the React My Tasks Solo Workspace view to `/api/solo-tasks`
 * using HttpOnly session cookies (`credentials: 'include'`) and memory-only
 * session-bound CSRF tokens (`X-CSRF-Token`).
 */

import { clearSessionCsrfMemory, getSession } from './authService.js';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(
  /\/+$/,
  '',
);

const SERVICE_UNAVAILABLE_MESSAGE =
  'Solo Tasks service is currently unavailable. Please try again shortly.';

async function resolveSessionCsrfToken() {
  // Always synchronize via /api/auth/me so account switches/logouts in the
  // same SPA session never submit a stale cached session CSRF token.
  const sessionRes = await getSession();
  if (!sessionRes.ok) {
    return sessionRes;
  }

  const token = sessionRes.data?.csrfToken || null;
  if (!token) {
    return {
      ok: false,
      unavailable: false,
      status: 403,
      code: 'CSRF_INVALID',
      message: 'Unable to initialize session security token. Please refresh and try again.',
    };
  }

  return { ok: true, token };
}

async function rawSoloTaskFetch(path, { method = 'GET', body, headers = {} } = {}) {
  const url = `${API_BASE_URL}${path}`;
  const hasBody = body !== undefined;

  try {
    const response = await fetch(url, {
      method,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      ...(hasBody ? { body: JSON.stringify(body) } : {}),
    });

    const contentType = response.headers.get('content-type') || '';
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
        clearSessionCsrfMemory();
      }
      return {
        ok: false,
        unavailable: response.status >= 500,
        status: response.status,
        code: data.code || null,
        message:
          typeof data.message === 'string' && data.message.trim()
            ? data.message
            : 'Unable to complete the Solo task request.',
      };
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

async function requestProtectedSoloMutation(path, { method = 'POST', body } = {}) {
  const tokenRes = await resolveSessionCsrfToken();
  if (!tokenRes.ok) {
    return tokenRes;
  }

  const res = await rawSoloTaskFetch(path, {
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
    clearSessionCsrfMemory();
    await getSession().catch(() => null);
  }

  return res;
}

export async function listSoloTasks({ includeArchived = false } = {}) {
  const query = includeArchived ? '?includeArchived=true' : '';
  return rawSoloTaskFetch(`/api/solo-tasks${query}`, { method: 'GET' });
}

export async function getSoloTask(taskId) {
  return rawSoloTaskFetch(`/api/solo-tasks/${encodeURIComponent(taskId)}`, {
    method: 'GET',
  });
}

export async function createSoloTask({ title, description, priority, dueDate }) {
  return requestProtectedSoloMutation('/api/solo-tasks', {
    method: 'POST',
    body: {
      title,
      description,
      priority,
      dueDate,
    },
  });
}

export async function updateSoloTask(taskId, updates) {
  return requestProtectedSoloMutation(
    `/api/solo-tasks/${encodeURIComponent(taskId)}`,
    {
      method: 'PATCH',
      body: updates,
    },
  );
}

export async function updateSoloTaskProgress(taskId, progress) {
  return requestProtectedSoloMutation(
    `/api/solo-tasks/${encodeURIComponent(taskId)}/progress`,
    {
      method: 'PATCH',
      body: { progress },
    },
  );
}

export async function completeSoloTask(taskId) {
  return requestProtectedSoloMutation(
    `/api/solo-tasks/${encodeURIComponent(taskId)}/complete`,
    {
      method: 'POST',
      body: {},
    },
  );
}

export async function reopenSoloTask(taskId, { progress, reason }) {
  return requestProtectedSoloMutation(
    `/api/solo-tasks/${encodeURIComponent(taskId)}/reopen`,
    {
      method: 'POST',
      body: { progress, reason },
    },
  );
}

export async function archiveSoloTask(taskId) {
  return requestProtectedSoloMutation(
    `/api/solo-tasks/${encodeURIComponent(taskId)}/archive`,
    {
      method: 'POST',
      body: {},
    },
  );
}

export async function listSoloTaskDependencies(taskId) {
  return rawSoloTaskFetch(
    `/api/solo-tasks/${encodeURIComponent(taskId)}/dependencies`,
    { method: 'GET' },
  );
}

export async function addSoloTaskDependency(taskId, { prerequisiteTaskId } = {}) {
  return requestProtectedSoloMutation(
    `/api/solo-tasks/${encodeURIComponent(taskId)}/dependencies`,
    {
      method: 'POST',
      body: { prerequisiteTaskId: Number(prerequisiteTaskId) },
    },
  );
}

export async function removeSoloTaskDependency(taskId, prerequisiteTaskId) {
  return requestProtectedSoloMutation(
    `/api/solo-tasks/${encodeURIComponent(taskId)}/dependencies/${encodeURIComponent(prerequisiteTaskId)}`,
    {
      method: 'DELETE',
    },
  );
}
