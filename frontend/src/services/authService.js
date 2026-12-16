/*
 * SmartTask Authentication API Integration Layer
 *
 * Connects the React frontend to Express authentication endpoints using
 * HttpOnly session cookies (`credentials: 'include'`) and React-memory-only
 * backend-issued JSON CSRF tokens (`X-CSRF-Token`).
 *
 * Never stores sessions or CSRF tokens in localStorage or sessionStorage.
 */

const API_BASE_URL = (
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL) ||
  ''
).replace(/\/+$/, '');

const BACKEND_UNAVAILABLE_MESSAGE =
  'Authentication backend is not connected yet. No account, verification, or session was created.';

const csrfMemory = {
  anon: null,
  sess: null,
  pend: new Map(),
};

function isTokenFresh(entry) {
  if (!entry || !entry.token || !entry.expiresAtSec) {
    return false;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  return nowSec + 30 < entry.expiresAtSec;
}

export function clearSessionCsrfMemory() {
  csrfMemory.sess = null;
}

export function setCsrfMemoryToken(context, token, expiresAtSec, signupId = null) {
  if (!token) return;
  const entry = {
    token,
    expiresAtSec: expiresAtSec || Math.floor(Date.now() / 1000) + 3600,
  };
  if (context === 'anon') {
    csrfMemory.anon = entry;
  } else if (context === 'sess') {
    csrfMemory.sess = entry;
  } else if (context === 'pend' && signupId) {
    csrfMemory.pend.set(signupId, entry);
  }
}

export async function bootstrapAnonCsrf() {
  if (isTokenFresh(csrfMemory.anon)) {
    return { ok: true, token: csrfMemory.anon.token };
  }

  const res = await rawJsonFetch('/api/auth/csrf', { method: 'GET' });
  if (res.ok && res.data?.csrfToken) {
    setCsrfMemoryToken('anon', res.data.csrfToken, res.data.expiresAtSec);
    return { ok: true, token: res.data.csrfToken };
  }
  return res;
}

async function rawJsonFetch(path, { method = 'GET', body, headers = {} } = {}) {
  const url = `${API_BASE_URL}${path}`;

  try {
    const response = await fetch(url, {
      method,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

    const contentType = response.headers.get('content-type') || '';
    const isJson = contentType.includes('application/json');

    if (!isJson) {
      return {
        ok: false,
        unavailable: true,
        status: response.status,
        message: BACKEND_UNAVAILABLE_MESSAGE,
      };
    }

    const data = await response.json();

    if (!response.ok) {
      return {
        ok: false,
        unavailable: false,
        status: response.status,
        code: data.code || null,
        remainingAttempts:
          typeof data.remainingAttempts === 'number'
            ? data.remainingAttempts
            : null,
        exhausted: Boolean(data.exhausted),
        preCommit: Boolean(data.preCommit),
        canRetryUsername: Boolean(data.canRetryUsername),
        retryAfterSeconds: data.retryAfterSeconds || null,
        message:
          data.message || 'Authentication request could not be completed.',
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
      message: BACKEND_UNAVAILABLE_MESSAGE,
    };
  }
}

async function requestProtectedMutation(
  path,
  { context, body, signupId = null } = {},
) {
  let token = null;

  if (context === 'anon') {
    const boot = await bootstrapAnonCsrf();
    if (!boot.ok) {
      return boot;
    }
    token = boot.token;
  } else if (context === 'sess') {
    if (isTokenFresh(csrfMemory.sess)) {
      token = csrfMemory.sess.token;
    } else {
      const meRes = await getSession();
      if (!meRes.ok) {
        return meRes;
      }
      token = csrfMemory.sess?.token || meRes.data?.csrfToken;
    }
  } else if (context === 'pend' && signupId) {
    const cached = csrfMemory.pend.get(signupId);
    if (isTokenFresh(cached)) {
      token = cached.token;
    } else {
      const pendRes = await getPendingGoogleSignup(signupId);
      if (!pendRes.ok) {
        return pendRes;
      }
      token = pendRes.data?.csrfToken;
    }
  }

  const extraHeaders = {};
  if (token) {
    extraHeaders['X-CSRF-Token'] = token;
  }
  if (context === 'pend' && signupId) {
    extraHeaders['X-Pending-Signup-Id'] = signupId;
  }

  const res = await rawJsonFetch(path, {
    method: 'POST',
    body,
    headers: extraHeaders,
  });

  if (
    !res.ok &&
    (res.code === 'CSRF_EXPIRED' ||
      res.code === 'CSRF_KEY_RETIRED' ||
      res.code === 'CSRF_INVALID')
  ) {
    // Clear expired/retired token so the user's deliberate retry gets a fresh token
    // without silently replaying non-idempotent authentication mutations.
    if (context === 'anon') {
      csrfMemory.anon = null;
      await bootstrapAnonCsrf().catch(() => null);
    } else if (context === 'sess') {
      csrfMemory.sess = null;
    } else if (context === 'pend' && signupId) {
      csrfMemory.pend.delete(signupId);
    }
  }

  return res;
}

export async function getSession() {
  const res = await rawJsonFetch('/api/auth/me', { method: 'GET' });
  if (res.ok && res.data?.csrfToken) {
    setCsrfMemoryToken('sess', res.data.csrfToken, res.data.csrfExpiresAtSec);
  } else if (!res.ok && res.status === 401) {
    clearSessionCsrfMemory();
  }
  return res;
}

export async function loginWithPassword({ identifier, password }) {
  const res = await requestProtectedMutation('/api/auth/login', {
    context: 'anon',
    body: {
      identifier: identifier.trim(),
      password,
    },
  });
  if (res.ok && res.data?.csrfToken) {
    setCsrfMemoryToken('sess', res.data.csrfToken, res.data.csrfExpiresAtSec);
  }
  return res;
}

export async function logoutSession() {
  const res = await requestProtectedMutation('/api/auth/logout', {
    context: 'sess',
    body: {},
  });
  if (res.ok || res.status === 401) {
    clearSessionCsrfMemory();
  }
  if (res.ok && res.data?.csrfToken) {
    setCsrfMemoryToken('anon', res.data.csrfToken, res.data.csrfExpiresAtSec);
  }
  return res;
}

export function getGoogleAuthStartUrl(mode = 'login') {
  return `${API_BASE_URL}/api/auth/google?mode=${encodeURIComponent(mode)}`;
}

export async function getPendingGoogleSignup(signupId) {
  const res = await rawJsonFetch(
    `/api/auth/google/pending-signup?signupId=${encodeURIComponent(signupId)}`,
    { method: 'GET' },
  );
  if (res.ok && res.data?.csrfToken) {
    setCsrfMemoryToken('pend', res.data.csrfToken, res.data.csrfExpiresAtSec, signupId);
  }
  return res;
}

export async function completePendingGoogleSignup({ signupId, username }) {
  const res = await requestProtectedMutation('/api/auth/google/complete-signup', {
    context: 'pend',
    signupId,
    body: {
      signupId,
      username: username.trim().toLowerCase(),
    },
  });
  if (res.ok) {
    csrfMemory.pend.delete(signupId);
    if (res.data?.csrfToken) {
      setCsrfMemoryToken('sess', res.data.csrfToken, res.data.csrfExpiresAtSec);
    }
  }
  return res;
}

export async function recoverPendingGoogleSignup({ signupId }) {
  const res = await requestProtectedMutation('/api/auth/google/pending-signup/recover', {
    context: 'pend',
    signupId,
    body: { signupId },
  });
  if (res.ok) {
    csrfMemory.pend.delete(signupId);
    if (res.data?.csrfToken) {
      setCsrfMemoryToken('sess', res.data.csrfToken, res.data.csrfExpiresAtSec);
    }
  }
  return res;
}

export function registerWithEmail({ fullName, username, email, password }) {
  return requestProtectedMutation('/api/auth/register', {
    context: 'anon',
    body: {
      fullName: fullName.trim(),
      ...(username ? { username: username.trim().toLowerCase() } : {}),
      email: email.trim(),
      password,
    },
  });
}

const pendingEmailVerifications = new Map();

export async function verifyEmail({ token }) {
  const normalizedToken = String(token || '').trim();
  if (!normalizedToken) {
    return requestProtectedMutation('/api/auth/verify-email', {
      context: 'anon',
      body: { token: normalizedToken },
    });
  }

  if (pendingEmailVerifications.has(normalizedToken)) {
    return pendingEmailVerifications.get(normalizedToken);
  }

  const requestPromise = (async () => {
    const res = await requestProtectedMutation('/api/auth/verify-email', {
      context: 'anon',
      body: { token: normalizedToken },
    });
    if (res.ok && res.data?.csrfToken) {
      setCsrfMemoryToken('sess', res.data.csrfToken, res.data.csrfExpiresAtSec);
    } else if (res.unavailable || res.status >= 500 || res.status === 0) {
      pendingEmailVerifications.delete(normalizedToken);
    }
    return res;
  })();

  pendingEmailVerifications.set(normalizedToken, requestPromise);
  return requestPromise;
}

export function resendVerification({ email }) {
  return requestProtectedMutation('/api/auth/resend-verification', {
    context: 'anon',
    body: { email: email.trim() },
  });
}
