const { env } = require('../config/env');

let expressRateLimit = null;

function loadExpressRateLimit() {
  if (expressRateLimit !== null) {
    return expressRateLimit;
  }
  try {
    expressRateLimit = require('express-rate-limit');
  } catch {
    expressRateLimit = false;
  }
  return expressRateLimit;
}

function resolveRateLimitClientIp(req, isProduction) {
  if (isProduction) {
    if (typeof req.clientIp !== 'string' || !req.clientIp) {
      const err = new Error('Verified client IP context is unavailable.');
      err.statusCode = 403;
      err.code = 'PROXY_VERIFICATION_FAILED';
      throw err;
    }
    return req.clientIp;
  }

  return req.clientIp || req.ip || 'unknown';
}

function createAuthRateLimiter({
  windowMs,
  max,
  code = 'RATE_LIMIT_EXCEEDED',
  message,
  isProduction = env.isProduction,
}) {
  const pkg = loadExpressRateLimit();
  if (pkg) {
    const rateLimit = pkg.rateLimit || pkg;
    const ipKeyGenerator = pkg.ipKeyGenerator;
    return rateLimit({
      windowMs,
      max,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => {
        const clientIp = isProduction ? req.clientIp : req.clientIp || req.ip;
        if (typeof clientIp !== 'string' || !clientIp) {
          const err = new Error('Verified client IP context is unavailable.');
          err.statusCode = 403;
          err.code = 'PROXY_VERIFICATION_FAILED';
          throw err;
        }
        return typeof ipKeyGenerator === 'function'
          ? ipKeyGenerator(clientIp, 56)
          : clientIp;
      },
      handler: (req, res) => {
        const retryAfterSeconds = Math.max(1, Math.ceil(windowMs / 1000));
        res.setHeader('Retry-After', String(retryAfterSeconds));
        return res.status(429).json({
          ok: false,
          code,
          retryAfterSeconds,
          message: message || 'Too many authentication attempts. Please try again later.',
        });
      },
    });
  }

  if (isProduction) {
    return (req, res) =>
      res.status(503).json({
        ok: false,
        code: 'AUTH_DEPENDENCY_MISSING',
        message: 'Authentication protection service is unavailable.',
      });
  }

  // Bounded non-production fallback only when express-rate-limit is unavailable locally/in tests.
  const hits = new Map();
  const maxEntries = 10_000;
  return (req, res, next) => {
    const key = resolveRateLimitClientIp(req, isProduction);
    const now = Date.now();
    if (hits.size >= maxEntries) {
      for (const [entryKey, entryVal] of hits.entries()) {
        if (now >= entryVal.resetAt) {
          hits.delete(entryKey);
        }
      }
      while (hits.size >= maxEntries) {
        const oldestKey = hits.keys().next().value;
        if (oldestKey === undefined) break;
        hits.delete(oldestKey);
      }
    }
    const record = hits.get(key);
    if (!record || now >= record.resetAt) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    record.count += 1;
    if (record.count > max) {
      const retryAfterSeconds = Math.max(1, Math.ceil((record.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        ok: false,
        code,
        retryAfterSeconds,
        message: message || 'Too many authentication attempts. Please try again later.',
      });
    }
    return next();
  };
}

module.exports = {
  createAuthRateLimiter,
};
