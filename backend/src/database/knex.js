
const knex = require('knex');
const knexConfig = require('../../knexfile');
const { env } = require('../config/env');

let dbInstance = null;
let dbDestroyPromise = null;

function isDatabaseConfigured() {
  return Boolean(env.db.host && env.db.name && env.db.user);
}

function getDb({ profileOverride = null, knexFactory = knex } = {}) {
  if (!profileOverride && !isDatabaseConfigured()) {
    const error = new Error('MySQL database credentials are not configured.');
    error.statusCode = 503;
    error.code = 'DATABASE_UNAVAILABLE';
    throw error;
  }

  if (!dbInstance) {
    const profile = profileOverride || knexConfig[env.nodeEnv] || knexConfig.development;
    dbInstance = knexFactory(profile);
  }

  return dbInstance;
}

/**
 * Executes a callback inside an explicit MySQL REPEATABLE READ transaction,
 * capturing the MySQL thread ID prior to COMMIT for uncertain-commit reconciliation.
 */
async function withRepeatableReadTransaction(work, dbOverride = null) {
  const db = dbOverride || getDb();

  return db.transaction(
    async (trx) => {
      const [rows] = await trx.raw(
        'SELECT CONNECTION_ID() AS threadId',
      );

      const mysqlThreadId = rows?.[0]?.threadId || null;

      return work(trx, { mysqlThreadId });
    },
    {
      isolationLevel: 'repeatable read',
    },
  );
}

async function destroyDb() {
  if (dbDestroyPromise) {
    return dbDestroyPromise;
  }

  const instance = dbInstance;
  dbInstance = null;
  if (!instance) {
    return;
  }

  dbDestroyPromise = Promise.resolve()
    .then(() => instance.destroy())
    .finally(() => {
      dbDestroyPromise = null;
    });

  return dbDestroyPromise;
}

module.exports = {
  getDb,
  isDatabaseConfigured,
  withRepeatableReadTransaction,
  destroyDb,
};
