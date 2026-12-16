import { useCallback, useEffect, useRef, useState } from 'react';
import {
  clearSessionCsrfMemory,
  getSession,
  loginWithPassword,
  logoutSession,
} from '../services/authService.js';
import { AuthContext } from './authContext.js';

const AUTH_CHANNEL_NAME = 'smarttask_auth';

async function withLoginTabLock(taskFn) {
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request('smarttask:auth_login', taskFn);
  }
  return taskFn();
}

export function AuthProvider({ children }) {
  const [authStatus, setAuthStatus] = useState('loading');
  const [user, setUser] = useState(null);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);
  const [authError, setAuthError] = useState('');
  const refreshPromiseRef = useRef(null);

  const broadcastAuthEvent = useCallback((type, payload = {}) => {
    if (typeof BroadcastChannel === 'undefined') {
      return;
    }
    try {
      const channel = new BroadcastChannel(AUTH_CHANNEL_NAME);
      channel.postMessage({ type, ...payload, ts: Date.now() });
      channel.close();
    } catch {
      // Non-fatal if BroadcastChannel is restricted.
    }
  }, []);

  const refreshSession = useCallback(async () => {
    if (refreshPromiseRef.current) {
      return refreshPromiseRef.current;
    }

    const runRefresh = (async () => {
      setAuthError('');
      const result = await getSession();

      if (result.ok) {
        setUser(result.data.user);
        setNeedsOnboarding(Boolean(result.data.needsOnboarding));
        setAuthStatus('authenticated');
        return { status: 'authenticated', result };
      }

      if (result.unavailable || result.status >= 500 || result.status === 0) {
        // Transient outages or 5xx never falsely mark the user unauthenticated.
        setAuthStatus('error');
        setAuthError(result.message);
        return { status: 'error', result };
      }

      setUser(null);
      setNeedsOnboarding(false);
      setAuthStatus('unauthenticated');
      return { status: 'unauthenticated', result };
    })();

    refreshPromiseRef.current = runRefresh;
    try {
      return await runRefresh;
    } finally {
      refreshPromiseRef.current = null;
    }
  }, []);

  useEffect(() => {
    let ignore = false;

    const syncSessionFromServer = async () => {
      const result = await getSession();
      if (ignore) return;

      if (result.ok) {
        setUser(result.data.user);
        setNeedsOnboarding(Boolean(result.data.needsOnboarding));
        setAuthStatus('authenticated');
        setAuthError('');
        return;
      }

      if (result.unavailable || result.status >= 500 || result.status === 0) {
        // Transient outages or 5xx never falsely mark the user unauthenticated.
        setAuthStatus('error');
        setAuthError(result.message);
        return;
      }

      setUser(null);
      setNeedsOnboarding(false);
      setAuthStatus('unauthenticated');
      setAuthError('');
    };

    syncSessionFromServer();

    if (typeof BroadcastChannel === 'undefined') {
      return () => {
        ignore = true;
      };
    }

    let channel;
    try {
      channel = new BroadcastChannel(AUTH_CHANNEL_NAME);
      channel.onmessage = (event) => {
        const msg = event?.data;
        if (!msg) return;
        if (msg.type === 'LOGOUT_SUCCEEDED') {
          clearSessionCsrfMemory();
          setUser(null);
          setNeedsOnboarding(false);
          setAuthStatus('unauthenticated');
          setAuthError('');
        } else if (msg.type === 'LOGIN_SUCCEEDED') {
          syncSessionFromServer();
        }
      };
    } catch {
      return () => {
        ignore = true;
      };
    }

    return () => {
      ignore = true;
      try {
        channel?.close();
      } catch {
        // Ignore close errors.
      }
    };
  }, []);

  const confirmSession = useCallback(async () => {
    setAuthError('');
    const verifiedSession = await getSession();

    if (verifiedSession.ok && verifiedSession.data?.user) {
      setUser(verifiedSession.data.user);
      setNeedsOnboarding(Boolean(verifiedSession.data.needsOnboarding));
      setAuthStatus('authenticated');
      setAuthError('');
      broadcastAuthEvent('LOGIN_SUCCEEDED', {
        userId: verifiedSession.data.user?.id,
      });
      return { ok: true, data: verifiedSession.data };
    }

    const nextStatus =
      verifiedSession.unavailable ||
      verifiedSession.status >= 500 ||
      verifiedSession.status === 0
        ? 'error'
        : 'unauthenticated';
    setUser(null);
    setNeedsOnboarding(false);
    setAuthStatus(nextStatus);
    setAuthError(verifiedSession.message || '');

    return {
      ok: false,
      unavailable: Boolean(verifiedSession.unavailable),
      status: verifiedSession.status,
      code: verifiedSession.code || 'SESSION_NOT_CONFIRMED',
      message: verifiedSession.unavailable
        ? verifiedSession.message
        : 'Active session could not be confirmed by the server. Verify cookies are enabled and try again.',
    };
  }, [broadcastAuthEvent]);

  const login = useCallback(
    async ({ identifier, password }) => {
      return withLoginTabLock(async () => {
        // Check if another tab completed login while this tab awaited the lock.
        const current = await getSession();
        if (current.ok && current.data?.user) {
          setUser(current.data.user);
          setNeedsOnboarding(Boolean(current.data.needsOnboarding));
          setAuthStatus('authenticated');

          const normalizedInput = identifier.trim().toLowerCase();
          const currentEmail = String(current.data.user.email || '').toLowerCase();
          const currentUsername = String(current.data.user.username || '').toLowerCase();
          const sameAccount =
            normalizedInput === currentEmail || normalizedInput === currentUsername;

          if (sameAccount) {
            return {
              ok: true,
              alreadySignedInSameUser: true,
              data: current.data,
            };
          }

          return {
            ok: false,
            unavailable: false,
            status: 409,
            code: 'ALREADY_AUTHENTICATED',
            activeAccount: current.data.user.email || current.data.user.username,
            message:
              'This browser already has an active SmartTask session. Sign out first before switching accounts.',
          };
        }

        const loginRes = await loginWithPassword({ identifier, password });
        if (!loginRes.ok) {
          return loginRes;
        }

        const confirmed = await confirmSession();
        if (confirmed.ok) {
          return {
            ...loginRes,
            data: confirmed.data,
            sessionConfirmed: true,
          };
        }

        return {
          ...confirmed,
          message: confirmed.unavailable
            ? confirmed.message
            : 'Your sign-in succeeded, but an active session could not be confirmed. Verify cookies are enabled and try again.',
        };
      });
    },
    [confirmSession],
  );

  const logout = useCallback(async () => {
    const res = await logoutSession();
    if (res.ok) {
      setUser(null);
      setNeedsOnboarding(false);
      setAuthStatus('unauthenticated');
      setAuthError('');
      broadcastAuthEvent('LOGOUT_SUCCEEDED');
      return res;
    }

    // Reconcile once with /api/auth/me in case session revocation committed before a dropped response.
    const probe = await getSession();
    if (!probe.ok && probe.status === 401) {
      clearSessionCsrfMemory();
      setUser(null);
      setNeedsOnboarding(false);
      setAuthStatus('unauthenticated');
      setAuthError('');
      broadcastAuthEvent('LOGOUT_SUCCEEDED');
      return { ok: true, status: 200, reconciled: true };
    }

    if (probe.ok && probe.data?.user) {
      const logoutError =
        res.message || 'Sign-out failed. Your session is still active.';
      setUser(probe.data.user);
      setNeedsOnboarding(Boolean(probe.data.needsOnboarding));
      setAuthStatus('authenticated');
      setAuthError(logoutError);
      return {
        ...res,
        ok: false,
        message: logoutError,
      };
    } else {
      setAuthError(
        res.message || 'Sign-out could not be confirmed by the server. Please try again.',
      );
    }

    return res;
  }, [broadcastAuthEvent]);

  const adoptAuthenticatedUser = useCallback(
    (nextUser, nextNeedsOnboarding = false) => {
      setUser(nextUser);
      setNeedsOnboarding(Boolean(nextNeedsOnboarding));
      setAuthStatus('authenticated');
      setAuthError('');
      broadcastAuthEvent('LOGIN_SUCCEEDED', { userId: nextUser?.id });
    },
    [broadcastAuthEvent],
  );

  return (
    <AuthContext.Provider
      value={{
        authStatus,
        user,
        needsOnboarding,
        authError,
        refreshSession,
        confirmSession,
        login,
        logout,
        adoptAuthenticatedUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
