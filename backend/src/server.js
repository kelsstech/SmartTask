const http = require('node:http');
const { env } = require('./config/env');
const { destroyDb, isDatabaseConfigured } = require('./database/knex');
const { closeRedisClient } = require('./config/redis');
const { getMailConfigurationStatus, runOutboxWorkerPass } = require('./services/outboxService');
const app = require('./app');

async function awaitWithBoundedTimeout(promise, timeoutMs) {
  if (!promise) {
    return { timedOut: false };
  }

  let timer = null;
  try {
    return await Promise.race([
      promise.then(() => ({ timedOut: false })),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
        if (typeof timer.unref === 'function') {
          timer.unref();
        }
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

function startServer({
  appInstance = app,
  port = env.port,
  host = undefined,
  isDatabaseConfiguredFn = isDatabaseConfigured,
  getMailConfigurationStatusFn = getMailConfigurationStatus,
  runOutboxWorkerPassFn = runOutboxWorkerPass,
  destroyDbFn = destroyDb,
  closeRedisClientFn = closeRedisClient,
  exitFn = (code) => process.exit(code),
  outboxIntervalMs = 15_000,
  outboxDrainTimeoutMs = 3_000,
  forceTimeoutMs = 5_000,
  registerSignalHandlers = true,
  signalTarget = process,
  logger = console,
} = {}) {
  const server = http.createServer(appInstance);
  let outboxTimer = null;
  let activeOutboxPromise = null;
  let shutdownPromise = null;
  let isShuttingDown = false;
  let sigintHandler = null;
  let sigtermHandler = null;

  function cleanupSignalListeners() {
    if (sigintHandler) {
      signalTarget?.removeListener?.('SIGINT', sigintHandler);
      sigintHandler = null;
    }
    if (sigtermHandler) {
      signalTarget?.removeListener?.('SIGTERM', sigtermHandler);
      sigtermHandler = null;
    }
  }

  function triggerOutboxPass() {
    if (isShuttingDown || activeOutboxPromise) {
      return activeOutboxPromise;
    }

    const passPromise = Promise.resolve()
      .then(() => runOutboxWorkerPassFn({ limit: 10 }))
      .catch((err) => {
        logger.warn(
          '[SmartTask Outbox Worker] Poll skipped/failed:',
          err?.code || err?.message,
        );
      })
      .finally(() => {
        if (activeOutboxPromise === passPromise) {
          activeOutboxPromise = null;
        }
      });

    activeOutboxPromise = passPromise;
    return passPromise;
  }

  function closeHttpServer() {
    return new Promise((resolve) => {
      if (!server.listening) {
        resolve({ closeErr: null });
        return;
      }

      server.close((closeErr) => {
        resolve({ closeErr: closeErr || null });
      });

      if (typeof server.closeIdleConnections === 'function') {
        server.closeIdleConnections();
      }
    });
  }

  const shutdown = (signal) => {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    isShuttingDown = true;
    appInstance.setShuttingDown?.(true);
    logger.log(`[SmartTask Backend] Received ${signal}. Closing HTTP server...`);

    if (outboxTimer) {
      clearInterval(outboxTimer);
      outboxTimer = null;
    }

    let forced = false;
    const forceTimer = setTimeout(() => {
      forced = true;
      logger.error('[SmartTask Backend] Forced shutdown after timeout.');
      cleanupSignalListeners();
      exitFn(1);
    }, forceTimeoutMs);
    if (typeof forceTimer.unref === 'function') {
      forceTimer.unref();
    }

    shutdownPromise = (async () => {
      let exitCode = 0;

      try {
        const [{ closeErr }, outboxDrain] = await Promise.all([
          closeHttpServer(),
          awaitWithBoundedTimeout(activeOutboxPromise, outboxDrainTimeoutMs),
        ]);

        if (closeErr) {
          logger.error('[SmartTask Backend] Error during server shutdown:', closeErr);
          exitCode = 1;
        }

        if (outboxDrain.timedOut) {
          logger.warn('[SmartTask Backend] Active outbox worker did not finish before drain timeout.');
        }

        const teardownResults = await Promise.allSettled([
          Promise.resolve().then(() => closeRedisClientFn()),
          Promise.resolve().then(() => destroyDbFn()),
        ]);

        for (const result of teardownResults) {
          if (result.status === 'rejected') {
            logger.error(
              '[SmartTask Backend] Resource cleanup error during shutdown:',
              result.reason?.code || result.reason?.message || result.reason,
            );
            exitCode = 1;
          }
        }
      } finally {
        clearTimeout(forceTimer);
        cleanupSignalListeners();
      }

      if (!forced) {
        exitFn(exitCode);
      }

      return { exitCode, forced };
    })();

    return shutdownPromise;
  };

  Object.defineProperty(server, 'shutdown', {
    value: shutdown,
    enumerable: false,
    writable: false,
    configurable: false,
  });

  Object.defineProperty(server, 'triggerOutboxPass', {
    value: triggerOutboxPass,
    enumerable: false,
    writable: false,
    configurable: false,
  });

  server.listen(port, host, () => {
    const address = server.address();
    const listeningPort = typeof address === 'object' && address ? address.port : port;
    logger.log(
      `[SmartTask Backend] Listening on port ${listeningPort} (${env.nodeEnv}) | Allowed CORS origin(s): ${env.frontendOrigins.join(', ')}`,
    );

    const mailStatus = getMailConfigurationStatusFn();
    if (mailStatus.configured && isDatabaseConfiguredFn()) {
      outboxTimer = setInterval(() => {
        triggerOutboxPass();
      }, outboxIntervalMs);
      outboxTimer.unref();
    }
  });

  server.on('error', (err) => {
    logger.error('[SmartTask Backend] Server startup error:', err.message);
    cleanupSignalListeners();
    exitFn(1);
  });

  if (registerSignalHandlers && signalTarget) {
    sigintHandler = () => {
      shutdown('SIGINT');
    };
    sigtermHandler = () => {
      shutdown('SIGTERM');
    };
    signalTarget.once('SIGINT', sigintHandler);
    signalTarget.once('SIGTERM', sigtermHandler);
  }

  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = { startServer };
