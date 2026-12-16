const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { env } = require('./config/env');
const { getDb, isDatabaseConfigured } = require('./database/knex');
const { correlationIdMiddleware } = require('./utils/securityLogger');
const { createProxyTrustMiddleware } = require('./middleware/proxyTrustMiddleware');
const { cookiePreParserMiddleware } = require('./middleware/cookiePreParserMiddleware');
const { createAuthRouter } = require('./routes/authRoutes');
const { createSoloTaskRouter } = require('./routes/soloTaskRoutes');
const { createTeamRouter } = require('./routes/teamRoutes');
const { createTeamInvitationRouter } = require('./routes/teamInvitationRoutes');
const { createProjectRouter } = require('./routes/projectRoutes');
const { createCollaborativeTaskRouter } = require('./routes/collaborativeTaskRoutes');
const { createNotificationRouter } = require('./routes/notificationRoutes');
const { createUserPreferencesRouter } = require('./routes/userPreferencesRoutes');
const { createTaskDependencyRouter } = require('./routes/taskDependencyRoutes');
const { createTaskRequestRouter } = require('./routes/taskRequestRoutes');

const DEFAULT_HEALTH_CACHE_TTL_MS = 2_500;
const DEFAULT_HEALTH_DB_TIMEOUT_MS = 2_000;

function createDefaultDbHealthChecker({
  isDatabaseConfiguredFn = isDatabaseConfigured,
  getDbFn = getDb,
  probeTimeoutMs = DEFAULT_HEALTH_DB_TIMEOUT_MS,
} = {}) {
  return async function checkDatabaseHealth() {
    if (!isDatabaseConfiguredFn()) {
      return { ok: false, reason: 'not_configured' };
    }

    let timer = null;
    try {
      const db = getDbFn();
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
          const timeoutErr = new Error('Database readiness probe timed out.');
          timeoutErr.code = 'HEALTH_DB_TIMEOUT';
          reject(timeoutErr);
        }, probeTimeoutMs);
        if (typeof timer.unref === 'function') {
          timer.unref();
        }
      });

      await Promise.race([db.raw('SELECT 1'), timeoutPromise]);
      return { ok: true, reason: 'ok' };
    } catch (err) {
      return {
        ok: false,
        reason: err?.code === 'HEALTH_DB_TIMEOUT' ? 'timeout' : 'unavailable',
      };
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  };
}

function createApp({
  checkDatabaseHealth = null,
  isDatabaseConfiguredFn = isDatabaseConfigured,
  getDbFn = getDb,
  isShuttingDownFn = null,
  healthCacheTtlMs = DEFAULT_HEALTH_CACHE_TTL_MS,
  healthDbTimeoutMs = DEFAULT_HEALTH_DB_TIMEOUT_MS,
  nowFn = () => Date.now(),
  isProduction = env.isProduction,
  securityConfig = env.security,
} = {}) {
  const app = express();
  app.set('trust proxy', false);

  const dbProbeFn =
    checkDatabaseHealth ||
    createDefaultDbHealthChecker({
      isDatabaseConfiguredFn,
      getDbFn,
      probeTimeoutMs: healthDbTimeoutMs,
    });

  let shuttingDown = false;
  let cachedDbHealth = null;
  let inFlightDbProbe = null;

  app.setShuttingDown = function setShuttingDown(nextValue = true) {
    shuttingDown = Boolean(nextValue);
    if (shuttingDown) {
      cachedDbHealth = null;
    }
  };

  function checkShuttingDown() {
    return Boolean(
      shuttingDown || (typeof isShuttingDownFn === 'function' && isShuttingDownFn()),
    );
  }

  async function getReadinessStatus() {
    const now = nowFn();
    if (cachedDbHealth && now < cachedDbHealth.expiresAtMs) {
      return cachedDbHealth.result;
    }

    if (!inFlightDbProbe) {
      inFlightDbProbe = Promise.resolve()
        .then(() => dbProbeFn())
        .then((res) => {
          const result = { ok: Boolean(res?.ok) };
          cachedDbHealth = {
            result,
            expiresAtMs: nowFn() + healthCacheTtlMs,
          };
          return result;
        })
        .catch(() => {
          const result = { ok: false };
          cachedDbHealth = {
            result,
            expiresAtMs: nowFn() + healthCacheTtlMs,
          };
          return result;
        })
        .finally(() => {
          inFlightDbProbe = null;
        });
    }

    return inFlightDbProbe;
  }

  app.use(helmet({
    referrerPolicy: { policy: 'no-referrer' },
  }));
  app.use(correlationIdMiddleware);
  app.use(createProxyTrustMiddleware({ isProduction, securityConfig }));
  app.use(cookiePreParserMiddleware());

  const corsOptions = {
    origin(origin, callback) {
      // Non-browser tools omit Origin; browser mutations still enforce Origin/Referer in CSRF middleware.
      if (!origin) {
        return callback(null, true);
      }

      const normalizedOrigin = origin.replace(/\/+$/, '');
      if (env.frontendOrigins.includes(normalizedOrigin)) {
        return callback(null, true);
      }

      const error = new Error('Origin is not allowed by CORS policy.');
      error.statusCode = 403;
      error.code = 'CORS_ORIGIN_DENIED';
      return callback(error);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Accept', 'X-CSRF-Token', 'X-Pending-Signup-Id'],
  };

  app.use(cors(corsOptions));
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  app.get('/api/health/live', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      ok: true,
      status: 'live',
      service: 'smarttask-backend',
      environment: env.nodeEnv,
      timestamp: new Date(nowFn()).toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  app.get('/api/health', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');

    if (checkShuttingDown()) {
      return res.status(503).json({
        ok: false,
        status: 'shutting_down',
        service: 'smarttask-backend',
        environment: env.nodeEnv,
        database: 'unavailable',
        timestamp: new Date(nowFn()).toISOString(),
      });
    }

    const readiness = await getReadinessStatus();
    if (!readiness.ok) {
      return res.status(503).json({
        ok: false,
        status: 'unavailable',
        service: 'smarttask-backend',
        environment: env.nodeEnv,
        database: 'unavailable',
        timestamp: new Date(nowFn()).toISOString(),
      });
    }

    return res.status(200).json({
      ok: true,
      status: 'ok',
      service: 'smarttask-backend',
      environment: env.nodeEnv,
      database: 'up',
      timestamp: new Date(nowFn()).toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  app.use('/api/auth', createAuthRouter());
  app.use('/api/solo-tasks', createSoloTaskRouter());
  app.use('/api/teams', createTeamRouter());
  app.use('/api/team-invitations', createTeamInvitationRouter());
  app.use('/api/projects', createProjectRouter());
  app.use('/api', createCollaborativeTaskRouter());
  app.use('/api/notifications', createNotificationRouter());
  app.use('/api/settings', createUserPreferencesRouter());
  app.use('/api', createTaskDependencyRouter());
  app.use('/api', createTaskRequestRouter());

  app.use((req, res) => {
    res.status(404).json({
      ok: false,
      code: 'NOT_FOUND',
      message: `Route ${req.method} ${req.originalUrl} was not found.`,
    });
  });

  app.use((err, req, res, next) => {
    if (res.headersSent) {
      return next(err);
    }

    const isInvalidJson =
      err instanceof SyntaxError && err.status === 400 && 'body' in err;

    let statusCode = 500;
    if (isInvalidJson) {
      statusCode = 400;
    } else if (Number.isInteger(err.statusCode) && err.statusCode >= 400 && err.statusCode < 600) {
      statusCode = err.statusCode;
    } else if (Number.isInteger(err.status) && err.status >= 400 && err.status < 600) {
      statusCode = err.status;
    }

    const code = isInvalidJson
      ? 'INVALID_JSON'
      : err.code || (statusCode >= 500 ? 'INTERNAL_SERVER_ERROR' : 'REQUEST_ERROR');

    if (statusCode >= 500) {
      console.error('[SmartTask Backend Error]', err);
    }

    const message =
      statusCode >= 500 && env.isProduction
        ? 'An unexpected internal server error occurred.'
        : err.message || 'Request could not be processed.';

    return res.status(statusCode).json({
      ok: false,
      code,
      message,
    });
  });

  return app;
}

const app = createApp();

Object.defineProperty(app, 'createApp', {
  value: createApp,
  enumerable: false,
  writable: false,
  configurable: false,
});

Object.defineProperty(app, 'createDefaultDbHealthChecker', {
  value: createDefaultDbHealthChecker,
  enumerable: false,
  writable: false,
  configurable: false,
});

module.exports = app;
