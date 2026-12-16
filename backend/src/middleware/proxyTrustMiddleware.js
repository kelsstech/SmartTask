const crypto = require('node:crypto');
const net = require('node:net');
const { env } = require('../config/env');
const { logSecurityEvent } = require('../utils/securityLogger');

const PROXY_META_REGEX = /^v([1-9][0-9]{0,3})\.([1-9][0-9]{9,11})\.([A-Za-z0-9_-]{43})$/;
const MAX_CLOCK_SKEW_SECONDS = 60;

function normalizeProxyMethod(method) {
  return String(method || '').trim().toUpperCase();
}

function normalizeProxyPathname(req) {
  const rawUrl = String(req?.originalUrl || req?.url || req?.path || '/');
  try {
    return new URL(rawUrl, 'http://localhost').pathname;
  } catch {
    return '';
  }
}

const EXACT_HEALTH_ENDPOINTS = new Set(['/api/health', '/api/health/live']);

function isExactHealthEndpoint(method, pathname) {
  return method === 'GET' && EXACT_HEALTH_ENDPOINTS.has(pathname);
}

function attachVerifiedClientIp(req, value) {
  Object.defineProperty(req, 'clientIp', {
    value: value ?? null,
    writable: false,
    enumerable: true,
    configurable: false,
  });
}

function buildProxySignatureInput({
  keyVersion,
  issuedAtSec,
  clientIp,
  method,
  pathname,
}) {
  return `st_proxy:v1:${keyVersion}:${issuedAtSec}:${clientIp}:${method}:${pathname}`;
}

function timingSafeEqualBase64Url(expectedMac, providedMac) {
  const expectedBuf = Buffer.from(expectedMac, 'utf8');
  const providedBuf = Buffer.from(providedMac, 'utf8');
  return (
    expectedBuf.length === providedBuf.length &&
    crypto.timingSafeEqual(expectedBuf, providedBuf)
  );
}

function verifySignedProxyHeaders(
  {
    rawMetaHeader,
    rawClientIpHeader,
    method,
    pathname,
    nowSec = Math.floor(Date.now() / 1000),
    maxClockSkewSeconds = MAX_CLOCK_SKEW_SECONDS,
  },
  securityConfig = env.security,
) {
  if (typeof rawMetaHeader !== 'string' || typeof rawClientIpHeader !== 'string') {
    return { ok: false, reason: 'missing_headers' };
  }

  const trimmedMeta = rawMetaHeader.trim();
  const metaMatch = PROXY_META_REGEX.exec(trimmedMeta);
  if (!metaMatch) {
    return { ok: false, reason: 'malformed_meta' };
  }

  const clientIp = rawClientIpHeader.trim();
  if (
    !clientIp ||
    clientIp !== rawClientIpHeader ||
    clientIp.length > 45 ||
    clientIp.includes('%') ||
    net.isIP(clientIp) === 0
  ) {
    return { ok: false, reason: 'invalid_client_ip' };
  }

  const keyVersion = metaMatch[1];
  const issuedAtSec = Number(metaMatch[2]);
  const providedMac = metaMatch[3];

  if (!Number.isSafeInteger(issuedAtSec)) {
    return { ok: false, reason: 'invalid_timestamp' };
  }

  if (Math.abs(nowSec - issuedAtSec) > maxClockSkewSeconds) {
    return { ok: false, reason: 'timestamp_out_of_window' };
  }

  const keyring = securityConfig?.proxyTrustHmacKeys || {};
  const secret = Object.prototype.hasOwnProperty.call(keyring, keyVersion)
    ? keyring[keyVersion]
    : null;
  if (!secret || typeof secret !== 'string') {
    return { ok: false, reason: 'unknown_key_version' };
  }

  const normalizedMethod = normalizeProxyMethod(method);
  if (!normalizedMethod || !pathname) {
    return { ok: false, reason: 'invalid_request_target' };
  }

  const payload = buildProxySignatureInput({
    keyVersion,
    issuedAtSec,
    clientIp,
    method: normalizedMethod,
    pathname,
  });

  const expectedMac = crypto
    .createHmac('sha256', secret)
    .update(payload, 'utf8')
    .digest('base64url');

  if (!timingSafeEqualBase64Url(expectedMac, providedMac)) {
    return { ok: false, reason: 'invalid_signature' };
  }

  return {
    ok: true,
    clientIp,
    keyVersion,
    issuedAtSec,
  };
}

function createProxyTrustMiddleware({
  isProduction = env.isProduction,
  requireSignedProxy = isProduction,
  securityConfig = env.security,
  maxClockSkewSeconds = MAX_CLOCK_SKEW_SECONDS,
  nowFn = () => Date.now(),
} = {}) {
  return (req, res, next) => {
    const method = normalizeProxyMethod(req.method);
    const pathname = normalizeProxyPathname(req);

    if (isExactHealthEndpoint(method, pathname)) {
      attachVerifiedClientIp(req, req.ip || null);
      return next();
    }

    if (!requireSignedProxy) {
      attachVerifiedClientIp(req, req.ip || null);
      return next();
    }

    const verification = verifySignedProxyHeaders(
      {
        rawMetaHeader: req.get('x-smarttask-proxy-meta'),
        rawClientIpHeader: req.get('x-smarttask-client-ip'),
        method,
        pathname,
        nowSec: Math.floor(nowFn() / 1000),
        maxClockSkewSeconds,
      },
      securityConfig,
    );

    if (!verification.ok) {
      logSecurityEvent(
        'warn',
        'proxy_trust_rejected',
        { reason: verification.reason },
        req,
      );
      return res.status(403).json({
        ok: false,
        code: 'PROXY_VERIFICATION_FAILED',
        message: 'Forbidden.',
      });
    }

    attachVerifiedClientIp(req, verification.clientIp);
    return next();
  };
}

module.exports = {
  MAX_CLOCK_SKEW_SECONDS,
  createProxyTrustMiddleware,
  verifySignedProxyHeaders,
  buildProxySignatureInput,
  normalizeProxyMethod,
  normalizeProxyPathname,
  isExactHealthEndpoint,
};
