const { env } = require('../config/env');
const { getCookieNames } = require('../config/cookies');
const {
  buildAnonSubject,
  buildPendingSubject,
  buildSessionSubject,
  sha256Hex,
  timingSafeEqualStrings,
  verifyCsrfToken,
} = require('../services/csrfService');
const {
  TX_ID_REGEX,
  getPendingRecord,
  parseBucketCookieValue,
} = require('../services/quotaService');
const { resolveActiveSession } = require('./authMiddleware');
const { logSecurityEvent } = require('../utils/securityLogger');

function extractOriginFromRequest(req) {
  const rawOrigin = req.get('origin');
  if (rawOrigin) {
    return rawOrigin.replace(/\/+$/, '');
  }

  const rawReferer = req.get('referer');
  if (rawReferer) {
    try {
      return new URL(rawReferer).origin;
    } catch {
      return '';
    }
  }

  return '';
}

function enforceOriginAllowlist(req, res, next) {
  const requestOrigin = extractOriginFromRequest(req);
  if (!requestOrigin || !env.frontendOrigins.includes(requestOrigin)) {
    logSecurityEvent('warn', 'origin_allowlist_rejected', { hasOrigin: Boolean(requestOrigin) }, req);
    return res.status(403).json({
      ok: false,
      code: 'ORIGIN_INVALID',
      message: 'Request origin is not permitted.',
    });
  }
  return next();
}

function createRequireCsrf(
  expectedContext,
  {
    resolveSessionFn = resolveActiveSession,
    getPendingRecordFn = getPendingRecord,
    securityConfig = env.security,
  } = {},
) {
  return async (req, res, next) => {
    const requestOrigin = extractOriginFromRequest(req);
    if (!requestOrigin || !env.frontendOrigins.includes(requestOrigin)) {
      logSecurityEvent(
        'warn',
        'csrf_origin_rejected',
        { context: expectedContext },
        req,
      );
      return res.status(403).json({
        ok: false,
        code: 'ORIGIN_INVALID',
        message: 'Request origin is not permitted.',
      });
    }

    const rawCsrfToken = req.get('x-csrf-token');
    const cookieNames = getCookieNames();

    try {
      if (expectedContext === 'anon') {
        const anonCookie = req.cookies?.[cookieNames.anonCsrfId];
        if (!anonCookie) {
          logSecurityEvent('warn', 'csrf_missing_anon_cookie', {}, req);
          return res.status(403).json({
            ok: false,
            code: 'CSRF_INVALID',
            message: 'Missing security binding context. Refresh and try again.',
          });
        }

        const verification = verifyCsrfToken(
          {
            rawToken: rawCsrfToken,
            expectedContext: 'anon',
            serverBoundSubject: buildAnonSubject(anonCookie),
          },
          securityConfig,
        );

        if (!verification.ok) {
          logSecurityEvent('warn', 'csrf_anon_rejected', { code: verification.code }, req);
          return res.status(verification.status).json({
            ok: false,
            code: verification.code,
            message: 'Invalid or expired security token. Please submit again.',
          });
        }

        req.csrfContext = verification;
        return next();
      }

      if (expectedContext === 'sess') {
        const resolved = req.authSession
          ? { status: 'active', session: req.authSession, user: req.authUser }
          : await resolveSessionFn(req);

        if (resolved.status !== 'active') {
          return res.status(401).json({
            ok: false,
            code: 'UNAUTHENTICATED',
            message: 'Authentication required.',
          });
        }

        req.authSession = resolved.session;
        req.authUser = resolved.user;

        const verification = verifyCsrfToken(
          {
            rawToken: rawCsrfToken,
            expectedContext: 'sess',
            serverBoundSubject: buildSessionSubject(
              resolved.session.id,
              resolved.session.tokenHash,
            ),
          },
          securityConfig,
        );

        if (!verification.ok) {
          logSecurityEvent('warn', 'csrf_sess_rejected', { code: verification.code }, req);
          return res.status(verification.status).json({
            ok: false,
            code: verification.code,
            message: 'Invalid or expired session security token.',
          });
        }

        req.csrfContext = verification;
        return next();
      }

      if (expectedContext === 'pend') {
        const signupId = String(
          req.get('x-pending-signup-id') || req.body?.signupId || '',
        ).trim();

        if (!TX_ID_REGEX.test(signupId)) {
          return res.status(403).json({
            ok: false,
            code: 'CSRF_INVALID',
            message: 'Security verification failed or sign-up session is unavailable.',
          });
        }

        const rawPendCookie = req.cookies?.[`${cookieNames.pendingSignupPrefix}${signupId}`];
        const parsedCookie = parseBucketCookieValue(rawPendCookie);
        if (!parsedCookie) {
          return res.status(403).json({
            ok: false,
            code: 'CSRF_INVALID',
            message: 'Security verification failed or sign-up session is unavailable.',
          });
        }

        const record = await getPendingRecordFn({
          bucketTag: parsedCookie.bucketTag,
          signupId,
        });

        if (!record) {
          logSecurityEvent('warn', 'csrf_pending_record_absent', { signupId }, req);
          return res.status(403).json({
            ok: false,
            code: 'CSRF_INVALID',
            message: 'Security verification failed or this sign-up session is no longer active. Please restart Google Sign-In.',
          });
        }

        const cookieHash = sha256Hex(parsedCookie.secret);
        if (
          !record.pendingTokenHash ||
          !record.csrfHash ||
          record.bucketTag !== parsedCookie.bucketTag ||
          !timingSafeEqualStrings(cookieHash, record.pendingTokenHash)
        ) {
          return res.status(403).json({
            ok: false,
            code: 'CSRF_INVALID',
            message: 'Security verification failed.',
          });
        }

        const verification = verifyCsrfToken(
          {
            rawToken: rawCsrfToken,
            expectedContext: 'pend',
            serverBoundSubject: buildPendingSubject(
              signupId,
              record.pendingTokenHash,
              record.csrfHash,
            ),
          },
          securityConfig,
        );

        if (!verification.ok) {
          logSecurityEvent('warn', 'csrf_pend_rejected', { code: verification.code }, req);
          return res.status(verification.status).json({
            ok: false,
            code: verification.code,
            message: 'Invalid or expired security token.',
          });
        }

        if (Date.now() >= Number(record.expiresAtMs || 0)) {
          return res.status(410).json({
            ok: false,
            code: 'PENDING_SIGNUP_EXPIRED',
            message: 'Your pending Google sign-up session has expired. Please start again.',
          });
        }

        req.pendingContext = {
          signupId,
          bucketTag: parsedCookie.bucketTag,
          pendingToken: parsedCookie.secret,
          record,
        };
        req.csrfContext = verification;
        return next();
      }

      return res.status(500).json({
        ok: false,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Invalid CSRF context configuration.',
      });
    } catch (error) {
      logSecurityEvent(
        'error',
        'csrf_validation_unavailable',
        { context: expectedContext, code: error.code },
        req,
      );
      return res.status(error.statusCode || 503).json({
        ok: false,
        code: error.code || 'SERVICE_UNAVAILABLE',
        message: 'Security validation service is temporarily unavailable.',
      });
    }
  };
}

module.exports = {
  extractOriginFromRequest,
  enforceOriginAllowlist,
  createRequireCsrf,
};
