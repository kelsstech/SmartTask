const { env } = require('./src/config/env');

function buildConnectionConfig(
  databaseName,
  user,
  password,
  { host = env.db.host, port = env.db.port, ssl = null } = {},
) {
  const connection = {
    host,
    port,
    database: databaseName,
    user,
    password,
    charset: 'utf8mb4',
    timezone: 'Z',
    multipleStatements: false,
  };

  if (ssl && typeof ssl === 'object') {
    connection.ssl = ssl;
  }

  return {
    client: 'mysql2',
    connection,
    pool: {
      min: 0,
      max: 10,
    },
    migrations: {
      directory: './src/database/migrations',
      tableName: 'knex_migrations',
    },
  };
}

function resolveProductionDatabaseName(configEnv) {
  if (!configEnv?.isProduction) {
    return 'smarttask_prod';
  }

  const dbName = typeof configEnv.db?.name === 'string' ? configEnv.db.name.trim() : '';
  const lowered = dbName.toLowerCase();
  if (!dbName || lowered === 'smarttask_dev' || lowered === 'smarttask_test') {
    throw new Error(
      'Production Knex profile requires a validated non-dev/non-test database name.',
    );
  }

  return dbName;
}

function buildKnexConfig(configEnv = env, sourceEnv = process.env) {
  const localHost = configEnv.isProduction ? '127.0.0.1' : configEnv.db.host;
  const localPort = configEnv.isProduction ? 3306 : configEnv.db.port;

  // Never allow production config/SSL settings to leak into development/test profiles,
  // and never allow non-production DB names/settings to leak into production.
  const devUser = configEnv.isProduction ? '' : configEnv.db.user;
  const devPassword = configEnv.isProduction ? '' : configEnv.db.password;
  const devSsl = configEnv.nodeEnv === 'development' ? configEnv.db.ssl || null : null;

  const testUser = configEnv.isProduction
    ? ''
    : configEnv.isTest
      ? configEnv.db.user
      : sourceEnv.DB_TEST_USER || configEnv.db.user;
  const testPassword = configEnv.isProduction
    ? ''
    : configEnv.isTest
      ? configEnv.db.password
      : sourceEnv.DB_TEST_PASSWORD ?? configEnv.db.password;
  const testSsl = configEnv.nodeEnv === 'test' ? configEnv.db.ssl || null : null;

  const prodDbName = resolveProductionDatabaseName(configEnv);
  const prodUser = configEnv.isProduction ? configEnv.db.user : '';
  const prodPassword = configEnv.isProduction ? configEnv.db.password : '';
  const prodSsl = configEnv.isProduction ? configEnv.db.ssl || null : null;

  return {
    development: buildConnectionConfig('smarttask_dev', devUser, devPassword, {
      host: localHost,
      port: localPort,
      ssl: devSsl,
    }),
    test: buildConnectionConfig('smarttask_test', testUser, testPassword, {
      host: localHost,
      port: localPort,
      ssl: testSsl,
    }),
    production: buildConnectionConfig(prodDbName, prodUser, prodPassword, {
      host: configEnv.db.host,
      port: configEnv.db.port,
      ssl: prodSsl,
    }),
  };
}

const knexConfig = buildKnexConfig(env, process.env);

Object.defineProperty(knexConfig, 'buildKnexConfig', {
  value: buildKnexConfig,
  enumerable: false,
  writable: false,
  configurable: false,
});

Object.defineProperty(knexConfig, 'buildConnectionConfig', {
  value: buildConnectionConfig,
  enumerable: false,
  writable: false,
  configurable: false,
});

module.exports = knexConfig;
