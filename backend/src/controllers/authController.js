const { env } = require('../config/env');
const {
  clearSmartTaskCookie,
  getCookieNames,
  setSmartTaskCookie,
} = require('../config/cookies');
const { resolveActiveSession } = require('../middleware/authMiddleware');
const {
  buildAnonSubject,
  buildPendingSubject,
  buildSessionSubject,
  issueCsrfToken,
  sha256Hex,
  timingSafeEqualStrings,
} = require('../services/csrfService');
const {
  claimOAuthConsuming,
  commitPendingSignupFromCallback,
  deriveBucketTag,
  getPendingRecord,
  parseBucketCookieValue,
  releaseOAuthTransaction,
  reserveOAuthTransaction,
  TX_ID_REGEX,
} = require('../services/quotaService');
const {
  buildGoogleAuthorizationUrl,
  createPkcePair,
  exchangeAndVerifyGoogleCode,
  isGoogleOAuthConfigured,
} = require('../services/googleOAuthService');
const {
  completePendingGoogleSignup,
  generateHexId,
  generateOpaqueSecret,
  loginWithPassword,
  logoutSingleSession,
  reconcileOAuthLinkCommitOnPrimary,
  reconcileOAuthLoginCommitOnPrimary,
  recoverPendingGoogleSignup,
  registerLocalAccount,
  resendVerificationEmail,
  resolveGoogleCallbackInDb,
  verifyEmailTokenAndActivate,
} = require('../services/authService');
const {
  getMailConfigurationStatus,
  runOutboxWorkerPass,
} = require('../services/outboxService');
const { logSecurityEvent } = require('../utils/securityLogger');

function primaryFrontendOrigin() {
  return env.frontendOrigins[0] || 'http://localhost:5173';
}

function getVerifiedClientIp(req, isProduction = env.isProduction) {
  if (isProduction) {
    return typeof req?.clientIp === 'string' && req.clientIp ? req.clientIp : null;
  }
  return req?.clientIp || req?.ip || null;
}

function ensureBqidCookie(req, res, cookieNames = getCookieNames()) {
  const existing = req.cookies?.[cookieNames.bqid];
  if (existing) {
    return existing;
  }
  const freshBqid = generateOpaqueSecret(32);
  setSmartTaskCookie(res, cookieNames.bqid, freshBqid, env.security.bqidTtlSeconds);
  return freshBqid;
}

function ensureAnonCsrfIdCookie(req, res, cookieNames = getCookieNames()) {
  const existing = req.cookies?.[cookieNames.anonCsrfId];
  if (existing) {
    return existing;
  }
  const freshAnonId = generateOpaqueSecret(32);
  setSmartTaskCookie(
    res,
    cookieNames.anonCsrfId,
    freshAnonId,
    env.security.anonCsrfTtlSeconds,
  );
  return freshAnonId;
}

async function getCsrfToken(req, res) {
  try {
    const cookieNames = getCookieNames();
    ensureBqidCookie(req, res, cookieNames);
    const anonCsrfId = ensureAnonCsrfIdCookie(req, res, cookieNames);

    const issued = issueCsrfToken({
      context: 'anon',
      serverBoundSubject: buildAnonSubject(anonCsrfId),
    });

    return res.status(200).json({
      ok: true,
      context: 'anon',
      csrfToken: issued.token,
      issuedAtSec: issued.issuedAtSec,
      expiresAtSec: issued.expiresAtSec,
    });
  } catch (error) {
    logSecurityEvent('error', 'csrf_issue_failed', { code: error.code }, req);
    return res.status(error.statusCode || 503).json({
      ok: false,
      code: error.code || 'SERVICE_UNAVAILABLE',
      message: 'Security initialization failed.',
    });
  }
}

async function getCurrentSession(req, res) {
  try {
    const resolved = await resolveActiveSession(req);
    const cookieNames = getCookieNames();

    if (resolved.status !== 'active') {
      if (
        resolved.status === 'invalid' ||
        resolved.status === 'expired_or_revoked' ||
        resolved.status === 'inactive_account'
      ) {
        clearSmartTaskCookie(res, cookieNames.session);
      }
      return res.status(401).json({
        ok: false,
        code: 'UNAUTHENTICATED',
        message: 'Not signed in.',
      });
    }

    const sessionMaxExpiresSec = Math.floor(resolved.session.expiresAtMs / 1000);
    const csrf = issueCsrfToken({
      context: 'sess',
      serverBoundSubject: buildSessionSubject(
        resolved.session.id,
        resolved.session.tokenHash,
      ),
      maxExpiresAtSec: sessionMaxExpiresSec,
    });

    return res.status(200).json({
      ok: true,
      authenticated: true,
      user: resolved.user,
      needsOnboarding: resolved.user.needsOnboarding,
      csrfToken: csrf.token,
      csrfIssuedAtSec: csrf.issuedAtSec,
      csrfExpiresAtSec: csrf.expiresAtSec,
      sessionExpiresAt: resolved.session.expiresAt,
    });
  } catch (error) {
    logSecurityEvent('error', 'me_check_failed', { code: error.code }, req);
    return res.status(error.statusCode || 503).json({
      ok: false,
      code: error.code || 'SERVICE_UNAVAILABLE',
      message: 'Authentication backend unavailable.',
    });
  }
}

async function postLogin(req, res) {
  try {
    const cookieNames = getCookieNames();
    const activeCheck = await resolveActiveSession(req);
    if (activeCheck.status === 'active') {
      logSecurityEvent('warn', 'login_rejected_already_authenticated', {}, req);
      return res.status(409).json({
        ok: false,
        code: 'ALREADY_AUTHENTICATED',
        message: 'This browser already has an active session. Sign out before switching accounts.',
      });
    }

    const { identifier, email, password } = req.body || {};
    const loginResult = await loginWithPassword({
      identifier: identifier ?? email,
      password,
      ipAddress: getVerifiedClientIp(req),
      userAgent: req.get('user-agent'),
    });

    if (!loginResult.ok) {
      logSecurityEvent('warn', 'login_failed', { code: loginResult.code }, req);
      return res.status(loginResult.status).json({
        ok: false,
        code: loginResult.code,
        message: loginResult.message,
      });
    }

    const sessionMaxAgeSec = env.security.sessionTtlHours * 3600;
    setSmartTaskCookie(res, cookieNames.session, loginResult.sessionSecret, sessionMaxAgeSec);

    const sessionMaxExpiresSec = Math.floor(
      new Date(loginResult.sessionExpiresAt).getTime() / 1000,
    );
    const csrf = issueCsrfToken({
      context: 'sess',
      serverBoundSubject: buildSessionSubject(
        loginResult.sessionId,
        loginResult.sessionTokenHash,
      ),
      maxExpiresAtSec: sessionMaxExpiresSec,
    });

    logSecurityEvent('info', 'login_succeeded', { userId: loginResult.user.id }, req);
    return res.status(200).json({
      ok: true,
      user: loginResult.user,
      needsOnboarding: loginResult.needsOnboarding,
      csrfToken: csrf.token,
      csrfIssuedAtSec: csrf.issuedAtSec,
      csrfExpiresAtSec: csrf.expiresAtSec,
    });
  } catch (error) {
    logSecurityEvent('error', 'login_error', { code: error.code }, req);
    return res.status(error.statusCode || 503).json({
      ok: false,
      code: error.code || 'SERVICE_UNAVAILABLE',
      message: 'Authentication service is temporarily unavailable.',
    });
  }
}

async function postLogout(req, res) {
  try {
    const cookieNames = getCookieNames();
    await logoutSingleSession({ session: req.authSession });

    clearSmartTaskCookie(res, cookieNames.session);
    const anonCsrfId = ensureAnonCsrfIdCookie(req, res, cookieNames);
    const anonCsrf = issueCsrfToken({
      context: 'anon',
      serverBoundSubject: buildAnonSubject(anonCsrfId),
    });

    logSecurityEvent('info', 'logout_succeeded', { userId: req.authUser?.id }, req);
    return res.status(200).json({
      ok: true,
      csrfToken: anonCsrf.token,
      csrfIssuedAtSec: anonCsrf.issuedAtSec,
      csrfExpiresAtSec: anonCsrf.expiresAtSec,
    });
  } catch (error) {
    logSecurityEvent('error', 'logout_failed', { code: error.code }, req);
    return res.status(error.statusCode || 503).json({
      ok: false,
      code: error.code || 'SERVICE_UNAVAILABLE',
      message: 'Logout could not be completed cleanly.',
    });
  }
}

async function startGoogleOAuth(req, res) {
  const redirectLoginError = (errorCode) =>
    res.redirect(302, `${primaryFrontendOrigin()}/login?oauthError=${encodeURIComponent(errorCode)}`);

  if (!isGoogleOAuthConfigured()) {
    return redirectLoginError('google_not_configured');
  }

  const rawMode = String(req.query?.mode || 'login').trim();
  const mode = rawMode === 'register' || rawMode === 'link' ? rawMode : 'login';

  const cookieNames = getCookieNames();
  let initUserId = null;
  let initSessionTokenHash = null;

  try {
    const active = await resolveActiveSession(req);
    if (mode === 'link') {
      if (active.status !== 'active') {
        return redirectLoginError('link_requires_session');
      }
      initUserId = active.user.id;
      initSessionTokenHash = active.session.tokenHash;
    } else if (active.status === 'active') {
      return redirectLoginError('already_authenticated');
    }
  } catch (error) {
    logSecurityEvent('error', 'oauth_start_session_check_failed', { code: error.code }, req);
    return redirectLoginError('service_unavailable');
  }

  const bqid = ensureBqidCookie(req, res, cookieNames);
  ensureAnonCsrfIdCookie(req, res, cookieNames);

  let bucketTag;
  try {
    ({ bucketTag } = deriveBucketTag(bqid));
  } catch (error) {
    logSecurityEvent('error', 'oauth_start_quota_keyring_failed', { code: error.code }, req);
    return redirectLoginError('service_unavailable');
  }

  const txId = generateHexId(16);
  const txSecret = generateOpaqueSecret(32);
  const stateNonce = generateOpaqueSecret(24);
  const state = `${txId}.${stateNonce}`;
  const nonce = generateOpaqueSecret(24);
  const { codeVerifier, codeChallenge } = createPkcePair();
  const nowMs = Date.now();
  const expiresAtMs = nowMs + env.security.oauthTxTtlMs;

  const txRecord = {
    txId,
    bucketTag,
    status: 'pending',
    mode,
    initUserId,
    initSessionTokenHash,
    stateHash: sha256Hex(state),
    txSecretHash: sha256Hex(txSecret),
    nonce,
    codeVerifierEnc: codeVerifier,
    createdAtMs: nowMs,
    expiresAtMs,
  };

  try {
    const reserveStatus = await reserveOAuthTransaction({
      bucketTag,
      txId,
      txRecord,
      ttlMs: env.security.oauthTxTtlMs,
    });

    if (reserveStatus === 'CAP_EXCEEDED') {
      logSecurityEvent('warn', 'oauth_quota_exceeded', {}, req);
      return redirectLoginError('too_many_oauth_attempts');
    }
    if (reserveStatus !== 'OK') {
      logSecurityEvent('error', 'oauth_reserve_failed', { reserveStatus }, req);
      return redirectLoginError('service_unavailable');
    }
  } catch (error) {
    logSecurityEvent('error', 'oauth_redis_unavailable', { code: error.code }, req);
    return redirectLoginError('service_unavailable');
  }

  try {
    const authUrl = buildGoogleAuthorizationUrl({ state, nonce, codeChallenge });
    setSmartTaskCookie(
      res,
      `${cookieNames.oauthTxPrefix}${txId}`,
      `${bucketTag}.${txSecret}`,
      Math.floor(env.security.oauthTxTtlMs / 1000),
    );
    logSecurityEvent('info', 'oauth_transaction_started', { txId, mode }, req);
    return res.redirect(302, authUrl);
  } catch (error) {
    await releaseOAuthTransaction({
      bucketTag,
      txId,
      requiredStatus: 'pending',
      terminalStatus: 'failed',
      expectedStateHash: txRecord.stateHash,
      expectedTxSecretHash: txRecord.txSecretHash,
    }).catch(() => {});
    logSecurityEvent('error', 'oauth_redirect_build_failed', { code: error.code }, req);
    return redirectLoginError('google_not_configured');
  }
}

async function handleGoogleCallback(req, res) {
  const redirectLoginError = (errorCode) =>
    res.redirect(302, `${primaryFrontendOrigin()}/login?oauthError=${encodeURIComponent(errorCode)}`);

  try {
    const cookieNames = getCookieNames();
    const rawState = String(req.query?.state || '');
    const stateMatch = /^([a-f0-9]{32})\.([A-Za-z0-9_-]{22,64})$/.exec(rawState);

    if (!stateMatch) {
      return redirectLoginError('invalid_oauth_state');
    }

    const txId = stateMatch[1];
    const cookieName = `${cookieNames.oauthTxPrefix}${txId}`;
    const parsedCookie = parseBucketCookieValue(req.cookies?.[cookieName]);

    if (!parsedCookie) {
      return redirectLoginError('missing_oauth_cookie');
    }

    const { bucketTag, secret: txSecret } = parsedCookie;
    const expectedStateHash = sha256Hex(rawState);
    const expectedTxSecretHash = sha256Hex(txSecret);

    if (req.query?.error) {
      const relStatus = await releaseOAuthTransaction({
        bucketTag,
        txId,
        requiredStatus: 'pending',
        terminalStatus: 'failed',
        expectedStateHash,
        expectedTxSecretHash,
      }).catch(() => 'ERROR');
      if (relStatus === 'OK' || relStatus === 'MISSING') {
        clearSmartTaskCookie(res, cookieName);
      }
      return redirectLoginError('google_access_denied');
    }

    const rawCode = String(req.query?.code || '');
    if (!rawCode) {
      clearSmartTaskCookie(res, cookieName);
      return redirectLoginError('missing_authorization_code');
    }

    let claimedTx;
    try {
      const claimRes = await claimOAuthConsuming({
        bucketTag,
        txId,
        expectedStateHash,
        expectedTxSecretHash,
      });
      if (!Array.isArray(claimRes) || claimRes[0] !== 'OK') {
        clearSmartTaskCookie(res, cookieName);
        return redirectLoginError('oauth_transaction_invalid_or_expired');
      }
      claimedTx = JSON.parse(claimRes[1]);
    } catch (error) {
      logSecurityEvent('error', 'oauth_claim_failed', { code: error.code, txId }, req);
      return redirectLoginError('service_unavailable');
    }

    let claims;
    try {
      claims = await exchangeAndVerifyGoogleCode({
        code: rawCode,
        codeVerifier: claimedTx.codeVerifierEnc,
        expectedNonce: claimedTx.nonce,
      });
    } catch (error) {
      const isProviderRejection =
        error.statusCode === 400 ||
        error.statusCode === 401 ||
        error.code === 'OAUTH_INVALID_CLAIMS' ||
        error.code === 'OAUTH_MISSING_ID_TOKEN';

      if (isProviderRejection) {
        await releaseOAuthTransaction({
          bucketTag,
          txId,
          requiredStatus: 'consuming',
          terminalStatus: 'failed',
          expectedStateHash,
          expectedTxSecretHash,
        }).catch(() => {});
        clearSmartTaskCookie(res, cookieName);
        logSecurityEvent('warn', 'oauth_provider_rejected', { txId, code: error.code }, req);
        return redirectLoginError('google_auth_failed');
      }

      // OAuth-B: uncertain timeout/network outcome never reverts to pending and never retries code.
      clearSmartTaskCookie(res, cookieName);
      logSecurityEvent('error', 'oauth_exchange_uncertain', { txId }, req);
      return redirectLoginError('google_exchange_uncertain');
    }

    const dbOutcome = await resolveGoogleCallbackInDb({
      tx: claimedTx,
      claims,
      ipAddress: getVerifiedClientIp(req),
      userAgent: req.get('user-agent'),
    });

    if (dbOutcome.outcome === 'db_error') {
      if (!dbOutcome.commitAttempted) {
        await releaseOAuthTransaction({
          bucketTag,
          txId,
          requiredStatus: 'consuming',
          terminalStatus: 'failed',
          expectedStateHash,
          expectedTxSecretHash,
        }).catch(() => {});
        clearSmartTaskCookie(res, cookieName);
        return redirectLoginError('service_unavailable');
      }

      try {
        if (claimedTx.mode === 'link') {
          const linked = await reconcileOAuthLinkCommitOnPrimary({
            userId: claimedTx.initUserId,
            verifiedSub: claims.sub,
          });
          if (linked.found) {
            await releaseOAuthTransaction({
              bucketTag,
              txId,
              requiredStatus: 'consuming',
              terminalStatus: 'consumed',
              expectedStateHash,
              expectedTxSecretHash,
            }).catch(() => {});
            clearSmartTaskCookie(res, cookieName);
            return res.redirect(302, `${primaryFrontendOrigin()}/settings?linked=google`);
          }
        } else {
          const reconciled = await reconcileOAuthLoginCommitOnPrimary({
            expectedSessionTokenHash: dbOutcome.expectedSessionTokenHash,
            verifiedSub: claims.sub,
          });

          if (reconciled.found) {
            await releaseOAuthTransaction({
              bucketTag,
              txId,
              requiredStatus: 'consuming',
              terminalStatus: 'consumed',
              expectedStateHash,
              expectedTxSecretHash,
            }).catch(() => {});
            clearSmartTaskCookie(res, cookieName);
            setSmartTaskCookie(
              res,
              cookieNames.session,
              dbOutcome.sessionSecret,
              env.security.sessionTtlHours * 3600,
            );
            return res.redirect(
              302,
              `${primaryFrontendOrigin()}${reconciled.needsOnboarding ? '/onboarding' : '/dashboard'}`,
            );
          }
        }

        // Ambiguous COMMIT/connection error: never assume rollback or mark failed; keep tx in consuming until TTL.
        clearSmartTaskCookie(res, cookieName);
        logSecurityEvent('warn', 'oauth_commit_reconciliation_uncertain', { txId, mode: claimedTx.mode }, req);
        return redirectLoginError('service_unavailable');
      } catch (error) {
        // Primary DB unreachable: never mark failed or issue replacement session.
        clearSmartTaskCookie(res, cookieName);
        logSecurityEvent('error', 'oauth_commit_reconciliation_failed', { txId, code: error?.code }, req);
        return redirectLoginError('service_unavailable');
      }
    }

    if (dbOutcome.outcome === 'login_ok') {
      await releaseOAuthTransaction({
        bucketTag,
        txId,
        requiredStatus: 'consuming',
        terminalStatus: 'consumed',
        expectedStateHash,
        expectedTxSecretHash,
      }).catch(() => {});
      clearSmartTaskCookie(res, cookieName);
      setSmartTaskCookie(
        res,
        cookieNames.session,
        dbOutcome.sessionSecret,
        env.security.sessionTtlHours * 3600,
      );
      logSecurityEvent('info', 'oauth_login_succeeded', { userId: dbOutcome.user.id }, req);
      return res.redirect(
        302,
        `${primaryFrontendOrigin()}${dbOutcome.needsOnboarding ? '/onboarding' : '/dashboard'}`,
      );
    }

    if (dbOutcome.outcome === 'account_link_required') {
      await releaseOAuthTransaction({
        bucketTag,
        txId,
        requiredStatus: 'consuming',
        terminalStatus: 'consumed',
        expectedStateHash,
        expectedTxSecretHash,
      }).catch(() => {});
      clearSmartTaskCookie(res, cookieName);
      return redirectLoginError('account_link_required');
    }

    if (dbOutcome.outcome === 'new_pending_signup') {
      const recoveryKeyVersion = env.security.serverRecoveryActiveKeyVersion;
      if (!recoveryKeyVersion || !env.security.serverRecoveryKeys?.[recoveryKeyVersion]) {
        clearSmartTaskCookie(res, cookieName);
        return redirectLoginError('service_unavailable');
      }

      const signupId = generateHexId(16);
      const pendingToken = generateOpaqueSecret(32);
      const pendingTokenHash = sha256Hex(pendingToken);
      const csrfHash = sha256Hex(generateOpaqueSecret(32));
      const expiresAtMs = Date.now() + env.security.pendingSignupTtlMs;

      const pendingRecord = {
        signupId,
        bucketTag,
        pendingTokenHash,
        csrfHash,
        verifiedSub: claims.sub,
        verifiedEmail: claims.email,
        verifiedName: claims.name,
        recoveryKeyVersion,
        status: 'active',
        attemptsUsed: 0,
        expiresAtMs,
      };

      try {
        const commitRes = await commitPendingSignupFromCallback({
          bucketTag,
          txId,
          signupId,
          pendingRecord,
        });

        clearSmartTaskCookie(res, cookieName);

        if (commitRes === 'PEND_CAP_EXCEEDED') {
          return redirectLoginError('too_many_pending_signups');
        }
        if (commitRes !== 'OK') {
          logSecurityEvent('error', 'pending_signup_commit_failed', { commitRes }, req);
          return redirectLoginError('service_unavailable');
        }

        setSmartTaskCookie(
          res,
          `${cookieNames.pendingSignupPrefix}${signupId}`,
          `${bucketTag}.${pendingToken}`,
          Math.floor(env.security.pendingSignupTtlMs / 1000),
        );
        return res.redirect(
          302,
          `${primaryFrontendOrigin()}/google-pending-signup?signup=${encodeURIComponent(signupId)}`,
        );
      } catch (error) {
        clearSmartTaskCookie(res, cookieName);
        logSecurityEvent('error', 'pending_signup_redis_error', { code: error.code }, req);
        return redirectLoginError('service_unavailable');
      }
    }

    await releaseOAuthTransaction({
      bucketTag,
      txId,
      requiredStatus: 'consuming',
      terminalStatus: 'consumed',
      expectedStateHash,
      expectedTxSecretHash,
    }).catch(() => {});
    clearSmartTaskCookie(res, cookieName);

    if (dbOutcome.outcome === 'linked_ok' || dbOutcome.outcome === 'linked_already') {
      return res.redirect(302, `${primaryFrontendOrigin()}/settings?linked=google`);
    }

    return redirectLoginError(dbOutcome.outcome || 'google_auth_failed');
  } catch (error) {
    logSecurityEvent('error', 'oauth_callback_unexpected_error', { code: error?.code }, req);
    return redirectLoginError('service_unavailable');
  }
}

async function getPendingSignupDetails(req, res) {
  const signupId = String(req.query?.signupId || '').trim();
  if (!TX_ID_REGEX.test(signupId)) {
    return res.status(400).json({
      ok: false,
      code: 'MALFORMED_REQUEST',
      message: 'Invalid pending signup identifier.',
    });
  }

  const cookieNames = getCookieNames();
  const parsedCookie = parseBucketCookieValue(
    req.cookies?.[`${cookieNames.pendingSignupPrefix}${signupId}`],
  );
  if (!parsedCookie) {
    return res.status(403).json({
      ok: false,
      code: 'PENDING_SIGNUP_UNAVAILABLE',
      message: 'Pending Google sign-up session is missing or unavailable.',
    });
  }

  try {
    const rec = await getPendingRecord({ bucketTag: parsedCookie.bucketTag, signupId });
    if (!rec || Date.now() >= Number(rec.expiresAtMs || 0)) {
      clearSmartTaskCookie(res, `${cookieNames.pendingSignupPrefix}${signupId}`);
      return res.status(410).json({
        ok: false,
        code: 'PENDING_SIGNUP_EXPIRED',
        message: 'Your pending Google sign-up session expired. Please sign in with Google again.',
      });
    }

    if (
      !timingSafeEqualStrings(sha256Hex(parsedCookie.secret), rec.pendingTokenHash) ||
      rec.bucketTag !== parsedCookie.bucketTag ||
      !rec.csrfHash
    ) {
      return res.status(403).json({
        ok: false,
        code: 'CSRF_INVALID',
        message: 'Invalid pending sign-up credentials.',
      });
    }

    const csrf = issueCsrfToken({
      context: 'pend',
      serverBoundSubject: buildPendingSubject(signupId, rec.pendingTokenHash, rec.csrfHash),
      maxExpiresAtSec: Math.floor(rec.expiresAtMs / 1000),
    });

    return res.status(200).json({
      ok: true,
      signupId,
      verifiedName: rec.verifiedName || '',
      remainingAttempts: Math.max(0, 3 - Number(rec.attemptsUsed || 0)),
      status: rec.status,
      expiresAtMs: rec.expiresAtMs,
      csrfToken: csrf.token,
      csrfIssuedAtSec: csrf.issuedAtSec,
      csrfExpiresAtSec: csrf.expiresAtSec,
    });
  } catch (error) {
    logSecurityEvent('error', 'pending_signup_fetch_failed', { code: error.code }, req);
    return res.status(error.statusCode || 503).json({
      ok: false,
      code: error.code || 'SERVICE_UNAVAILABLE',
      message: 'Pending sign-up service unavailable.',
    });
  }
}

async function issueSessionCsrfForCookie(result, cookieNames) {
  const sessHash = result.sessionTokenHash || sha256Hex(result.sessionSecret);
  let sessionId = result.sessionId || null;

  if (!sessionId) {
    const sessionInfo = await resolveActiveSession({
      cookies: { [cookieNames.session]: result.sessionSecret },
    }).catch(() => null);
    sessionId = sessionInfo?.session?.id || null;
  }

  if (!sessionId) {
    return null;
  }

  return issueCsrfToken({
    context: 'sess',
    serverBoundSubject: buildSessionSubject(sessionId, sessHash),
    maxExpiresAtSec: Math.floor(new Date(result.sessionExpiresAt).getTime() / 1000),
  });
}

async function postCompletePendingSignup(req, res) {
  try {
    const cookieNames = getCookieNames();
    const result = await completePendingGoogleSignup({
      pendingContext: req.pendingContext,
      usernameInput: req.body?.username,
      ipAddress: getVerifiedClientIp(req),
      userAgent: req.get('user-agent'),
    });

    if (!result.ok) {
      if (
        result.exhausted ||
        result.status === 410 ||
        result.code === 'ACCOUNT_LINK_REQUIRED' ||
        result.code === 'GOOGLE_ACCOUNT_ALREADY_REGISTERED'
      ) {
        clearSmartTaskCookie(
          res,
          `${cookieNames.pendingSignupPrefix}${req.pendingContext.signupId}`,
        );
      }
      return res.status(result.status).json({
        ok: false,
        code: result.code,
        remainingAttempts: result.remainingAttempts,
        exhausted: Boolean(result.exhausted),
        preCommit: Boolean(result.preCommit),
        message: result.message,
      });
    }

    clearSmartTaskCookie(
      res,
      `${cookieNames.pendingSignupPrefix}${req.pendingContext.signupId}`,
    );
    setSmartTaskCookie(
      res,
      cookieNames.session,
      result.sessionSecret,
      env.security.sessionTtlHours * 3600,
    );

    const sessCsrf = await issueSessionCsrfForCookie(result, cookieNames);

    return res.status(200).json({
      ok: true,
      user: result.user,
      needsOnboarding: true,
      csrfToken: sessCsrf?.token || null,
      csrfExpiresAtSec: sessCsrf?.expiresAtSec || null,
    });
  } catch (error) {
    logSecurityEvent('error', 'pending_signup_complete_error', { code: error?.code }, req);
    return res.status(503).json({
      ok: false,
      code: 'SERVICE_UNAVAILABLE',
      message: 'Account creation encountered an unexpected error. Retrying verification cleanly.',
    });
  }
}

async function postRecoverPendingSignup(req, res) {
  try {
    const cookieNames = getCookieNames();
    const result = await recoverPendingGoogleSignup({
      pendingContext: req.pendingContext,
    });

    if (!result.ok) {
      if (result.status === 410) {
        clearSmartTaskCookie(
          res,
          `${cookieNames.pendingSignupPrefix}${req.pendingContext.signupId}`,
        );
      }
      return res.status(result.status).json({
        ok: false,
        code: result.code,
        canRetryUsername: Boolean(result.canRetryUsername),
        message: result.message,
      });
    }

    clearSmartTaskCookie(
      res,
      `${cookieNames.pendingSignupPrefix}${req.pendingContext.signupId}`,
    );
    setSmartTaskCookie(
      res,
      cookieNames.session,
      result.sessionSecret,
      env.security.sessionTtlHours * 3600,
    );

    const sessCsrf = await issueSessionCsrfForCookie(result, cookieNames);

    return res.status(200).json({
      ok: true,
      user: result.user,
      needsOnboarding: result.needsOnboarding,
      csrfToken: sessCsrf?.token || null,
      csrfExpiresAtSec: sessCsrf?.expiresAtSec || null,
    });
  } catch (error) {
    logSecurityEvent('error', 'pending_signup_recover_error', { code: error?.code }, req);
    return res.status(503).json({
      ok: false,
      code: 'SERVICE_UNAVAILABLE',
      message: 'Session recovery temporarily unavailable. Please retry shortly.',
    });
  }
}

async function postRegister(req, res) {
  try {
    const activeCheck = await resolveActiveSession(req);
    if (activeCheck.status === 'active') {
      return res.status(409).json({
        ok: false,
        code: 'ALREADY_AUTHENTICATED',
        message: 'This browser already has an active session. Sign out before creating another account.',
      });
    }

    const result = await registerLocalAccount({
      fullName: req.body?.fullName,
      displayName: req.body?.displayName,
      username: req.body?.username,
      email: req.body?.email,
      password: req.body?.password,
      frontendOrigin: primaryFrontendOrigin(),
    });

    if (!result.ok) {
      logSecurityEvent('warn', 'register_rejected', { code: result.code }, req);
      return res.status(result.status).json({
        ok: false,
        code: result.code,
        message: result.message,
      });
    }

    const mailStatus = getMailConfigurationStatus();
    if (result.outboxId && mailStatus.configured) {
      runOutboxWorkerPass({ limit: 5 }).catch((err) => {
        logSecurityEvent('warn', 'outbox_immediate_dispatch_deferred', { code: err?.code }, req);
      });
    }

    logSecurityEvent('info', 'register_submitted', { code: result.code }, req);
    return res.status(result.status).json({
      ok: true,
      code: result.code,
      emailDeliveryConfigured: mailStatus.configured,
      message: result.message,
    });
  } catch (error) {
    logSecurityEvent('error', 'register_error', { code: error?.code }, req);
    return res.status(error?.statusCode || 503).json({
      ok: false,
      code: error?.code || 'SERVICE_UNAVAILABLE',
      message: 'Registration service is temporarily unavailable.',
    });
  }
}

async function postVerifyEmail(req, res) {
  try {
    const cookieNames = getCookieNames();
    const activeCheck = await resolveActiveSession(req);
    if (activeCheck.status === 'active') {
      return res.status(409).json({
        ok: false,
        code: 'ALREADY_AUTHENTICATED',
        message: 'This browser already has an active session. Sign out before verifying a new account.',
      });
    }

    const result = await verifyEmailTokenAndActivate({
      token: req.body?.token,
      ipAddress: getVerifiedClientIp(req),
      userAgent: req.get('user-agent'),
    });

    if (!result.ok) {
      logSecurityEvent('warn', 'verify_email_rejected', { code: result.code }, req);
      return res.status(result.status).json({
        ok: false,
        code: result.code,
        message: result.message,
      });
    }

    setSmartTaskCookie(
      res,
      cookieNames.session,
      result.sessionSecret,
      env.security.sessionTtlHours * 3600,
    );

    const sessCsrf = await issueSessionCsrfForCookie(result, cookieNames);

    logSecurityEvent('info', 'email_verification_activated', { userId: result.user.id }, req);
    return res.status(200).json({
      ok: true,
      user: result.user,
      needsOnboarding: result.needsOnboarding,
      csrfToken: sessCsrf?.token || null,
      csrfExpiresAtSec: sessCsrf?.expiresAtSec || null,
    });
  } catch (error) {
    logSecurityEvent('error', 'verify_email_error', { code: error?.code }, req);
    return res.status(error?.statusCode || 503).json({
      ok: false,
      code: error?.code || 'SERVICE_UNAVAILABLE',
      message: 'Email verification service is temporarily unavailable.',
    });
  }
}

async function postResendVerification(req, res) {
  try {
    const result = await resendVerificationEmail({
      email: req.body?.email,
      frontendOrigin: primaryFrontendOrigin(),
    });

    if (!result.ok) {
      return res.status(result.status).json({
        ok: false,
        code: result.code,
        message: result.message,
      });
    }

    const mailStatus = getMailConfigurationStatus();
    if (result.outboxId && mailStatus.configured) {
      runOutboxWorkerPass({ limit: 5 }).catch((err) => {
        logSecurityEvent('warn', 'outbox_resend_dispatch_deferred', { code: err?.code }, req);
      });
    }

    logSecurityEvent('info', 'resend_verification_requested', {}, req);
    return res.status(200).json({
      ok: true,
      code: result.code,
      emailDeliveryConfigured: mailStatus.configured,
      message: result.message,
    });
  } catch (error) {
    logSecurityEvent('error', 'resend_verification_error', { code: error?.code }, req);
    return res.status(error?.statusCode || 503).json({
      ok: false,
      code: error?.code || 'SERVICE_UNAVAILABLE',
      message: 'Verification resend service is temporarily unavailable.',
    });
  }
}

module.exports = {
  getCsrfToken,
  getCurrentSession,
  postRegister,
  postVerifyEmail,
  postResendVerification,
  postLogin,
  postLogout,
  startGoogleOAuth,
  handleGoogleCallback,
  getPendingSignupDetails,
  postCompletePendingSignup,
  postRecoverPendingSignup,
};
