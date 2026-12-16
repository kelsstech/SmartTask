const crypto = require('node:crypto');
const { env } = require('../config/env');

const TOKEN_FORMAT_VERSION = 'v1';
const NONCE_REGEX = /^[A-Za-z0-9_-]{22}$/;
const MAC_REGEX = /^[A-Za-z0-9_-]{43}$/;
const INT_STR_REGEX = /^[1-9][0-9]{9,11}$/;
const KVER_REGEX = /^[1-9][0-9]{0,3}$/;
const ALLOWED_CONTEXTS = new Set(['anon', 'pend', 'sess']);
const MAX_CLOCK_SKEW_SECONDS = 60;

function sha256Hex(input) {
  return crypto.createHash('sha256').update(String(input), 'utf8').digest('hex');
}

function timingSafeEqualStrings(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0 || b.length === 0) {
    return false;
  }
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function getContextMaxTtlSeconds(context, security = env.security) {
  if (context === 'anon') {
    return security.anonCsrfTtlSeconds; // Fixed 3600s, non-sliding
  }
  if (context === 'sess') {
    return security.sessionCsrfTtlSeconds; // Fixed 3600s, non-sliding
  }
  if (context === 'pend') {
    return Math.floor(security.pendingSignupTtlMs / 1000); // 600s cap
  }
  return 0;
}

function buildCsrfHmacInput({
  keyVersion,
  context,
  serverBoundSubject,
  issuedAtSec,
  expiresAtSec,
  nonce,
}) {
  return `st_csrf:${TOKEN_FORMAT_VERSION}:${keyVersion}:${context}:${serverBoundSubject}:${issuedAtSec}:${expiresAtSec}:${nonce}`;
}

function computeCsrfMac(secret, input) {
  return crypto.createHmac('sha256', secret).update(input, 'utf8').digest('base64url');
}

function buildAnonSubject(anonCsrfId) {
  return `anon:${sha256Hex(anonCsrfId)}`;
}

function buildSessionSubject(sessionId, sessionTokenHash) {
  return `sess:${sessionId}:${sessionTokenHash}`;
}

function buildPendingSubject(signupId, pendingTokenHash, pendingCsrfHash) {
  return `pend:${signupId}:${pendingTokenHash}:${pendingCsrfHash}`;
}

function issueCsrfToken(
  { context, serverBoundSubject, maxExpiresAtSec = null, nowSec = Math.floor(Date.now() / 1000) },
  securityConfig = env.security,
) {
  if (!ALLOWED_CONTEXTS.has(context)) {
    throw new Error(`Unsupported CSRF context "${context}".`);
  }

  const keyring = securityConfig.csrfHmacKeys || {};
  const activeKeyVersion = securityConfig.csrfActiveKeyVersion;
  const signingSecret = activeKeyVersion ? keyring[activeKeyVersion] : null;

  if (!activeKeyVersion || !signingSecret) {
    const error = new Error('CSRF signing keyring is not configured.');
    error.statusCode = 503;
    error.code = 'CSRF_KEYRING_UNAVAILABLE';
    throw error;
  }

  const maxTtl = getContextMaxTtlSeconds(context, securityConfig);
  const issuedAtSec = Number.isInteger(nowSec) ? nowSec : Math.floor(Date.now() / 1000);
  let expiresAtSec = issuedAtSec + maxTtl;

  if (Number.isInteger(maxExpiresAtSec)) {
    expiresAtSec = Math.min(expiresAtSec, maxExpiresAtSec);
  }

  if (expiresAtSec <= issuedAtSec) {
    const error = new Error('CSRF context deadline has already elapsed.');
    error.statusCode = 410;
    error.code = context === 'pend' ? 'PENDING_SIGNUP_EXPIRED' : 'CSRF_EXPIRED';
    throw error;
  }

  const nonce = crypto.randomBytes(16).toString('base64url');
  const macInput = buildCsrfHmacInput({
    keyVersion: activeKeyVersion,
    context,
    serverBoundSubject,
    issuedAtSec,
    expiresAtSec,
    nonce,
  });
  const mac = computeCsrfMac(signingSecret, macInput);

  return {
    token: `${TOKEN_FORMAT_VERSION}.${activeKeyVersion}.${context}.${issuedAtSec}.${expiresAtSec}.${nonce}.${mac}`,
    issuedAtSec,
    expiresAtSec,
    context,
  };
}

function verifyCsrfToken(
  {
    rawToken,
    expectedContext,
    serverBoundSubject,
    nowSec = Math.floor(Date.now() / 1000),
  },
  securityConfig = env.security,
) {
  if (typeof rawToken !== 'string' || rawToken.length === 0 || rawToken.length > 256) {
    return { ok: false, status: 403, code: 'CSRF_INVALID', reason: 'Missing or malformed CSRF token.' };
  }

  const parts = rawToken.split('.');
  if (parts.length !== 7) {
    return { ok: false, status: 403, code: 'CSRF_INVALID', reason: 'Invalid CSRF segment count.' };
  }

  const [formatVer, kVer, ctx, issuedStr, expiresStr, nonce, mac] = parts;
  if (
    formatVer !== TOKEN_FORMAT_VERSION ||
    !KVER_REGEX.test(kVer) ||
    !ALLOWED_CONTEXTS.has(ctx) ||
    !INT_STR_REGEX.test(issuedStr) ||
    !INT_STR_REGEX.test(expiresStr) ||
    !NONCE_REGEX.test(nonce) ||
    !MAC_REGEX.test(mac)
  ) {
    return { ok: false, status: 403, code: 'CSRF_INVALID', reason: 'CSRF grammar violation.' };
  }

  if (ctx !== expectedContext) {
    return { ok: false, status: 403, code: 'CSRF_INVALID', reason: 'CSRF context mismatch.' };
  }

  const issuedAtSec = Number(issuedStr);
  const expiresAtSec = Number(expiresStr);
  const maxTtl = getContextMaxTtlSeconds(ctx, securityConfig);

  if (
    !Number.isSafeInteger(issuedAtSec) ||
    !Number.isSafeInteger(expiresAtSec) ||
    expiresAtSec <= issuedAtSec ||
    expiresAtSec - issuedAtSec > maxTtl
  ) {
    return { ok: false, status: 403, code: 'CSRF_INVALID', reason: 'Invalid CSRF timestamp bounds.' };
  }

  const keyring = securityConfig.csrfHmacKeys || {};
  const activeKeyVersion = securityConfig.csrfActiveKeyVersion;
  if (!activeKeyVersion || !keyring[activeKeyVersion]) {
    return {
      ok: false,
      status: 503,
      code: 'CSRF_KEYRING_UNAVAILABLE',
      reason: 'CSRF keyring unavailable.',
    };
  }

  const key = keyring[kVer];
  if (!key) {
    return { ok: false, status: 403, code: 'CSRF_KEY_RETIRED', reason: 'CSRF key version retired.' };
  }

  if (!serverBoundSubject || typeof serverBoundSubject !== 'string') {
    return { ok: false, status: 403, code: 'CSRF_INVALID', reason: 'Missing server CSRF binding.' };
  }

  const macInput = buildCsrfHmacInput({
    keyVersion: kVer,
    context: ctx,
    serverBoundSubject,
    issuedAtSec,
    expiresAtSec,
    nonce,
  });
  const expectedMac = computeCsrfMac(key, macInput);

  if (!timingSafeEqualStrings(mac, expectedMac)) {
    return { ok: false, status: 403, code: 'CSRF_INVALID', reason: 'Invalid CSRF MAC signature.' };
  }

  if (issuedAtSec > nowSec + MAX_CLOCK_SKEW_SECONDS) {
    return { ok: false, status: 403, code: 'CSRF_INVALID', reason: 'Future CSRF issuedAt.' };
  }

  if (nowSec >= expiresAtSec) {
    return { ok: false, status: 403, code: 'CSRF_EXPIRED', reason: 'CSRF token expired.' };
  }

  return { ok: true, issuedAtSec, expiresAtSec, keyVersion: kVer, context: ctx };
}

module.exports = {
  sha256Hex,
  timingSafeEqualStrings,
  buildAnonSubject,
  buildSessionSubject,
  buildPendingSubject,
  issueCsrfToken,
  verifyCsrfToken,
};
