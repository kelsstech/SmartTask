const { env } = require('../config/env');

function createRedisUnavailableError(message = 'Redis service is unavailable.') {
  const error = new Error(message);
  error.statusCode = 503;
  error.code = 'REDIS_UNAVAILABLE';
  return error;
}

let redisClientInstance = null;
let redisConnectPromise = null;
let redisClosePromise = null;

function isRedisConfigured() {
  return Boolean(env.redis.url);
}

async function getRedisClient({
  redisUrlOverride = null,
  tlsEnabledOverride = null,
  createClientFn = null,
} = {}) {
  const effectiveUrl = redisUrlOverride ?? env.redis.url;
  const effectiveTls =
    typeof tlsEnabledOverride === 'boolean' ? tlsEnabledOverride : env.redis.tlsEnabled;

  if (!effectiveUrl) {
    throw createRedisUnavailableError('REDIS_URL is not configured.');
  }

  if (redisClientInstance && redisClientInstance.isReady) {
    return redisClientInstance;
  }

  let createClient = createClientFn;
  if (!createClient) {
    let redisPkg;
    try {
      redisPkg = require('redis');
    } catch {
      const depErr = new Error('Redis package ("redis") is not installed.');
      depErr.statusCode = 503;
      depErr.code = 'AUTH_DEPENDENCY_MISSING';
      throw depErr;
    }
    createClient = redisPkg.createClient;
  }

  if (!redisClientInstance) {
    redisClientInstance = createClient({
      url: effectiveUrl,
      socket: {
        tls: effectiveTls,
        connectTimeout: 3000,
        reconnectStrategy: (retries) => {
          if (retries > 3) {
            return new Error('Redis connection retries exhausted.');
          }
          return Math.min(retries * 150, 500);
        },
      },
    });
  }

  const client = redisClientInstance;

  if (!client.isOpen) {
    if (!redisConnectPromise) {
      redisConnectPromise = client.connect().finally(() => {
        redisConnectPromise = null;
      });
    }
    try {
      await redisConnectPromise;
    } catch {
      throw createRedisUnavailableError();
    }
  }

  // If shutdown tore down the client while connect() was in flight, fail safely.
  if (redisClientInstance !== client) {
    try {
      if (typeof client.destroy === 'function') {
        client.destroy();
      } else if (typeof client.disconnect === 'function') {
        await client.disconnect();
      }
    } catch {
      // Ignore secondary cleanup error for orphaned client.
    }
    throw createRedisUnavailableError();
  }

  return client;
}

async function closeRedisClient() {
  if (redisClosePromise) {
    return redisClosePromise;
  }

  const client = redisClientInstance;
  const pendingConnect = redisConnectPromise;
  redisClientInstance = null;
  redisConnectPromise = null;

  if (!client) {
    return;
  }

  redisClosePromise = (async () => {
    try {
      if (client.isOpen) {
        if (typeof client.close === 'function') {
          await client.close();
        } else if (typeof client.quit === 'function') {
          await client.quit();
        }
      } else {
        if (typeof client.destroy === 'function') {
          client.destroy();
        } else if (typeof client.disconnect === 'function') {
          await client.disconnect();
        }
        if (pendingConnect) {
          await pendingConnect.catch(() => {});
        }
      }
    } catch (err) {
      try {
        if (typeof client.destroy === 'function') {
          client.destroy();
        } else if (typeof client.disconnect === 'function') {
          await client.disconnect();
        }
      } catch {
        // Best-effort secondary socket teardown.
      }
      throw err;
    } finally {
      redisClientInstance = null;
      redisConnectPromise = null;
      redisClosePromise = null;
    }
  })();

  return redisClosePromise;
}

module.exports = {
  isRedisConfigured,
  getRedisClient,
  closeRedisClient,
  createRedisUnavailableError,
};
