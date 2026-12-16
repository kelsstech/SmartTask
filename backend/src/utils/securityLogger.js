const crypto = require('node:crypto');

const SENSITIVE_KEY_PATTERN =
  /password|secret|token|csrf|bqid|oauth_?code|auth_?code|authorization_?code|raw_?code|code_?verifier|authorization|cookie|key|mac|verifier|nonce/i;

function correlationIdMiddleware(req, res, next) {
  const incoming = req.get('x-correlation-id');
  const correlationId =
    incoming && /^[A-Za-z0-9_-]{8,64}$/.test(incoming)
      ? incoming
      : crypto.randomUUID();
  req.correlationId = correlationId;
  res.setHeader('X-Correlation-Id', correlationId);
  next();
}

function redactMeta(meta) {
  if (!meta || typeof meta !== 'object') {
    return {};
  }

  const clean = {};
  for (const [key, value] of Object.entries(meta)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      clean[key] = '[REDACTED]';
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      clean[key] = redactMeta(value);
    } else {
      clean[key] = value;
    }
  }
  return clean;
}

function logSecurityEvent(level, event, meta = {}, req = null) {
  const entry = {
    timestamp: new Date().toISOString(),
    channel: 'security_audit',
    level,
    event,
    correlationId: req?.correlationId || null,
    method: req?.method || null,
    path: req?.path || null,
    ...redactMeta(meta),
  };

  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.info(line);
  }
}

module.exports = {
  correlationIdMiddleware,
  logSecurityEvent,
  redactMeta,
};
