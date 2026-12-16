const { resolveActiveSession } = require('./authMiddleware');
const { getDb } = require('../database/knex');
const {
  isSystemAdmin,
  verifyProjectAccess,
  verifyTeamAccess,
} = require('../services/authorizationService');
const { logSecurityEvent } = require('../utils/securityLogger');

function sendAuthError(res, status, code, message) {
  return res.status(status).json({
    ok: false,
    code,
    message,
  });
}

async function resolveAuthenticatedRequestActor(req, resolveSessionFn = resolveActiveSession) {
  if (req.authUser) {
    return { ok: true, user: req.authUser };
  }

  const resolved = await resolveSessionFn(req);
  if (resolved.status !== 'active' || !resolved.user) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication required.',
    };
  }

  req.authSession = resolved.session;
  req.authUser = resolved.user;
  return { ok: true, user: resolved.user };
}

function handleAuthorizationUnexpectedError(error, eventName, req, res) {
  logSecurityEvent(
    'error',
    eventName,
    { code: error?.code || 'AUTHORIZATION_FAILURE' },
    req,
  );

  if (
    error?.code === 'DATABASE_UNAVAILABLE' ||
    error?.code === 'SERVICE_UNAVAILABLE'
  ) {
    return sendAuthError(
      res,
      error.statusCode || 503,
      error.code,
      'Authorization service is temporarily unavailable.',
    );
  }

  return sendAuthError(
    res,
    500,
    'INTERNAL_SERVER_ERROR',
    'Unable to verify authorization.',
  );
}

/**
 * Restricts an endpoint explicitly to `system_admin` accounts.
 * Never grants access to private Team, Project, Solo Workspace, or Task routes.
 */
function createRequireSystemAdmin({ resolveSessionFn = resolveActiveSession } = {}) {
  return async (req, res, next) => {
    try {
      const actor = await resolveAuthenticatedRequestActor(req, resolveSessionFn);
      if (!actor.ok) {
        return sendAuthError(res, actor.status, actor.code, actor.message);
      }

      if (!isSystemAdmin(actor.user)) {
        logSecurityEvent(
          'warn',
          'system_admin_access_denied',
          { userId: actor.user.id },
          req,
        );
        return sendAuthError(
          res,
          403,
          'SYSTEM_ADMIN_REQUIRED',
          'System administrator privileges are required.',
        );
      }

      return next();
    } catch (error) {
      return handleAuthorizationUnexpectedError(
        error,
        'system_admin_auth_failed',
        req,
        res,
      );
    }
  };
}

/**
 * Enforces read-only active Team membership / role / ownership checks for a route.
 * Does not acquire row locks; transactional write endpoints must lock inside
 * `withRepeatableReadTransaction`.
 */
function createRequireTeamAccess({
  paramName = 'teamId',
  requireRole = null,
  requireOwner = false,
  concealUnauthorized = false,
  resolveSessionFn = resolveActiveSession,
  verifyTeamAccessFn = verifyTeamAccess,
  dbOverride = null,
} = {}) {
  return async (req, res, next) => {
    try {
      const actor = await resolveAuthenticatedRequestActor(req, resolveSessionFn);
      if (!actor.ok) {
        return sendAuthError(res, actor.status, actor.code, actor.message);
      }

      const db = dbOverride || getDb();
      const result = await verifyTeamAccessFn(db, {
        actorUser: actor.user,
        teamId: req.params?.[paramName],
        requireRole,
        requireOwner,
        concealUnauthorized,
        lock: false,
      });

      if (!result.ok) {
        if (result.status === 403 || result.status === 404) {
          logSecurityEvent(
            'warn',
            'team_access_denied',
            { userId: actor.user.id, code: result.code },
            req,
          );
        }
        return sendAuthError(res, result.status, result.code, result.message);
      }

      req.teamAuth = result.authContext;
      return next();
    } catch (error) {
      return handleAuthorizationUnexpectedError(
        error,
        'team_access_check_failed',
        req,
        res,
      );
    }
  };
}

/**
 * Enforces read-only active Project and active parent Team membership checks.
 * Automatically rejects removed/left parent team members and cross-team project IDs.
 */
function createRequireProjectAccess({
  paramName = 'projectId',
  teamParamName = null,
  requireRole = null,
  allowTeamLeader = false,
  concealUnauthorized = false,
  resolveSessionFn = resolveActiveSession,
  verifyProjectAccessFn = verifyProjectAccess,
  dbOverride = null,
} = {}) {
  return async (req, res, next) => {
    try {
      const actor = await resolveAuthenticatedRequestActor(req, resolveSessionFn);
      if (!actor.ok) {
        return sendAuthError(res, actor.status, actor.code, actor.message);
      }

      const db = dbOverride || getDb();
      const teamId =
        teamParamName && req.params?.[teamParamName] !== undefined
          ? req.params[teamParamName]
          : null;

      const result = await verifyProjectAccessFn(db, {
        actorUser: actor.user,
        projectId: req.params?.[paramName],
        teamId,
        requireRole,
        allowTeamLeader,
        concealUnauthorized,
        lock: false,
      });

      if (!result.ok) {
        if (result.status === 403 || result.status === 404) {
          logSecurityEvent(
            'warn',
            'project_access_denied',
            { userId: actor.user.id, code: result.code },
            req,
          );
        }
        return sendAuthError(res, result.status, result.code, result.message);
      }

      req.projectAuth = result.authContext;
      return next();
    } catch (error) {
      return handleAuthorizationUnexpectedError(
        error,
        'project_access_check_failed',
        req,
        res,
      );
    }
  };
}

module.exports = {
  createRequireSystemAdmin,
  createRequireTeamAccess,
  createRequireProjectAccess,
};
