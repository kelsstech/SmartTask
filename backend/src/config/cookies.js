const { env } = require('../config/env');

function hostName(baseName, isProduction = env.isProduction) {
  return isProduction ? `__Host-${baseName}` : baseName;
}

function getCookieNames(isProduction = env.isProduction) {
  return Object.freeze({
    session: hostName('st_session', isProduction),
    anonCsrfId: hostName('st_anon_csrf_id', isProduction),
    bqid: hostName('smarttask_bqid', isProduction),
    oauthTxPrefix: hostName('st_oauth_tx_', isProduction),
    pendingSignupPrefix: hostName('st_pending_signup_', isProduction),
  });
}

function buildCookieAttributes({ maxAgeSeconds, isProduction = env.isProduction }) {
  const attrs = {
    httpOnly: true,
    secure: Boolean(isProduction),
    sameSite: 'Lax',
    path: '/',
  };
  if (Number.isInteger(maxAgeSeconds) && maxAgeSeconds >= 0) {
    attrs.maxAgeSeconds = maxAgeSeconds;
  }
  return attrs;
}

function serializeSetCookie(name, value, attrs) {
  const parts = [`${name}=${value}`];
  parts.push(`Path=${attrs.path || '/'}`);
  if (typeof attrs.maxAgeSeconds === 'number') {
    parts.push(`Max-Age=${attrs.maxAgeSeconds}`);
  }
  if (attrs.httpOnly) {
    parts.push('HttpOnly');
  }
  if (attrs.secure) {
    parts.push('Secure');
  }
  if (attrs.sameSite) {
    parts.push(`SameSite=${attrs.sameSite}`);
  }
  return parts.join('; ');
}

function appendSetCookieHeader(res, headerValue) {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', headerValue);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, headerValue]);
  } else {
    res.setHeader('Set-Cookie', [existing, headerValue]);
  }
}

function setSmartTaskCookie(res, name, value, maxAgeSeconds, isProduction = env.isProduction) {
  const attrs = buildCookieAttributes({ maxAgeSeconds, isProduction });
  appendSetCookieHeader(res, serializeSetCookie(name, value, attrs));
}

function clearSmartTaskCookie(res, name, isProduction = env.isProduction) {
  const attrs = buildCookieAttributes({ maxAgeSeconds: 0, isProduction });
  appendSetCookieHeader(res, serializeSetCookie(name, '', attrs));
}

module.exports = {
  getCookieNames,
  buildCookieAttributes,
  serializeSetCookie,
  setSmartTaskCookie,
  clearSmartTaskCookie,
};
