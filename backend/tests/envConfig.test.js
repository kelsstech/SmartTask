const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const {
  buildDbSslConfig,
  buildEnv,
  env,
  parseDbSslCa,
  parseFrontendOrigins,
  parseNodeEnv,
  parseStrictBoolean,
  parseVersionedKeyring,
  resolveDatabaseName,
  resolveEffectiveMailTransport,
} = require('../src/config/env');

function makeEphemeralSecret() {
  return crypto.randomBytes(24).toString('hex');
}

function makeValidKeyringJson(version = '1') {
  return JSON.stringify({ [version]: makeEphemeralSecret() });
}

function makeSyntheticPem() {
  const body = Buffer.from('smarttask-synthetic-test-ca-only').toString('base64');
  return [
    '-----BEGIN CERTIFICATE-----',
    body,
    '-----END CERTIFICATE-----',
  ].join('\n');
}

function createValidProductionEnv(overrides = {}) {
  return {
    NODE_ENV: 'production',
    PORT: '5000',
    FRONTEND_URL: 'https://smarttask.vercel.app',
    DB_HOST: 'managed-mysql.example.internal',
    DB_PORT: '3306',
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
  };
}

function setupIsolatedProcessEnv(t) {
  const snapshot = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env)) {
      if (!Object.prototype.hasOwnProperty.call(snapshot, key)) {
        delete process.env[key];
      }
    }
    for (const [key, value] of Object.entries(snapshot)) {
      process.env[key] = value;
    }
  });
}

test('parseNodeEnv accepts development, test, production, and unset default', (t) => {
  setupIsolatedProcessEnv(t);

  assert.equal(parseNodeEnv(undefined), 'development');
  assert.equal(parseNodeEnv('development'), 'development');
  assert.equal(parseNodeEnv('test'), 'test');
  assert.equal(parseNodeEnv('production'), 'production');
  assert.equal(parseNodeEnv('  Production  '), 'production');
});

test('parseNodeEnv and buildEnv reject invalid or misspelled NODE_ENV values', (t) => {
  setupIsolatedProcessEnv(t);

  for (const invalid of ['', '   ', 'dev', 'prod', 'staging', 'qa', 'local', 123]) {
    assert.throws(
      () => parseNodeEnv(invalid),
      /Invalid NODE_ENV environment variable/i,
    );
    assert.throws(
      () => buildEnv({ NODE_ENV: invalid }),
      /Invalid NODE_ENV environment variable/i,
    );
  }
});

test('production requires non-empty DB_NAME and rejects smarttask_dev or smarttask_test', (t) => {
  setupIsolatedProcessEnv(t);

  for (const missingName of [undefined, '', '   ']) {
    const source = createValidProductionEnv();
    if (missingName === undefined) {
      delete source.DB_NAME;
    } else {
      source.DB_NAME = missingName;
    }
    assert.throws(
      () => buildEnv(source),
      /DB_NAME is required in production/i,
    );
  }

  for (const forbidden of [
    'smarttask_dev',
    'smarttask_test',
    'SMARTTASK_DEV',
    '  smarttask_test  ',
  ]) {
    assert.throws(
      () => resolveDatabaseName(forbidden, 'production'),
      /cannot use development or test database names/i,
    );
    assert.throws(
      () => buildEnv(createValidProductionEnv({ DB_NAME: forbidden })),
      /cannot use development or test database names/i,
    );
  }
});

test('production accepts a valid managed database name and complete configuration', (t) => {
  setupIsolatedProcessEnv(t);

  for (const managedDb of ['smarttask_prod', 'defaultdb', 'smarttask-prod-01']) {
    const config = buildEnv(createValidProductionEnv({ DB_NAME: managedDb }));
    assert.equal(config.nodeEnv, 'production');
    assert.equal(config.isProduction, true);
    assert.equal(config.isTest, false);
    assert.equal(config.db.name, managedDb);
    assert.deepEqual(config.frontendOrigins, ['https://smarttask.vercel.app']);
  }
});

test('production rejects missing DB_HOST, DB_USER, DB_PASSWORD, or FRONTEND_URL', (t) => {
  setupIsolatedProcessEnv(t);

  const missingHost = createValidProductionEnv();
  delete missingHost.DB_HOST;
  assert.throws(() => buildEnv(missingHost), /DB_HOST is required in production/i);
  assert.throws(
    () => buildEnv(createValidProductionEnv({ DB_HOST: '   ' })),
    /DB_HOST is required in production/i,
  );

  const missingUser = createValidProductionEnv();
  delete missingUser.DB_USER;
  assert.throws(() => buildEnv(missingUser), /DB_USER is required in production/i);

  const missingPassword = createValidProductionEnv();
  delete missingPassword.DB_PASSWORD;
  assert.throws(
    () => buildEnv(missingPassword),
    /DB_PASSWORD is required in production/i,
  );
  assert.throws(
    () => buildEnv(createValidProductionEnv({ DB_PASSWORD: '   ' })),
    /DB_PASSWORD is required in production/i,
  );

  const missingFrontend = createValidProductionEnv();
  delete missingFrontend.FRONTEND_URL;
  assert.throws(
    () => buildEnv(missingFrontend),
    /FRONTEND_URL must be explicitly set in production/i,
  );
  assert.throws(
    () => buildEnv(createValidProductionEnv({ FRONTEND_URL: '   ' })),
    /FRONTEND_URL must be explicitly set in production/i,
  );
});

test('production rejects non-HTTPS, localhost, and loopback FRONTEND_URL origins', (t) => {
  setupIsolatedProcessEnv(t);

  const nonHttpsOrigins = [
    'http://smarttask.vercel.app',
    'https://smarttask.vercel.app,http://preview.smarttask.example',
  ];
  for (const origin of nonHttpsOrigins) {
    assert.throws(
      () => parseFrontendOrigins(origin, { isProduction: true }),
      /must use the https protocol/i,
    );
    assert.throws(
      () => buildEnv(createValidProductionEnv({ FRONTEND_URL: origin })),
      /must use the https protocol/i,
    );
  }

  const loopbackOrigins = [
    'https://localhost',
    'https://localhost:5173',
    'https://localhost.',
    'https://app.localhost',
    'https://127.0.0.1',
    'https://127.0.0.1:5173',
    'https://127.0.1.5',
    'https://[::1]',
    'https://[::1]:5173',
    'https://[::ffff:127.0.0.1]',
    'https://smarttask.vercel.app,https://localhost:5173',
  ];
  for (const origin of loopbackOrigins) {
    assert.throws(
      () => parseFrontendOrigins(origin, { isProduction: true }),
      /cannot use localhost or loopback addresses/i,
    );
    assert.throws(
      () => buildEnv(createValidProductionEnv({ FRONTEND_URL: origin })),
      /cannot use localhost or loopback addresses/i,
    );
  }
});

test('production validates CSRF and outbox keyrings and active key versions', (t) => {
  setupIsolatedProcessEnv(t);

  const missingCsrfKeys = createValidProductionEnv();
  delete missingCsrfKeys.CSRF_HMAC_KEYS;
  assert.throws(
    () => buildEnv(missingCsrfKeys),
    /CSRF_HMAC_KEYS must define at least one valid key in production/i,
  );

  assert.throws(
    () => buildEnv(createValidProductionEnv({ CSRF_HMAC_KEYS: '{}' })),
    /CSRF_HMAC_KEYS must define at least one valid key in production/i,
  );

  assert.throws(
    () => buildEnv(createValidProductionEnv({ CSRF_HMAC_KEYS: '{"1":"too-short"}' })),
    /at least 32 characters/i,
  );

  const missingCsrfVersion = createValidProductionEnv();
  delete missingCsrfVersion.CSRF_ACTIVE_KEY_VERSION;
  assert.throws(
    () => buildEnv(missingCsrfVersion),
    /CSRF_ACTIVE_KEY_VERSION is required in production/i,
  );

  assert.throws(
    () => buildEnv(createValidProductionEnv({ CSRF_ACTIVE_KEY_VERSION: '2' })),
    /CSRF_ACTIVE_KEY_VERSION "2" does not exist/i,
  );

  const missingOutboxKeys = createValidProductionEnv();
  delete missingOutboxKeys.OUTBOX_ENCRYPTION_KEYS;
  assert.throws(
    () => buildEnv(missingOutboxKeys),
    /OUTBOX_ENCRYPTION_KEYS must define at least one valid key in production/i,
  );

  assert.throws(
    () => buildEnv(createValidProductionEnv({ OUTBOX_ENCRYPTION_KEYS: 'not-json' })),
    /OUTBOX_ENCRYPTION_KEYS must be valid JSON/i,
  );

  const missingOutboxVersion = createValidProductionEnv();
  delete missingOutboxVersion.OUTBOX_ACTIVE_KEY_VERSION;
  assert.throws(
    () => buildEnv(missingOutboxVersion),
    /OUTBOX_ACTIVE_KEY_VERSION is required in production/i,
  );

  assert.throws(
    () => buildEnv(createValidProductionEnv({ OUTBOX_ACTIVE_KEY_VERSION: '9' })),
    /OUTBOX_ACTIVE_KEY_VERSION "9" does not exist/i,
  );
});

test('existing development and test defaults and SERVER_RECOVERY_ACTIVE_VERSION remain intact', (t) => {
  setupIsolatedProcessEnv(t);

  const devDefault = buildEnv({});
  assert.equal(devDefault.nodeEnv, 'development');
  assert.equal(devDefault.isProduction, false);
  assert.equal(devDefault.isTest, false);
  assert.equal(devDefault.port, 5000);
  assert.equal(devDefault.db.host, '127.0.0.1');
  assert.equal(devDefault.db.port, 3306);
  assert.equal(devDefault.db.name, 'smarttask_dev');
  assert.equal(devDefault.db.sslEnabled, false);
  assert.equal(devDefault.db.sslRejectUnauthorized, true);
  assert.equal(devDefault.db.sslCa, '');
  assert.equal(devDefault.db.ssl, null);
  assert.deepEqual(devDefault.frontendOrigins, ['http://localhost:5173']);

  const testRecoverySecret = makeEphemeralSecret();
  const testConfig = buildEnv({
    NODE_ENV: 'test',
    SERVER_RECOVERY_KEYS: JSON.stringify({ 2: testRecoverySecret }),
    SERVER_RECOVERY_ACTIVE_VERSION: '2',
  });
  assert.equal(testConfig.nodeEnv, 'test');
  assert.equal(testConfig.isProduction, false);
  assert.equal(testConfig.isTest, true);
  assert.equal(testConfig.db.name, 'smarttask_test');
  assert.equal(testConfig.db.sslEnabled, false);
  assert.equal(testConfig.db.sslRejectUnauthorized, true);
  assert.equal(testConfig.db.sslCa, '');
  assert.equal(testConfig.db.ssl, null);
  assert.deepEqual(testConfig.frontendOrigins, ['http://localhost:5173']);
  assert.equal(testConfig.security.serverRecoveryActiveKeyVersion, '2');

  assert.throws(
    () => resolveDatabaseName('smarttask_prod', 'development'),
    /restricted exclusively to "smarttask_dev"/i,
  );
  assert.throws(
    () => resolveDatabaseName('smarttask_dev', 'test'),
    /restricted exclusively to "smarttask_test"/i,
  );

  assert.equal(typeof parseVersionedKeyring, 'function');
  assert.ok(env && typeof env.nodeEnv === 'string');
});

test('DB_SSL and DB_SSL_REJECT_UNAUTHORIZED enforce strict booleans and production fail-closed TLS', (t) => {
  setupIsolatedProcessEnv(t);

  assert.equal(parseStrictBoolean(undefined, false, 'DB_SSL'), false);
  assert.equal(parseStrictBoolean('', false, 'DB_SSL'), false);
  assert.equal(parseStrictBoolean(' TRUE ', false, 'DB_SSL'), true);
  assert.equal(parseStrictBoolean('False', true, 'DB_SSL_REJECT_UNAUTHORIZED'), false);

  for (const badBool of ['1', '0', 'yes', 'no', 'on', 'invalid', 1]) {
    assert.throws(
      () => parseStrictBoolean(badBool, false, 'DB_SSL'),
      /Invalid DB_SSL environment variable/i,
    );
    assert.throws(
      () => buildEnv({ NODE_ENV: 'development', DB_SSL: badBool }),
      /Invalid DB_SSL environment variable/i,
    );
    assert.throws(
      () => buildEnv({ NODE_ENV: 'test', DB_SSL_REJECT_UNAUTHORIZED: badBool }),
      /Invalid DB_SSL_REJECT_UNAUTHORIZED environment variable/i,
    );
  }

  const devExplicitOff = buildEnv({
    NODE_ENV: 'development',
    DB_SSL: 'false',
    DB_SSL_REJECT_UNAUTHORIZED: 'false',
  });
  assert.equal(devExplicitOff.db.sslEnabled, false);
  assert.equal(devExplicitOff.db.sslRejectUnauthorized, false);
  assert.equal(devExplicitOff.db.ssl, null);

  const testExplicitOn = buildEnv({
    NODE_ENV: 'test',
    DB_SSL: 'true',
  });
  assert.equal(testExplicitOn.db.sslEnabled, true);
  assert.equal(testExplicitOn.db.sslRejectUnauthorized, true);
  assert.deepEqual(testExplicitOn.db.ssl, { rejectUnauthorized: true });
  assert.equal('ca' in testExplicitOn.db.ssl, false);

  const missingProdSsl = createValidProductionEnv();
  delete missingProdSsl.DB_SSL;
  assert.throws(() => buildEnv(missingProdSsl), /DB_SSL=true is required in production/i);

  assert.throws(
    () => buildEnv(createValidProductionEnv({ DB_SSL: '' })),
    /DB_SSL=true is required in production/i,
  );
  assert.throws(
    () => buildEnv(createValidProductionEnv({ DB_SSL: 'false' })),
    /DB_SSL=true is required in production/i,
  );
  assert.throws(
    () =>
      buildEnv(
        createValidProductionEnv({ DB_SSL_REJECT_UNAUTHORIZED: 'false' }),
      ),
    /DB_SSL_REJECT_UNAUTHORIZED cannot be false in production/i,
  );

  const prodDefaultVerify = buildEnv(createValidProductionEnv());
  assert.equal(prodDefaultVerify.db.sslEnabled, true);
  assert.equal(prodDefaultVerify.db.sslRejectUnauthorized, true);
  assert.deepEqual(prodDefaultVerify.db.ssl, { rejectUnauthorized: true });
  assert.equal(
    buildDbSslConfig({ sslEnabled: false, sslRejectUnauthorized: true, sslCa: '' }),
    null,
  );
});

test('DB_SSL_CA accepts multiline PEM, escaped-newline PEM, and base64 PEM while rejecting invalid or path inputs without leaking input', (t) => {
  setupIsolatedProcessEnv(t);

  const syntheticPem = makeSyntheticPem();
  const escapedPem = syntheticPem.replace(/\n/g, '\\n');
  const base64Pem = Buffer.from(syntheticPem, 'utf8').toString('base64');

  const prodMultiline = buildEnv(
    createValidProductionEnv({ DB_SSL_CA: syntheticPem }),
  );
  assert.equal(prodMultiline.db.sslCa, syntheticPem);
  assert.deepEqual(prodMultiline.db.ssl, {
    rejectUnauthorized: true,
    ca: syntheticPem,
  });

  const prodEscaped = buildEnv(
    createValidProductionEnv({ DB_SSL_CA: escapedPem }),
  );
  assert.equal(prodEscaped.db.sslCa, syntheticPem);
  assert.equal(prodEscaped.db.ssl.ca, syntheticPem);

  const prodBase64 = buildEnv(
    createValidProductionEnv({ DB_SSL_CA: base64Pem }),
  );
  assert.equal(prodBase64.db.sslCa, syntheticPem);
  assert.equal(prodBase64.db.ssl.ca, syntheticPem);

  const invalidInputs = [
    '/etc/ssl/certs/ca-certificates.crt',
    'C:\\Users\\USER\\OneDrive\\Finalproject\\backend\\.env',
    './certs/ca.pem',
    'not-a-certificate-marker',
    Buffer.from('not-a-pem-payload').toString('base64'),
    '-----BEGIN CERTIFICATE-----\n\n-----END CERTIFICATE-----',
    '-----BEGIN CERTIFICATE-----\nnot!base64!\n-----END CERTIFICATE-----',
  ];

  for (const invalidCa of invalidInputs) {
    assert.throws(
      () => parseDbSslCa(invalidCa),
      (err) => {
        assert.match(err.message, /DB_SSL_CA must be a valid PEM certificate/i);
        assert.equal(err.message.includes(invalidCa), false);
        return true;
      },
    );
    assert.throws(
      () => buildEnv(createValidProductionEnv({ DB_SSL_CA: invalidCa })),
      /DB_SSL_CA must be a valid PEM certificate/i,
    );
  }
});

test('production requires valid PROXY_TRUST_HMAC_KEYS and PROXY_TRUST_ACTIVE_KEY_VERSION', (t) => {
  setupIsolatedProcessEnv(t);

  const missingKeys = createValidProductionEnv();
  delete missingKeys.PROXY_TRUST_HMAC_KEYS;
  assert.throws(
    () => buildEnv(missingKeys),
    /PROXY_TRUST_HMAC_KEYS must define at least one valid key in production/i,
  );

  assert.throws(
    () => buildEnv(createValidProductionEnv({ PROXY_TRUST_HMAC_KEYS: '{}' })),
    /PROXY_TRUST_HMAC_KEYS must define at least one valid key in production/i,
  );

  const missingVersion = createValidProductionEnv();
  delete missingVersion.PROXY_TRUST_ACTIVE_KEY_VERSION;
  assert.throws(
    () => buildEnv(missingVersion),
    /PROXY_TRUST_ACTIVE_KEY_VERSION is required in production/i,
  );

  assert.throws(
    () => buildEnv(createValidProductionEnv({ PROXY_TRUST_ACTIVE_KEY_VERSION: '99' })),
    /PROXY_TRUST_ACTIVE_KEY_VERSION "99" does not exist/i,
  );

  const valid = buildEnv(createValidProductionEnv());
  assert.equal(valid.security.proxyTrustActiveKeyVersion, '1');
  assert.equal(typeof valid.security.proxyTrustHmacKeys['1'], 'string');
});

test('resolveEffectiveMailTransport matches Gmail default, explicit Gmail variants, and SMTP', () => {
  assert.equal(resolveEffectiveMailTransport(undefined), 'gmail');
  assert.equal(resolveEffectiveMailTransport(''), 'gmail');
  assert.equal(resolveEffectiveMailTransport('   '), 'gmail');
  assert.equal(resolveEffectiveMailTransport('gmail'), 'gmail');
  assert.equal(resolveEffectiveMailTransport(' GMAIL '), 'gmail');
  assert.equal(resolveEffectiveMailTransport('gmail_oauth'), 'gmail');
  assert.equal(resolveEffectiveMailTransport(' Gmail_OAuth '), 'gmail');
  assert.equal(resolveEffectiveMailTransport('smtp'), 'smtp');
  assert.equal(resolveEffectiveMailTransport(' SMTP '), 'smtp');
  assert.equal(resolveEffectiveMailTransport('sendgrid'), 'sendgrid');
});

test('production requires Gmail token keyring when Gmail transport is default or explicit, and allows omitting it only for explicit SMTP', (t) => {
  setupIsolatedProcessEnv(t);

  // 1. Default transport (unset / empty / whitespace) resolves to Gmail and requires keyring + active version
  for (const rawTransport of [undefined, '', '   ']) {
    const missingKeys = createValidProductionEnv();
    delete missingKeys.GMAIL_TOKEN_ENCRYPTION_KEYS;
    if (rawTransport !== undefined) {
      missingKeys.MAIL_TRANSPORT = rawTransport;
    }
    assert.throws(
      () => buildEnv(missingKeys),
      /GMAIL_TOKEN_ENCRYPTION_KEYS must define at least one valid key in production/i,
    );

    const missingVersion = createValidProductionEnv();
    delete missingVersion.GMAIL_TOKEN_ACTIVE_KEY_VERSION;
    if (rawTransport !== undefined) {
      missingVersion.MAIL_TRANSPORT = rawTransport;
    }
    assert.throws(
      () => buildEnv(missingVersion),
      /GMAIL_TOKEN_ACTIVE_KEY_VERSION is required in production/i,
    );
  }

  // 2. Explicit Gmail transports reject missing or invalid keyring and version without leaking secrets
  const secretCanary = makeEphemeralSecret();
  for (const gmailTransport of ['gmail', ' GMAIL ', 'gmail_oauth', ' Gmail_OAuth ']) {
    const missingKeys = createValidProductionEnv({ MAIL_TRANSPORT: gmailTransport });
    delete missingKeys.GMAIL_TOKEN_ENCRYPTION_KEYS;
    assert.throws(
      () => buildEnv(missingKeys),
      /GMAIL_TOKEN_ENCRYPTION_KEYS must define at least one valid key in production/i,
    );

    assert.throws(
      () =>
        buildEnv(
          createValidProductionEnv({
            MAIL_TRANSPORT: gmailTransport,
            GMAIL_TOKEN_ENCRYPTION_KEYS: `{"1":"${secretCanary.slice(0, 12)}"}`,
          }),
        ),
      (err) =>
        /at least 32 characters/i.test(err.message) &&
        !err.message.includes(secretCanary.slice(0, 12)),
    );

    assert.throws(
      () =>
        buildEnv(
          createValidProductionEnv({
            MAIL_TRANSPORT: gmailTransport,
            GMAIL_TOKEN_ACTIVE_KEY_VERSION: '9',
          }),
        ),
      /GMAIL_TOKEN_ACTIVE_KEY_VERSION "9" does not exist/i,
    );

    const validExplicitGmail = buildEnv(
      createValidProductionEnv({ MAIL_TRANSPORT: gmailTransport }),
    );
    assert.equal(validExplicitGmail.mail.transport, 'gmail');
    assert.equal(validExplicitGmail.security.gmailTokenActiveKeyVersion, '1');
    assert.equal(typeof validExplicitGmail.security.gmailTokenEncryptionKeys['1'], 'string');
  }

  // 3. Valid production default Gmail configuration passes
  const validDefaultGmail = buildEnv(createValidProductionEnv());
  assert.equal(validDefaultGmail.mail.transport, 'gmail');
  assert.equal(validDefaultGmail.security.gmailTokenActiveKeyVersion, '1');
  assert.equal(typeof validDefaultGmail.security.gmailTokenEncryptionKeys['1'], 'string');

  // 4. Explicit SMTP transport does not require Gmail token encryption keys
  for (const smtpTransport of ['smtp', ' SMTP ']) {
    const smtpProd = createValidProductionEnv({ MAIL_TRANSPORT: smtpTransport });
    delete smtpProd.GMAIL_TOKEN_ENCRYPTION_KEYS;
    delete smtpProd.GMAIL_TOKEN_ACTIVE_KEY_VERSION;

    const smtpConfig = buildEnv(smtpProd);
    assert.equal(smtpConfig.mail.transport, 'smtp');
    assert.deepEqual(smtpConfig.security.gmailTokenEncryptionKeys, {});
    assert.equal(smtpConfig.security.gmailTokenActiveKeyVersion, '');
  }

  // 5. Unsupported MAIL_TRANSPORT fails closed in production without bypassing Gmail validation
  const invalidTransportProd = createValidProductionEnv({ MAIL_TRANSPORT: 'sendgrid' });
  delete invalidTransportProd.GMAIL_TOKEN_ENCRYPTION_KEYS;
  assert.throws(
    () => buildEnv(invalidTransportProd),
    /Invalid MAIL_TRANSPORT environment variable in production/i,
  );

  // 6. Development and test remain compatible without Gmail keyring
  const devNoGmail = buildEnv({ NODE_ENV: 'development' });
  assert.equal(devNoGmail.mail.transport, 'gmail');
  assert.deepEqual(devNoGmail.security.gmailTokenEncryptionKeys, {});

  const testNoGmail = buildEnv({ NODE_ENV: 'test' });
  assert.equal(testNoGmail.mail.transport, 'gmail');
  assert.deepEqual(testNoGmail.security.gmailTokenEncryptionKeys, {});
});
