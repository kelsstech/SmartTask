const { env } = require('../config/env');
const { logSecurityEvent } = require('../utils/securityLogger');

const RFC6265_NAME_REGEX = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;

const SMARTTASK_PROD_COOKIE_REGEX =
  /^__Host-(?:st_(?:session|anon_csrf_id|oauth_tx_[a-f0-9]{32}|pending_signup_[a-f0-9]{32})|smarttask_bqid)$/;

const SMARTTASK_DEV_COOKIE_REGEX =
  /^(?:st_(?:session|anon_csrf_id|oauth_tx_[a-f0-9]{32}|pending_signup_[a-f0-9]{32})|smarttask_bqid)$/;

const TOKEN_43_64_REGEX = /^[A-Za-z0-9_-]{43,64}$/;
const BQID_43_REGEX = /^[A-Za-z0-9_-]{43}$/;
const BUCKET_TX_SECRET_REGEX = /^[a-f0-9]{64}\.[A-Za-z0-9_-]{43}$/;

function isAnySmartTaskCookieName(name) {
  return (
    name.startsWith('st_') ||
    name.startsWith('__Host-st_') ||
    name === 'smarttask_bqid' ||
    name === '__Host-smarttask_bqid'
  );
}

function validateSmartTaskCookieValue(name, value) {
  if (!value || value.length > 256) {
    return false;
  }
  if (value.includes('%') || value.includes('"') || /\s/.test(value)) {
    return false;
  }

  const stripped = name.startsWith('__Host-') ? name.slice('__Host-'.length) : name;

  if (stripped === 'smarttask_bqid') {
    return BQID_43_REGEX.test(value);
  }
  if (stripped === 'st_session' || stripped === 'st_anon_csrf_id') {
    return TOKEN_43_64_REGEX.test(value);
  }
  if (
    stripped.startsWith('st_oauth_tx_') ||
    stripped.startsWith('st_pending_signup_')
  ) {
    return BUCKET_TX_SECRET_REGEX.test(value);
  }
  return false;
}

function isValidGenericCookieValue(value) {
  if (value.length > 4096) {
    return false;
  }
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    const inner = value.slice(1, -1);
    return !CONTROL_CHAR_REGEX.test(inner) && !inner.includes('"') && !inner.includes(';');
  }
  return !CONTROL_CHAR_REGEX.test(value) && !value.includes(';');
}

function joinRawCookieHeaders(req) {
  if (Array.isArray(req.rawHeaders) && req.rawHeaders.length > 0) {
    const cookieLines = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (String(req.rawHeaders[i]).toLowerCase() === 'cookie') {
        cookieLines.push(String(req.rawHeaders[i + 1]));
      }
    }
    return cookieLines.join('; ');
  }
  return typeof req.headers?.cookie === 'string' ? req.headers.cookie : '';
}

function parseStrictCookieHeader(
  rawCookieHeader,
  {
    isProduction = env.isProduction,
    maxBytes = env.security.maxCookieHeaderBytes,
    maxCount = env.security.maxCookieCount,
  } = {},
) {
  if (!rawCookieHeader || rawCookieHeader === '') {
    return { ok: true, cookies: Object.create(null) };
  }

  if (CONTROL_CHAR_REGEX.test(rawCookieHeader)) {
    return {
      ok: false,
      status: 400,
      code: 'MALFORMED_COOKIE_HEADER',
      message: 'Malformed Cookie header control characters.',
    };
  }

  if (Buffer.byteLength(rawCookieHeader, 'utf8') > maxBytes) {
    return {
      ok: false,
      status: 400,
      code: 'COOKIE_HEADER_TOO_LARGE',
      message: 'Incoming Cookie header exceeds allowed byte limit.',
    };
  }

  const segments = rawCookieHeader.split(';');
  if (segments.length > maxCount) {
    return {
      ok: false,
      status: 400,
      code: 'COOKIE_HEADER_TOO_LARGE',
      message: 'Incoming Cookie header exceeds allowed cookie count.',
    };
  }

  const parsed = Object.create(null);
  const seenSmartTaskNames = new Set();
  let ignoredInvalidBqid = false;

  for (const rawSegment of segments) {
    const segment = rawSegment.trim();
    if (!segment) {
      return {
        ok: false,
        status: 400,
        code: 'MALFORMED_COOKIE_HEADER',
        message: 'Empty segment in Cookie header.',
      };
    }

    const eqIdx = segment.indexOf('=');
    if (eqIdx <= 0) {
      return {
        ok: false,
        status: 400,
        code: 'MALFORMED_COOKIE_HEADER',
        message: 'Invalid cookie pair missing name or "=".',
      };
    }

    const name = segment.slice(0, eqIdx).trim();
    const value = segment.slice(eqIdx + 1).trim();

    if (!RFC6265_NAME_REGEX.test(name)) {
      return {
        ok: false,
        status: 400,
        code: 'MALFORMED_COOKIE_HEADER',
        message: 'Invalid cookie name syntax.',
      };
    }

    if (isAnySmartTaskCookieName(name)) {
      if (isProduction) {
        if (!SMARTTASK_PROD_COOKIE_REGEX.test(name)) {
          const isUnprefixedLegacy = SMARTTASK_DEV_COOKIE_REGEX.test(name);
          return {
            ok: false,
            status: 400,
            code: isUnprefixedLegacy
              ? 'LEGACY_OR_SHADOW_AUTH_COOKIE'
              : 'MALFORMED_COOKIE_HEADER',
            message: 'Unrecognized or shadow authentication cookie in production.',
          };
        }
      } else if (!SMARTTASK_DEV_COOKIE_REGEX.test(name)) {
        return {
          ok: false,
          status: 400,
          code: 'MALFORMED_COOKIE_HEADER',
          message: 'Unrecognized authentication cookie name.',
        };
      }

      if (seenSmartTaskNames.has(name)) {
        return {
          ok: false,
          status: 400,
          code: 'DUPLICATE_AUTH_COOKIE',
          message: 'Duplicate SmartTask authentication cookie rejected.',
        };
      }
      seenSmartTaskNames.add(name);

      const isActiveEnvBqid = isProduction
        ? name === '__Host-smarttask_bqid'
        : name === 'smarttask_bqid';

      if (!validateSmartTaskCookieValue(name, value)) {
        if (isActiveEnvBqid && isValidGenericCookieValue(value) && !value.includes('"')) {
          // Corrupted non-shadow bqid is ignored cleanly so ensureBqidCookie issues a fresh 256-bit bqid.
          ignoredInvalidBqid = true;
          continue;
        }
        return {
          ok: false,
          status: 400,
          code: 'MALFORMED_COOKIE_HEADER',
          message: 'Invalid authentication cookie value format.',
        };
      }

      parsed[name] = value;
    } else {
      if (!isValidGenericCookieValue(value)) {
        return {
          ok: false,
          status: 400,
          code: 'MALFORMED_COOKIE_HEADER',
          message: 'Invalid non-application cookie value.',
        };
      }
      if (!Object.prototype.hasOwnProperty.call(parsed, name)) {
        parsed[name] = value;
      }
    }
  }

  return { ok: true, cookies: parsed, ignoredInvalidBqid };
}

function cookiePreParserMiddleware(options = {}) {
  return (req, res, next) => {
    const rawHeader = joinRawCookieHeaders(req);
    const result = parseStrictCookieHeader(rawHeader, options);

    if (!result.ok) {
      logSecurityEvent(
        'warn',
        'cookie_preparser_rejected',
        { code: result.code },
        req,
      );
      return res.status(result.status).json({
        ok: false,
        code: result.code,
        message: result.message,
      });
    }

    req.cookies = result.cookies;
    req.ignoredInvalidBqid = Boolean(result.ignoredInvalidBqid);
    return next();
  };
}

module.exports = {
  parseStrictCookieHeader,
  cookiePreParserMiddleware,
  validateSmartTaskCookieValue,
  joinRawCookieHeaders,
};
