const { getCookieNames } = require('../config/cookies');
const { getDb } = require('../database/knex');
const { sha256Hex } = require('../services/csrfService');
const { logSecurityEvent } = require('../utils/securityLogger');

function toPublicUser(row) {
  return {
    id: Number(row.id),
    email: row.email,
    username: row.username,
    displayName: row.display_name,
    accountRole: row.account_role,
    accountStatus: row.account_status,
    emailVerified: Boolean(row.email_verified),
    timezone: row.timezone,
    needsOnboarding: row.onboarding_completed_at === null,
    onboardingCompletedAt: row.onboarding_completed_at,
  };
}

async function resolveActiveSession(req, dbOverride = null) {
  const cookieNames = getCookieNames();
  const rawToken = req.cookies?.[cookieNames.session];
  if (!rawToken) {
    return { status: 'missing', session: null, user: null };
  }

  const tokenHash = sha256Hex(rawToken);
  const db = dbOverride || getDb();

  const row = await db('sessions as s')
    .innerJoin('users as u', 'u.id', 's.user_id')
    .select(
      's.id as session_id',
      's.token_hash as session_token_hash',
      's.expires_at as session_expires_at',
      's.revoked_at as session_revoked_at',
      'u.id',
      'u.email',
      'u.username',
      'u.display_name',
      'u.account_role',
      'u.account_status',
      'u.email_verified',
      'u.timezone',
      'u.onboarding_completed_at',
    )
    .where('s.token_hash', tokenHash)
    .first();

  if (!row) {
    return { status: 'invalid', session: null, user: null };
  }

  const nowMs = Date.now();
  const expiresMs = new Date(row.session_expires_at).getTime();

  if (row.session_revoked_at !== null || !Number.isFinite(expiresMs) || nowMs >= expiresMs) {
    return { status: 'expired_or_revoked', session: null, user: null };
  }

  if (row.account_status !== 'active' || !row.email_verified) {
    return { status: 'inactive_account', session: null, user: null };
  }

  return {
    status: 'active',
    session: {
      id: Number(row.session_id),
      tokenHash: row.session_token_hash,
      expiresAt: row.session_expires_at,
      expiresAtMs: expiresMs,
    },
    user: toPublicUser(row),
  };
}

function createRequireAuth(resolveSessionFn = resolveActiveSession) {
  return async (req, res, next) => {
    try {
      const resolved = await resolveSessionFn(req);
      if (resolved.status !== 'active') {
        return res.status(401).json({
          ok: false,
          code: 'UNAUTHENTICATED',
          message: 'Authentication required.',
        });
      }
      req.authSession = resolved.session;
      req.authUser = resolved.user;
      return next();
    } catch (error) {
      logSecurityEvent('error', 'auth_session_lookup_failed', { code: error.code }, req);
      return res.status(error.statusCode || 503).json({
        ok: false,
        code: error.code || 'SERVICE_UNAVAILABLE',
        message: 'Authentication service is temporarily unavailable.',
      });
    }
  };
}

module.exports = {
  toPublicUser,
  resolveActiveSession,
  createRequireAuth,
};
