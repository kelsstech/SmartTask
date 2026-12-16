const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { buildEnv } = require('../src/config/env');
const knexConfig = require('../knexfile');

const { buildConnectionConfig, buildKnexConfig } = knexConfig;

function makeEphemeralSecret() {
  return crypto.randomBytes(24).toString('hex');
}

function makeValidKeyringJson(version = '1') {
  return JSON.stringify({ [version]: makeEphemeralSecret() });
}

function makeSyntheticPem() {
  const body = Buffer.from('smarttask-synthetic-knex-ca-only').toString('base64');
  return [
    '-----BEGIN CERTIFICATE-----',
    body,
    '-----END CERTIFICATE-----',
  ].join('\n');
}

function createValidProductionEnv(overrides = {}) {
  return buildEnv({
    NODE_ENV: 'production',
    PORT: '5000',
    FRONTEND_URL: 'https://smarttask.vercel.app',
    DB_HOST: 'managed-mysql.example.internal',
    DB_PORT: '3307',
    DB_NAME: 'smarttask_managed_prod',
    DB_USER: 'smarttask_prod_app',
    DB_PASSWORD: makeEphemeralSecret(),
    DB_SSL: 'true',
    CSRF_HMAC_KEYS: makeValidKeyringJson('1'),
    CSRF_ACTIVE_KEY_VERSION: '1',
    OUTBOX_ENCRYPTION_KEYS: makeValidKeyringJson('1'),
    OUTBOX_ACTIVE_KEY_VERSION: '1',
    GMAIL_TOKEN_ENCRYPTION_KEYS: makeValidKeyringJson('1'),
    GMAIL_TOKEN_ACTIVE_KEY_VERSION: '1',
    PROXY_TRUST_HMAC_KEYS: makeValidKeyringJson('1'),
    PROXY_TRUST_ACTIVE_KEY_VERSION: '1',
    ...overrides,
  });
}

test('knexfile exposes only development, test, and production as enumerable keys', () => {
  assert.deepEqual(Object.keys(knexConfig).sort(), [
    'development',
    'production',
    'test',
  ]);
  assert.equal(typeof buildKnexConfig, 'function');
  assert.equal(typeof buildConnectionConfig, 'function');
});

test('buildConnectionConfig omits ssl when disabled and preserves Knex/MySQL defaults', () => {
  const withoutSsl = buildConnectionConfig('smarttask_dev', 'dev_user', 'dev_pass', {
    host: '127.0.0.1',
    port: 3306,
    ssl: null,
  });

  assert.equal(withoutSsl.client, 'mysql2');
  assert.equal('ssl' in withoutSsl.connection, false);
  assert.equal(withoutSsl.connection.charset, 'utf8mb4');
  assert.equal(withoutSsl.connection.timezone, 'Z');
  assert.equal(withoutSsl.connection.multipleStatements, false);
  assert.deepEqual(withoutSsl.pool, { min: 0, max: 10 });
  assert.deepEqual(withoutSsl.migrations, {
    directory: './src/database/migrations',
    tableName: 'knex_migrations',
  });

  const sslObj = { rejectUnauthorized: true, ca: makeSyntheticPem() };
  const withSsl = buildConnectionConfig('smarttask_prod', 'prod_user', 'prod_pass', {
    host: 'managed-mysql.example.internal',
    port: 3307,
    ssl: sslObj,
  });
  assert.deepEqual(withSsl.connection.ssl, sslObj);
});

test('development and test profiles disable TLS by default and stay compatible with local MySQL', () => {
  const devEnv = buildEnv({
    NODE_ENV: 'development',
    DB_USER: 'local_dev',
    DB_PASSWORD: 'local_dev_password',
  });
  const devKnex = buildKnexConfig(devEnv, {});

  assert.equal(devKnex.development.connection.database, 'smarttask_dev');
  assert.equal(devKnex.development.connection.host, '127.0.0.1');
  assert.equal(devKnex.development.connection.port, 3306);
  assert.equal('ssl' in devKnex.development.connection, false);

  assert.equal(devKnex.test.connection.database, 'smarttask_test');
  assert.equal('ssl' in devKnex.test.connection, false);

  // Non-production env must never populate production with smarttask_dev or smarttask_test
  assert.equal(devKnex.production.connection.database, 'smarttask_prod');
  assert.equal('ssl' in devKnex.production.connection, false);

  const testEnv = buildEnv({
    NODE_ENV: 'test',
    DB_TEST_USER: 'local_test_user',
    DB_TEST_PASSWORD: 'local_test_password',
  });
  const testKnex = buildKnexConfig(testEnv, { DB_SSL: 'false' });

  assert.equal(testKnex.test.connection.database, 'smarttask_test');
  assert.equal(testKnex.test.connection.user, 'local_test_user');
  assert.equal(testKnex.test.connection.password, 'local_test_password');
  assert.equal('ssl' in testKnex.test.connection, false);
  assert.equal(testKnex.production.connection.database, 'smarttask_prod');
  assert.equal('ssl' in testKnex.production.connection, false);
});

test('production Knex profile uses validated env.db.name and verified TLS without leaking into dev/test', () => {
  const syntheticPem = makeSyntheticPem();
  const prodEnv = createValidProductionEnv({
    DB_NAME: 'cloud_smarttask_prod',
    DB_SSL_CA: Buffer.from(syntheticPem, 'utf8').toString('base64'),
  });

  // Even if process env had DB_NAME=smarttask_dev, buildKnexConfig must use prodEnv.db.name.
  const prodKnex = buildKnexConfig(prodEnv, { DB_NAME: 'smarttask_dev' });

  assert.equal(prodKnex.production.connection.database, 'cloud_smarttask_prod');
  assert.equal(prodKnex.production.connection.host, 'managed-mysql.example.internal');
  assert.equal(prodKnex.production.connection.port, 3307);
  assert.equal(prodKnex.production.connection.user, 'smarttask_prod_app');
  assert.deepEqual(prodKnex.production.connection.ssl, {
    rejectUnauthorized: true,
    ca: syntheticPem,
  });

  // Development and test profiles must not inherit production DB name, host, or SSL settings.
  assert.equal(prodKnex.development.connection.database, 'smarttask_dev');
  assert.equal(prodKnex.development.connection.host, '127.0.0.1');
  assert.equal(prodKnex.development.connection.port, 3306);
  assert.equal('ssl' in prodKnex.development.connection, false);

  assert.equal(prodKnex.test.connection.database, 'smarttask_test');
  assert.equal(prodKnex.test.connection.host, '127.0.0.1');
  assert.equal(prodKnex.test.connection.port, 3306);
  assert.equal('ssl' in prodKnex.test.connection, false);
});

test('production Knex profile rejects unvalidated dev or test database names', () => {
  for (const invalidName of ['', 'smarttask_dev', 'smarttask_test']) {
    const forgedProdEnv = {
      nodeEnv: 'production',
      isProduction: true,
      isTest: false,
      db: {
        host: 'managed-mysql.example.internal',
        port: 3306,
        name: invalidName,
        user: 'prod_user',
        password: 'prod_password',
        ssl: { rejectUnauthorized: true },
      },
    };

    assert.throws(
      () => buildKnexConfig(forgedProdEnv, {}),
      /requires a validated non-dev\/non-test database name/i,
    );
  }
});
