'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const http = require('node:http');

const appDefault = require('../src/app');
const { createApp, createDefaultDbHealthChecker } = appDefault;
const { startServer } = require('../src/server');
const { destroyDb, getDb } = require('../src/database/knex');
const { closeRedisClient, getRedisClient } = require('../src/config/redis');

function makeEphemeralSecret() {
  return crypto.randomBytes(24).toString('hex');
}

function createSilentLogger() {
  return {
    log() {},
    warn() {},
    error() {},
  };
}

async function listenApp(app, t) {
  const server = await new Promise((resolve) => {
    const s = http.createServer(app).listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(
    () =>
      new Promise((resolve) => {
        if (!server.listening) return resolve();
        server.close(() => resolve());
        server.closeIdleConnections?.();
      }),
  );
  return server;
}

async function fetchJson(port, path, method = 'GET') {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { method });
  const data = await res.json();
  return { status: res.status, headers: res.headers, data };
}

test('GET /api/health/live returns 200 without querying MySQL and respects exact health exemption', async (t) => {
  let dbCalls = 0;
  const app = createApp({
    isProduction: true,
    securityConfig: {
      proxyTrustHmacKeys: { 1: makeEphemeralSecret() },
      proxyTrustActiveKeyVersion: '1',
    },
    checkDatabaseHealth: async () => {
      dbCalls += 1;
      throw new Error('DB must not be queried for liveness');
    },
  });

  const server = await listenApp(app, t);
  const { port } = server.address();

  const liveRes = await fetchJson(port, '/api/health/live');
  assert.equal(liveRes.status, 200);
  assert.equal(liveRes.data.ok, true);
  assert.equal(liveRes.data.status, 'live');
  assert.equal(dbCalls, 0);

  // Even during shutdown, liveness does not query DB
  app.setShuttingDown(true);
  const liveDuringShutdown = await fetchJson(port, '/api/health/live');
  assert.equal(liveDuringShutdown.status, 200);
  assert.equal(dbCalls, 0);

  // Exact exemption only: POST or extra suffix still rejected in production
  const postHealth = await fetchJson(port, '/api/health', 'POST');
  assert.equal(postHealth.status, 403);
  assert.equal(postHealth.data.code, 'PROXY_VERIFICATION_FAILED');

  const extraHealth = await fetchJson(port, '/api/health/extra', 'GET');
  assert.equal(extraHealth.status, 403);
  assert.equal(extraHealth.data.code, 'PROXY_VERIFICATION_FAILED');
});

test('GET /api/health returns 200 when SELECT 1 succeeds and 503 when unconfigured, failing, or shutting down without leaking internals', async (t) => {
  const secretHost = 'secret-mysql-host.internal:3306';
  const sqlLeak = `Access denied for user 'secret_db_user'@'${secretHost}'`;
  let selectOneCalls = 0;

  // 1. Healthy DB probe
  const healthyChecker = createDefaultDbHealthChecker({
    isDatabaseConfiguredFn: () => true,
    getDbFn: () => ({
      async raw(sql) {
        assert.equal(sql, 'SELECT 1');
        selectOneCalls += 1;
        return [[{ 1: 1 }]];
      },
    }),
  });
  const healthyApp = createApp({
    isProduction: true,
    securityConfig: {
      proxyTrustHmacKeys: { 1: makeEphemeralSecret() },
      proxyTrustActiveKeyVersion: '1',
    },
    checkDatabaseHealth: healthyChecker,
  });
  const healthyServer = await listenApp(healthyApp, t);

  const okRes = await fetchJson(healthyServer.address().port, '/api/health');
  assert.equal(okRes.status, 200);
  assert.equal(okRes.data.ok, true);
  assert.equal(okRes.data.status, 'ok');
  assert.equal(okRes.data.database, 'up');
  assert.equal(selectOneCalls, 1);

  // 2. Shutting down returns 503 immediately without further probing
  healthyApp.setShuttingDown(true);
  const shutdownRes = await fetchJson(healthyServer.address().port, '/api/health');
  assert.equal(shutdownRes.status, 503);
  assert.equal(shutdownRes.data.ok, false);
  assert.equal(shutdownRes.data.status, 'shutting_down');
  assert.equal(shutdownRes.data.database, 'unavailable');
  assert.equal(selectOneCalls, 1);

  // 3. Unconfigured DB returns 503
  const unconfiguredApp = createApp({
    checkDatabaseHealth: createDefaultDbHealthChecker({
      isDatabaseConfiguredFn: () => false,
      getDbFn: () => {
        throw new Error('Should not resolve DB when unconfigured');
      },
    }),
  });
  const unconfiguredServer = await listenApp(unconfiguredApp, t);
  const unconfiguredRes = await fetchJson(unconfiguredServer.address().port, '/api/health');
  assert.equal(unconfiguredRes.status, 503);
  assert.equal(unconfiguredRes.data.ok, false);
  assert.equal(unconfiguredRes.data.database, 'unavailable');

  // 4. Failing DB never leaks SQL errors, hosts, or credentials
  const failingApp = createApp({
    checkDatabaseHealth: createDefaultDbHealthChecker({
      isDatabaseConfiguredFn: () => true,
      getDbFn: () => ({
        async raw() {
          throw new Error(sqlLeak);
        },
      }),
    }),
  });
  const failingServer = await listenApp(failingApp, t);
  const failRes = await fetchJson(failingServer.address().port, '/api/health');
  assert.equal(failRes.status, 503);
  assert.equal(failRes.data.ok, false);
  assert.equal(failRes.data.status, 'unavailable');
  assert.equal(failRes.data.database, 'unavailable');
  const serialized = JSON.stringify(failRes.data);
  assert.equal(serialized.includes('secret-mysql-host'), false);
  assert.equal(serialized.includes('secret_db_user'), false);
  assert.equal(serialized.includes('Access denied'), false);
});

test('GET /api/health coalesces concurrent probes, caches within TTL, and bounds slow probe timeouts', async (t) => {
  let probeCalls = 0;
  let nowMs = 1_000_000;
  let releaseProbe = null;

  async function waitForProbeStart(label, timeoutMs = 2_000) {
    const deadline = Date.now() + timeoutMs;
    while (!releaseProbe) {
      if (Date.now() >= deadline) {
        assert.fail(`Timed out waiting for deferred DB probe (${label}) to start.`);
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  const coalescedApp = createApp({
    healthCacheTtlMs: 2_500,
    nowFn: () => nowMs,
    checkDatabaseHealth: () => {
      probeCalls += 1;
      return new Promise((resolve) => {
        releaseProbe = () => resolve({ ok: true });
      });
    },
  });
  const coalescedServer = await listenApp(coalescedApp, t);
  const port = coalescedServer.address().port;

  // Fire 5 concurrent requests while the first probe is in flight
  const pending = Promise.all(
    Array.from({ length: 5 }, () => fetchJson(port, '/api/health')),
  );
  await waitForProbeStart('initial concurrent burst');
  assert.equal(probeCalls, 1);
  releaseProbe();
  releaseProbe = null;

  const concurrentResults = await pending;
  for (const r of concurrentResults) {
    assert.equal(r.status, 200);
    assert.equal(r.data.database, 'up');
  }
  assert.equal(probeCalls, 1);

  // Within TTL (2.5s): cached response reuses single probe
  nowMs += 2_000;
  const cachedRes = await fetchJson(port, '/api/health');
  assert.equal(cachedRes.status, 200);
  assert.equal(probeCalls, 1);

  // Past TTL: triggers a fresh probe
  nowMs += 1_000;
  const nextReq = fetchJson(port, '/api/health');
  await waitForProbeStart('cache-expiration refresh');
  releaseProbe();
  releaseProbe = null;
  const refreshedRes = await nextReq;
  assert.equal(refreshedRes.status, 200);
  assert.equal(probeCalls, 2);

  // Bounded DB probe timeout returns 503 quickly without hanging
  const timeoutApp = createApp({
    healthDbTimeoutMs: 30,
    checkDatabaseHealth: createDefaultDbHealthChecker({
      isDatabaseConfiguredFn: () => true,
      probeTimeoutMs: 30,
      getDbFn: () => ({
        raw: () => new Promise(() => {}),
      }),
    }),
  });
  const timeoutServer = await listenApp(timeoutApp, t);
  const timeoutRes = await fetchJson(timeoutServer.address().port, '/api/health');
  assert.equal(timeoutRes.status, 503);
  assert.equal(timeoutRes.data.database, 'unavailable');
});

test('shutdown waits for active HTTP request and active outbox pass, closes DB and Redis once, and deduplicates SIGTERM/SIGINT', async () => {
  let resolveHttpHandler;
  let httpHandlerDone = false;
  let resolveOutboxPass;
  let outboxDone = false;
  let dbDestroyCalls = 0;
  let redisCloseCalls = 0;
  const events = [];
  const exitCodes = [];

  const signalTarget = new EventEmitter();
  const testApp = createApp({
    checkDatabaseHealth: async () => ({ ok: true }),
  });
  const appHandler = (req, res) => {
    const requestPath = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (req.method === 'GET' && requestPath === '/api/slow-test') {
      events.push('http_started');
      new Promise((resolve) => {
        resolveHttpHandler = resolve;
      }).then(() => {
        httpHandlerDone = true;
        events.push('http_finished');
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }

    return testApp(req, res);
  };
  appHandler.setShuttingDown = (...args) => testApp.setShuttingDown(...args);

  const server = startServer({
    appInstance: appHandler,
    port: 0,
    host: '127.0.0.1',
    isDatabaseConfiguredFn: () => true,
    getMailConfigurationStatusFn: () => ({ configured: true }),
    runOutboxWorkerPassFn: async () => {
      events.push('outbox_started');
      await new Promise((resolve) => {
        resolveOutboxPass = resolve;
      });
      outboxDone = true;
      events.push('outbox_finished');
      return { claimed: 0, sent: 0 };
    },
    destroyDbFn: async () => {
      dbDestroyCalls += 1;
      events.push(`db_destroyed:${httpHandlerDone}:${outboxDone}`);
    },
    closeRedisClientFn: async () => {
      redisCloseCalls += 1;
      events.push(`redis_closed:${httpHandlerDone}:${outboxDone}`);
    },
    exitFn: (code) => {
      exitCodes.push(code);
    },
    outboxIntervalMs: 60_000,
    outboxDrainTimeoutMs: 2_000,
    forceTimeoutMs: 5_000,
    registerSignalHandlers: true,
    signalTarget,
    logger: createSilentLogger(),
  });

  await new Promise((resolve) => {
    if (server.listening) return resolve();
    server.once('listening', resolve);
  });

  const { port } = server.address();

  // Start an active HTTP request and an active outbox pass
  const inFlightHttp = fetchJson(port, '/api/slow-test');
  const inFlightOutbox = server.triggerOutboxPass();
  while (!resolveHttpHandler || !resolveOutboxPass) {
    await new Promise((r) => setTimeout(r, 5));
  }

  // Trigger duplicate signals (SIGTERM followed by SIGINT) on the injected emitter
  signalTarget.emit('SIGTERM');
  signalTarget.emit('SIGINT');

  // Readiness immediately returns 503 while shutting down (via non-keepalive check or app state)
  assert.equal(dbDestroyCalls, 0);
  assert.equal(redisCloseCalls, 0);

  // Release both in-flight operations
  resolveHttpHandler();
  resolveOutboxPass();
  await inFlightOutbox;
  const httpRes = await inFlightHttp;
  assert.equal(httpRes.status, 200);

  const outcome = await server.shutdown('SIGTERM');
  assert.equal(outcome.exitCode, 0);
  assert.equal(outcome.forced, false);
  assert.equal(dbDestroyCalls, 1);
  assert.equal(redisCloseCalls, 1);
  assert.equal(signalTarget.listenerCount('SIGTERM'), 0);
  assert.equal(signalTarget.listenerCount('SIGINT'), 0);
  assert.deepEqual(exitCodes, [0]);
  assert.ok(events.includes('db_destroyed:true:true'));
  assert.ok(events.includes('redis_closed:true:true'));
});

test('shutdown continues cleanup when one teardown fails and succeeds when DB/Redis were never initialized', async () => {
  // 1. Redis close fails -> DB destroy still runs and exit code is 1
  let dbDestroyCount = 0;
  const exitCodes1 = [];
  const app1 = createApp({ checkDatabaseHealth: async () => ({ ok: true }) });
  const s1 = startServer({
    appInstance: app1,
    port: 0,
    host: '127.0.0.1',
    isDatabaseConfiguredFn: () => false,
    getMailConfigurationStatusFn: () => ({ configured: false }),
    closeRedisClientFn: async () => {
      throw new Error('Redis socket broken');
    },
    destroyDbFn: async () => {
      dbDestroyCount += 1;
    },
    exitFn: (code) => exitCodes1.push(code),
    registerSignalHandlers: false,
    logger: createSilentLogger(),
  });
  await new Promise((resolve) => (s1.listening ? resolve() : s1.once('listening', resolve)));
  const r1 = await s1.shutdown('SIGTERM');
  assert.equal(dbDestroyCount, 1);
  assert.equal(r1.exitCode, 1);
  assert.deepEqual(exitCodes1, [1]);

  // 2. DB destroy fails -> Redis close still runs and exit code is 1
  let redisCloseCount = 0;
  const exitCodes2 = [];
  const app2 = createApp({ checkDatabaseHealth: async () => ({ ok: true }) });
  const s2 = startServer({
    appInstance: app2,
    port: 0,
    host: '127.0.0.1',
    isDatabaseConfiguredFn: () => false,
    getMailConfigurationStatusFn: () => ({ configured: false }),
    closeRedisClientFn: async () => {
      redisCloseCount += 1;
    },
    destroyDbFn: async () => {
      throw new Error('Pool destroy error');
    },
    exitFn: (code) => exitCodes2.push(code),
    registerSignalHandlers: false,
    logger: createSilentLogger(),
  });
  await new Promise((resolve) => (s2.listening ? resolve() : s2.once('listening', resolve)));
  const r2 = await s2.shutdown('SIGINT');
  assert.equal(redisCloseCount, 1);
  assert.equal(r2.exitCode, 1);
  assert.deepEqual(exitCodes2, [1]);

  // 3. Real uninitialized destroyDb() and closeRedisClient() succeed cleanly with exit code 0
  const exitCodes3 = [];
  const app3 = createApp({ checkDatabaseHealth: async () => ({ ok: true }) });
  const s3 = startServer({
    appInstance: app3,
    port: 0,
    host: '127.0.0.1',
    isDatabaseConfiguredFn: () => false,
    getMailConfigurationStatusFn: () => ({ configured: false }),
    destroyDbFn: destroyDb,
    closeRedisClientFn: closeRedisClient,
    exitFn: (code) => exitCodes3.push(code),
    registerSignalHandlers: false,
    logger: createSilentLogger(),
  });
  await new Promise((resolve) => (s3.listening ? resolve() : s3.once('listening', resolve)));
  const r3 = await s3.shutdown('SIGTERM');
  assert.equal(r3.exitCode, 0);
  assert.deepEqual(exitCodes3, [0]);
});

test('knex destroyDb and redis closeRedisClient handle concurrent calls, broken sockets, and in-progress connects safely', async () => {
  // 1. Concurrent destroyDb() calls only destroy pool once and clear stale state even on failure
  let knexDestroyCalls = 0;
  let releaseDestroy;
  getDb({
    profileOverride: { client: 'mysql2' },
    knexFactory: () => ({
      destroy: () => {
        knexDestroyCalls += 1;
        return new Promise((resolve) => {
          releaseDestroy = resolve;
        });
      },
    }),
  });

  const d1 = destroyDb();
  const d2 = destroyDb();
  while (!releaseDestroy) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(knexDestroyCalls, 1);
  releaseDestroy();
  await Promise.all([d1, d2]);
  await destroyDb(); // Already null -> no-op
  assert.equal(knexDestroyCalls, 1);

  // 2. Redis broken close() clears client reference and invokes destroy() fallback
  let mockDestroyCalls = 0;
  await getRedisClient({
    redisUrlOverride: 'redis://mock.invalid:6379',
    tlsEnabledOverride: false,
    createClientFn: () => ({
      isOpen: true,
      isReady: true,
      async connect() {},
      async close() {
        throw new Error('broken socket');
      },
      destroy() {
        mockDestroyCalls += 1;
      },
    }),
  });

  await assert.rejects(() => closeRedisClient(), /broken socket/);
  assert.equal(mockDestroyCalls, 1);
  // Stale client reference cleared -> subsequent closeRedisClient() is a safe no-op
  await closeRedisClient();

  // 3. Redis connect in progress torn down cleanly on closeRedisClient()
  let inFlightDestroyed = 0;
  let rejectPendingConnect;
  const pendingClientPromise = getRedisClient({
    redisUrlOverride: 'redis://mock.invalid:6379',
    tlsEnabledOverride: false,
    createClientFn: () => ({
      isOpen: false,
      isReady: false,
      connect() {
        return new Promise((_, reject) => {
          rejectPendingConnect = reject;
        });
      },
      destroy() {
        inFlightDestroyed += 1;
        rejectPendingConnect?.(new Error('Client destroyed during connect'));
      },
    }),
  });

  while (!rejectPendingConnect) {
    await new Promise((r) => setTimeout(r, 5));
  }
  await closeRedisClient();
  assert.equal(inFlightDestroyed, 1);
  await assert.rejects(() => pendingClientPromise, (err) => err.code === 'REDIS_UNAVAILABLE');
});
