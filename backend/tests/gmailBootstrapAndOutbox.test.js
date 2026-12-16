'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const {
  createSealedCredentialBundle,
  parseCliArgs,
  parseSealedCredentialBundle,
  seedInteractiveCredential,
  seedSealedCredentialBundle,
  validateDatabaseTargetForSeed,
} = require('../scripts/bootstrapGmailSender');

const {
  createOAuthSetupHandler,
  formatSafeCliError,
  runCli,
} = require('../scripts/authorizeGmailSender');

const {
  checkGmailSenderCredentialsReadiness,
  decryptGmailRefreshToken,
  encryptGmailRefreshToken,
  getGmailSenderCredentials,
  invalidateGmailCredentialReadinessCache,
  saveGmailSenderCredentials,
} = require('../src/services/gmailSenderService');

const {
  claimOutboxBatch,
  encryptOutboxPayload,
  getMailConfigurationStatus,
  invalidateMailReadinessCache,
  processClaimedOutboxRow,
  runOutboxWorkerPass,
  verifyMailConfigurationStatus,
} = require('../src/services/outboxService');

function makeRandomSecret() {
  return crypto.randomBytes(24).toString('hex');
}

function createTestSecurityConfig(overrides = {}) {
  return {
    outboxEncryptionKeys: { 1: makeRandomSecret() },
    outboxActiveKeyVersion: '1',
    gmailTokenEncryptionKeys: { 1: makeRandomSecret() },
    gmailTokenActiveKeyVersion: '1',
    ...overrides,
  };
}

function createMockGoogleapis({
  sendImpl = async () => ({ data: { id: 'mock-gmail-msg-1' } }),
} = {}) {
  class MockOAuth2 {
    setCredentials() {}
  }

  return {
    google: {
      auth: { OAuth2: MockOAuth2 },
      gmail() {
        return {
          users: {
            messages: {
              send: sendImpl,
            },
          },
        };
      },
    },
  };
}

function createOutboxAndCredentialDb({
  outboxRows = [],
  credentialRow = null,
  missingCredentialTable = false,
} = {}) {
  const state = {
    outbox: outboxRows.map((row) => ({ ...row })),
    credentials: credentialRow ? { ...credentialRow } : null,
    credentialSelectCalls: 0,
    credentialUpsertCalls: 0,
  };

  function makeTableQuery(tableName) {
    let selectedFields = null;
    const predicates = [];
    let orderRules = [];
    let maxRows = null;

    function applyPredicates(rows) {
      return rows.filter((row) =>
        predicates.every((pred) => {
          if (pred.type === 'eq') {
            return Object.entries(pred.obj).every(([k, v]) => row[k] === v);
          }
          if (pred.type === 'fn') {
            return pred.fn(row);
          }
          return true;
        }),
      );
    }

    function createWhereBuilder(row) {
      const checks = [];
      const builder = {
        where(arg1, arg2, arg3) {
          if (typeof arg1 === 'function') {
            const sub = createWhereBuilder(row);
            arg1.call(sub);
            checks.push(sub._eval());
          } else if (typeof arg1 === 'object' && arg1 !== null) {
            checks.push(Object.entries(arg1).every(([k, v]) => row[k] === v));
          } else if (arg2 === '<=' && arg3 !== undefined) {
            const left = new Date(row[arg1]).getTime();
            const right = arg3 instanceof Date ? arg3.getTime() : Date.now();
            checks.push(left <= right);
          } else if (arg2 !== undefined) {
            checks.push(row[arg1] === arg2);
          }
          return builder;
        },
        andWhere(arg1, arg2, arg3) {
          return builder.where(arg1, arg2, arg3);
        },
        orWhere(arg1) {
          if (typeof arg1 === 'function') {
            const sub = createWhereBuilder(row);
            arg1.call(sub);
            const prev = checks.length > 0 ? checks.pop() : false;
            checks.push(prev || sub._eval());
          }
          return builder;
        },
        whereNotNull(col) {
          checks.push(row[col] !== null && row[col] !== undefined);
          return builder;
        },
        _eval() {
          return checks.every(Boolean);
        },
      };
      return builder;
    }

    function runSelect() {
      if (tableName === 'gmail_sender_credentials') {
        if (missingCredentialTable) {
          const err = new Error('Table does not exist');
          err.code = 'ER_NO_SUCH_TABLE';
          throw err;
        }
        state.credentialSelectCalls += 1;
      }

      const source =
        tableName === 'email_outbox'
          ? state.outbox
          : state.credentials
            ? [state.credentials]
            : [];
      let matched = applyPredicates(source);
      if (orderRules.length > 0) {
        matched = [...matched].sort((a, b) => {
          for (const { col, dir } of orderRules) {
            const av = a[col] instanceof Date ? a[col].getTime() : a[col];
            const bv = b[col] instanceof Date ? b[col].getTime() : b[col];
            if (av < bv) return dir === 'desc' ? 1 : -1;
            if (av > bv) return dir === 'desc' ? -1 : 1;
          }
          return 0;
        });
      }
      if (Number.isInteger(maxRows)) {
        matched = matched.slice(0, maxRows);
      }
      return matched.map((row) => {
        if (!selectedFields) return { ...row };
        const copy = {};
        for (const field of selectedFields) {
          copy[field] = row[field];
        }
        return copy;
      });
    }

    const query = {
      select(...fields) {
        selectedFields = fields;
        return query;
      },
      where(arg1) {
        if (typeof arg1 === 'function') {
          predicates.push({
            type: 'fn',
            fn(row) {
              const wb = createWhereBuilder(row);
              arg1.call(wb);
              return wb._eval();
            },
          });
        } else if (typeof arg1 === 'object' && arg1 !== null) {
          predicates.push({ type: 'eq', obj: arg1 });
        }
        return query;
      },
      orderBy(col, dir = 'asc') {
        orderRules.push({ col, dir });
        return query;
      },
      limit(count) {
        maxRows = count;
        return query;
      },
      forUpdate() {
        return query;
      },
      skipLocked() {
        return query;
      },
      async first() {
        const rows = runSelect();
        return rows[0] || null;
      },
      async update(values) {
        const targetList = tableName === 'email_outbox' ? state.outbox : [];
        const matched = applyPredicates(targetList);
        for (const row of matched) {
          Object.assign(row, values);
        }
        return matched.length;
      },
      insert(record) {
        return {
          onConflict() {
            return {
              async merge(updates) {
                if (tableName === 'gmail_sender_credentials') {
                  if (missingCredentialTable) {
                    const err = new Error('Table does not exist');
                    err.code = 'ER_NO_SUCH_TABLE';
                    throw err;
                  }
                  state.credentialUpsertCalls += 1;
                  state.credentials = {
                    ...(state.credentials || record),
                    ...updates,
                  };
                }
                return [1];
              },
            };
          },
        };
      },
      then(onFulfilled, onRejected) {
        return Promise.resolve().then(() => runSelect()).then(onFulfilled, onRejected);
      },
    };

    return query;
  }

  function makeExecutor() {
    const exec = (tableName) => makeTableQuery(tableName);
    exec.fn = { now: () => new Date() };
    exec.raw = async () => [[{ threadId: 77 }]];
    return exec;
  }

  const db = makeExecutor();
  db.transaction = async (work) => {
    const trx = makeExecutor();
    return work(trx);
  };
  db._state = state;
  return db;
}

function withEnvOverrides(t, overrides) {
  const previous = {};
  for (const [key, val] of Object.entries(overrides)) {
    previous[key] = process.env[key];
    if (val === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = val;
    }
  }
  t.after(() => {
    invalidateMailReadinessCache();
    for (const [key, val] of Object.entries(previous)) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
  });
}

test('bootstrap CLI rejects secret-bearing flags and malformed arguments, and enforces production TLS guards', () => {
  assert.throws(
    () => parseCliArgs(['seed', '--refresh-token=rt_secret']),
    (err) => err.code === 'CLI_SECRET_FLAG_FORBIDDEN',
  );
  assert.throws(
    () => parseCliArgs(['seed']),
    (err) => err.code === 'CLI_USAGE_ERROR',
  );
  assert.throws(
    () => parseCliArgs(['authorize', 'extra-arg']),
    (err) => err.code === 'CLI_USAGE_ERROR',
  );
  assert.throws(
    () => parseCliArgs(['seed', '--sealed-file=a.json', '--interactive']),
    (err) => err.code === 'CLI_USAGE_ERROR',
  );
  assert.deepEqual(parseCliArgs(['authorize', '--email=sender@example.test']), {
    mode: 'authorize',
    flags: { '--email': 'sender@example.test' },
  });

  // Production DB target validation fails closed without TLS or valid non-dev DB name
  assert.throws(
    () =>
      validateDatabaseTargetForSeed({
        dbOverride: null,
        envConfig: {
          isProduction: true,
          db: { name: 'smarttask_dev', sslEnabled: true, sslRejectUnauthorized: true },
        },
        isDatabaseConfiguredFn: () => true,
      }),
    (err) => err.code === 'DB_CONFIG_INVALID',
  );
  assert.throws(
    () =>
      validateDatabaseTargetForSeed({
        dbOverride: null,
        envConfig: {
          isProduction: true,
          db: { name: 'managed_prod', sslEnabled: false, sslRejectUnauthorized: true },
        },
        isDatabaseConfiguredFn: () => true,
      }),
    (err) => err.code === 'DB_TLS_REQUIRED',
  );
});

test('bootstrap sealing encrypts refresh token with AES-256-GCM, upserts row id=1, and rejects missing/wrong keys or missing tables without leaking secrets', async () => {
  const securityConfig = createTestSecurityConfig();
  const refreshToken = `rt_${makeRandomSecret()}`;
  const senderEmail = 'SmartTask.Sender@Example.TEST';

  const bundle = createSealedCredentialBundle(
    { accountEmail: senderEmail, refreshToken },
    { securityConfig },
  );

  assert.equal(bundle.version, 1);
  assert.equal(bundle.accountEmail, 'smarttask.sender@example.test');
  assert.equal(bundle.keyVersion, '1');
  assert.equal(JSON.stringify(bundle).includes(refreshToken), false);

  const parsedBundle = parseSealedCredentialBundle(JSON.stringify(bundle));
  assert.equal(parsedBundle.accountEmail, 'smarttask.sender@example.test');

  // Seed against mocked DB upserts row id = 1
  const db = createOutboxAndCredentialDb();
  const seedResult = await seedSealedCredentialBundle(parsedBundle, {
    dbOverride: db,
    securityConfig,
    envConfig: { isProduction: false },
  });

  assert.equal(seedResult.saved, true);
  assert.equal(seedResult.rowId, 1);
  assert.equal(seedResult.keyVersion, '1');
  assert.equal(db._state.credentialUpsertCalls, 1);
  assert.equal(db._state.credentials.id, 1);
  assert.equal(db._state.credentials.account_email, 'smarttask.sender@example.test');
  assert.equal(db._state.credentials.encrypted_refresh_token.includes(refreshToken), false);

  // Loaded credential decrypts back cleanly
  const loaded = await getGmailSenderCredentials({ dbOverride: db, securityConfig });
  assert.equal(loaded.accountEmail, 'smarttask.sender@example.test');
  assert.equal(loaded.refreshToken, refreshToken);

  // Interactive seed also updates row id = 1 cleanly
  const rotatedRefreshToken = `rt_rotated_${makeRandomSecret()}`;
  await seedInteractiveCredential(
    { accountEmail: 'rotated@example.test', refreshToken: rotatedRefreshToken },
    { dbOverride: db, securityConfig, envConfig: { isProduction: false } },
  );
  const loadedRotated = await getGmailSenderCredentials({ dbOverride: db, securityConfig });
  assert.equal(loadedRotated.accountEmail, 'rotated@example.test');
  assert.equal(loadedRotated.refreshToken, rotatedRefreshToken);

  // Wrong key ring fails closed before writing DB
  const wrongKeyConfig = createTestSecurityConfig();
  const untouchedDb = createOutboxAndCredentialDb();
  await assert.rejects(
    () =>
      seedSealedCredentialBundle(bundle, {
        dbOverride: untouchedDb,
        securityConfig: wrongKeyConfig,
        envConfig: { isProduction: false },
      }),
    (err) => err.code === 'GMAIL_TOKEN_DECRYPT_FAILED' && !err.message.includes(refreshToken),
  );
  assert.equal(untouchedDb._state.credentialUpsertCalls, 0);

  // Missing table fails with MIGRATIONS_REQUIRED without auto-migrating
  const unmigratedDb = createOutboxAndCredentialDb({ missingCredentialTable: true });
  await assert.rejects(
    () =>
      seedSealedCredentialBundle(bundle, {
        dbOverride: unmigratedDb,
        securityConfig,
        envConfig: { isProduction: false },
      }),
    (err) => err.code === 'MIGRATIONS_REQUIRED',
  );
});

test('getMailConfigurationStatus and verifyMailConfigurationStatus never claim full readiness when DB credential is missing, unverified, or undecryptable', async (t) => {
  const securityConfig = createTestSecurityConfig();
  const oauthJson = JSON.stringify({
    installed: {
      client_id: 'client-id.apps.example.invalid',
      client_secret: 'super-secret-oauth-client',
      redirect_uris: ['http://localhost'],
    },
  });

  withEnvOverrides(t, {
    MAIL_TRANSPORT: undefined,
    GMAIL_OAUTH_CLIENT_JSON: oauthJson,
  });

  // 1. Sync check without DB verification reports environmentConfigured=true, ready=false, status=unverified
  const unverifiedStatus = getMailConfigurationStatus({ securityConfig });
  assert.equal(unverifiedStatus.environmentConfigured, true);
  assert.equal(unverifiedStatus.configured, true);
  assert.equal(unverifiedStatus.ready, false);
  assert.equal(unverifiedStatus.hasSenderCredentials, null);
  assert.equal(unverifiedStatus.senderCredentialStatus, 'unverified');

  // 2. Async readiness check against DB with missing credential row returns configured=false & ready=false
  const emptyDb = createOutboxAndCredentialDb({ credentialRow: null });
  const missingStatus = await verifyMailConfigurationStatus({
    dbOverride: emptyDb,
    securityConfig,
  });
  assert.equal(missingStatus.environmentConfigured, true);
  assert.equal(missingStatus.configured, false);
  assert.equal(missingStatus.ready, false);
  assert.equal(missingStatus.hasSenderCredentials, false);
  assert.equal(missingStatus.senderCredentialStatus, 'missing');
  assert.equal(missingStatus.reason, 'GMAIL_CREDENTIALS_MISSING');

  // 3. Corrupt/undecryptable credential row returns configured=false, ready=false without leaking secrets
  const secretToken = 'rt_cannot_leak_in_readiness_status';
  const encrypted = encryptGmailRefreshToken(
    { accountEmail: 'sender@example.test', refreshToken: secretToken },
    securityConfig,
  );
  const corruptDb = createOutboxAndCredentialDb({
    credentialRow: {
      id: 1,
      account_email: 'other-email-breaks-aad@example.test',
      encrypted_refresh_token: encrypted.encryptedRefreshToken,
      key_version: encrypted.keyVersion,
    },
  });
  const invalidStatus = await verifyMailConfigurationStatus({
    dbOverride: corruptDb,
    securityConfig,
  });
  assert.equal(invalidStatus.configured, false);
  assert.equal(invalidStatus.ready, false);
  assert.equal(invalidStatus.hasSenderCredentials, false);
  assert.equal(invalidStatus.senderCredentialStatus, 'invalid');
  assert.equal(invalidStatus.reason, 'GMAIL_TOKEN_DECRYPT_FAILED');
  assert.equal(JSON.stringify(invalidStatus).includes(secretToken), false);
  assert.equal(JSON.stringify(invalidStatus).includes('super-secret-oauth-client'), false);

  // 4. Valid credential row marks ready=true & configured=true
  const validDb = createOutboxAndCredentialDb();
  await saveGmailSenderCredentials(
    { accountEmail: 'sender@example.test', refreshToken: secretToken },
    { dbOverride: validDb, securityConfig },
  );
  const readyStatus = await verifyMailConfigurationStatus({
    dbOverride: validDb,
    securityConfig,
  });
  assert.equal(readyStatus.configured, true);
  assert.equal(readyStatus.ready, true);
  assert.equal(readyStatus.hasSenderCredentials, true);
  assert.equal(readyStatus.senderCredentialStatus, 'configured');
  assert.equal(JSON.stringify(readyStatus).includes(secretToken), false);
  assert.equal(JSON.stringify(readyStatus).includes('sender@example.test'), false);

  // 5. Missing env config short-circuits with 0 DB queries
  process.env.GMAIL_OAUTH_CLIENT_JSON = '';
  const noEnvDb = createOutboxAndCredentialDb();
  const missingEnvStatus = await verifyMailConfigurationStatus({
    dbOverride: noEnvDb,
    securityConfig,
    gmailClientPath: 'C:\\nonexistent-smarttask-test-path\\missing.json',
  });
  assert.equal(missingEnvStatus.configured, false);
  assert.equal(missingEnvStatus.ready, false);
  assert.equal(noEnvDb._state.credentialSelectCalls, 0);

  // 6. Readiness check caches DB probe and coalesces concurrent callers within TTL
  process.env.GMAIL_OAUTH_CLIENT_JSON = oauthJson;
  const localCache = { current: null, inFlight: null };
  let fakeNowMs = 5_000_000;
  let probeCalls = 0;
  let releaseProbe;
  const mockProbeFn = () => {
    probeCalls += 1;
    return new Promise((resolve) => {
      releaseProbe = () => resolve(null);
    });
  };
  const coalescedChecks = Promise.all([
    verifyMailConfigurationStatus({
      securityConfig,
      cacheTtlMs: 30_000,
      nowFn: () => fakeNowMs,
      readinessCache: localCache,
      getGmailSenderCredentialsFn: mockProbeFn,
    }),
    verifyMailConfigurationStatus({
      securityConfig,
      cacheTtlMs: 30_000,
      nowFn: () => fakeNowMs,
      readinessCache: localCache,
      getGmailSenderCredentialsFn: mockProbeFn,
    }),
  ]);
  const waitDeadline = Date.now() + 2_000;
  while (!releaseProbe) {
    if (Date.now() >= waitDeadline) {
      assert.fail('Timed out waiting for coalesced readiness probe to start.');
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  releaseProbe();
  releaseProbe = null;
  const [c1, c2] = await coalescedChecks;
  assert.equal(c1.ready, false);
  assert.equal(c2.ready, false);
  assert.equal(c1.reason, 'GMAIL_CREDENTIALS_MISSING');
  assert.equal(probeCalls, 1);

  // Within TTL: reuses cached credential check without extra DB query
  fakeNowMs += 15_000;
  const cachedStatus = await verifyMailConfigurationStatus({
    securityConfig,
    cacheTtlMs: 30_000,
    nowFn: () => fakeNowMs,
    readinessCache: localCache,
    getGmailSenderCredentialsFn: mockProbeFn,
  });
  assert.equal(cachedStatus.ready, false);
  assert.equal(probeCalls, 1);

  // Past TTL: re-probes DB once
  fakeNowMs += 20_000;
  const refreshPromise = verifyMailConfigurationStatus({
    securityConfig,
    cacheTtlMs: 30_000,
    nowFn: () => fakeNowMs,
    readinessCache: localCache,
    getGmailSenderCredentialsFn: () => {
      probeCalls += 1;
      return Promise.resolve({ accountEmail: 'sender@example.test', refreshToken: 'rt_ok' });
    },
  });
  const refreshed = await refreshPromise;
  assert.equal(refreshed.ready, true);
  assert.equal(refreshed.configured, true);
  assert.equal(probeCalls, 2);
});

test('missing Gmail credential retries with preserved payload up to maxAttempts, and later succeeds once seeded', async (t) => {
  const securityConfig = createTestSecurityConfig();
  const oauthJson = JSON.stringify({
    installed: {
      client_id: 'client-id.apps.example.invalid',
      client_secret: 'client-secret-placeholder',
      redirect_uris: ['http://localhost'],
    },
  });

  withEnvOverrides(t, {
    MAIL_TRANSPORT: undefined,
    GMAIL_OAUTH_CLIENT_JSON: oauthJson,
  });

  const recipientEmail = 'verify-user@example.test';
  const encryptedPayload = encryptOutboxPayload(
    {
      emailType: 'email_verify',
      recipientEmail,
      payload: {
        verificationUrl: 'https://smarttask.vercel.app/verify-email?token=verify-preserve-123456',
        displayName: 'Verify User',
        expiresInHours: 24,
      },
    },
    securityConfig,
  );

  const db = createOutboxAndCredentialDb({
    outboxRows: [
      {
        id: 501,
        email_type: 'email_verify',
        recipient_email: recipientEmail,
        encrypted_payload: encryptedPayload,
        status: 'pending',
        attempt_count: 0,
        next_attempt_at: new Date(Date.now() - 1000),
        locked_at: null,
        claim_generation: 0,
        created_at: new Date(Date.now() - 5000),
      },
    ],
    credentialRow: null,
  });

  const googleapisModule = createMockGoogleapis();

  // Pass 1..4 keep status pending and preserve encrypted payload
  for (let expectedAttempt = 1; expectedAttempt <= 4; expectedAttempt += 1) {
    db._state.outbox[0].next_attempt_at = new Date(Date.now() - 1000);
    const passSummary = await runOutboxWorkerPass({
      dbOverride: db,
      securityConfig,
      googleapisModule,
      maxAttempts: 5,
      baseBackoffMs: 1000,
      getGmailSenderCredentialsFn: () =>
        getGmailSenderCredentials({ dbOverride: db, securityConfig }),
    });

    assert.equal(passSummary.retried, 1);
    assert.equal(passSummary.deadLettered, 0);
    assert.equal(db._state.outbox[0].status, 'pending');
    assert.equal(db._state.outbox[0].attempt_count, expectedAttempt);
    assert.equal(db._state.outbox[0].encrypted_payload, encryptedPayload);
  }

  // Operator now seeds Gmail sender credentials via bootstrap helper -> attempt 5 delivers cleanly!
  await saveGmailSenderCredentials(
    { accountEmail: 'sender@example.test', refreshToken: `rt_${makeRandomSecret()}` },
    { dbOverride: db, securityConfig },
  );
  db._state.outbox[0].next_attempt_at = new Date(Date.now() - 1000);

  const sentSummary = await runOutboxWorkerPass({
    dbOverride: db,
    securityConfig,
    googleapisModule,
    maxAttempts: 5,
    getGmailSenderCredentialsFn: () =>
      getGmailSenderCredentials({ dbOverride: db, securityConfig }),
  });

  assert.equal(sentSummary.sent, 1);
  assert.equal(db._state.outbox[0].status, 'sent');
  assert.equal(db._state.outbox[0].encrypted_payload, '[SCRUBBED]');
});

test('invalid/corrupt DB credential dead-letters safely without secret exposure, and concurrent workers respect claim_generation', async (t) => {
  const securityConfig = createTestSecurityConfig();
  const oauthJson = JSON.stringify({
    installed: {
      client_id: 'client-id.apps.example.invalid',
      client_secret: 'client-secret-placeholder',
      redirect_uris: ['http://localhost'],
    },
  });

  withEnvOverrides(t, {
    MAIL_TRANSPORT: undefined,
    GMAIL_OAUTH_CLIENT_JSON: oauthJson,
  });

  const payload1 = encryptOutboxPayload(
    {
      emailType: 'email_verify',
      recipientEmail: 'corrupt@example.test',
      payload: {
        verificationUrl: 'https://smarttask.vercel.app/verify-email?token=corrupt-123456',
        displayName: 'Corrupt Test',
        expiresInHours: 24,
      },
    },
    securityConfig,
  );

  // 1. Corrupt DB credential envelope dead-letters cleanly without leaking raw envelope/token
  const dbCorrupt = createOutboxAndCredentialDb({
    outboxRows: [
      {
        id: 601,
        email_type: 'email_verify',
        recipient_email: 'corrupt@example.test',
        encrypted_payload: payload1,
        status: 'pending',
        attempt_count: 0,
        next_attempt_at: new Date(Date.now() - 1000),
        locked_at: null,
        claim_generation: 0,
        created_at: new Date(Date.now() - 5000),
      },
    ],
    credentialRow: {
      id: 1,
      account_email: 'sender@example.test',
      encrypted_refresh_token: '{"not":"valid-envelope-secret-marker"}',
      key_version: '1',
    },
  });

  const googleapisModule = createMockGoogleapis();
  const corruptSummary = await runOutboxWorkerPass({
    dbOverride: dbCorrupt,
    securityConfig,
    googleapisModule,
    getGmailSenderCredentialsFn: () =>
      getGmailSenderCredentials({ dbOverride: dbCorrupt, securityConfig }),
  });

  assert.equal(corruptSummary.deadLettered, 1);
  assert.equal(dbCorrupt._state.outbox[0].status, 'dead_letter');
  assert.doesNotMatch(dbCorrupt._state.outbox[0].last_error, /envelope-secret-marker/);

  // 2. Concurrent claim + stale claim_generation guard
  const payload2 = encryptOutboxPayload(
    {
      emailType: 'email_verify',
      recipientEmail: 'race@example.test',
      payload: {
        verificationUrl: 'https://smarttask.vercel.app/verify-email?token=race-token-123456',
        displayName: 'Race User',
        expiresInHours: 24,
      },
    },
    securityConfig,
  );

  const dbRace = createOutboxAndCredentialDb({
    outboxRows: [
      {
        id: 701,
        email_type: 'email_verify',
        recipient_email: 'race@example.test',
        encrypted_payload: payload2,
        status: 'pending',
        attempt_count: 0,
        next_attempt_at: new Date(Date.now() - 1000),
        locked_at: null,
        claim_generation: 0,
        created_at: new Date(Date.now() - 5000),
      },
    ],
    credentialRow: null,
  });

  const claimedWorkerA = await claimOutboxBatch({ limit: 10 }, dbRace);
  assert.equal(claimedWorkerA.length, 1);
  assert.equal(claimedWorkerA[0].claimGeneration, 1);

  // Worker B cannot double-claim fresh processing row
  const claimedWorkerB = await claimOutboxBatch({ limit: 10 }, dbRace);
  assert.equal(claimedWorkerB.length, 0);

  // Simulate lease expiration reclaimed by Worker B (bumps claim_generation to 2)
  dbRace._state.outbox[0].locked_at = new Date(Date.now() - 120_000);
  const reclaimedWorkerB = await claimOutboxBatch({ limit: 10, leaseTimeoutMs: 60_000 }, dbRace);
  assert.equal(reclaimedWorkerB.length, 1);
  assert.equal(reclaimedWorkerB[0].claimGeneration, 2);

  // Stale Worker A (claimGeneration=1) finishing later must be ignored and never overwrite Worker B
  const staleRes = await processClaimedOutboxRow(claimedWorkerA[0], {
    dbOverride: dbRace,
    securityConfig,
    googleapisModule,
    getGmailSenderCredentialsFn: () =>
      getGmailSenderCredentials({ dbOverride: dbRace, securityConfig }),
  });
  assert.equal(staleRes.outcome, 'stale_ignored');
  assert.equal(dbRace._state.outbox[0].claim_generation, 2);
  assert.equal(dbRace._state.outbox[0].status, 'processing');
  assert.equal(dbRace._state.outbox[0].encrypted_payload, payload2);
});

test('authorizeGmailSender sanitizes outer OAuth setup and main CLI errors while preserving safe error codes', async () => {
  const secretToken = 'rt_outer_handler_secret_token_999';
  const clientSecret = 'cs_outer_handler_secret_888';
  const authCode = '4/0AcvDMr_secret_auth_code';
  const bearerToken = 'ya29.secret_bearer_token_777';

  // 1. OAuth setup error handler sanitizes error.message and sets exitCode = 1
  const setupErrorLogs = [];
  let serverClosed = false;
  const setupProcess = { exitCode: 0 };
  const failingSetupHandler = createOAuthSetupHandler({
    server: {
      address: () => ({ port: 43210 }),
      close: () => {
        serverClosed = true;
      },
    },
    credentials: {
      client_id: 'test-client.apps.example.invalid',
      client_secret: clientSecret,
    },
    state: 'test-state-123',
    googleAuth: {
      OAuth2: class {
        generateAuthUrl() {
          const err = new Error(
            `OAuth setup failed refresh_token=${secretToken}&client_secret=${clientSecret} Bearer ${bearerToken} https://accounts.google.com/o/oauth2/v2/auth?code=${authCode}`,
          );
          err.code = 'OAUTH_URL_GEN_FAILED';
          throw err;
        }
      },
    },
    logger: {
      log() {},
      error: (...args) => setupErrorLogs.push(args.join(' ')),
    },
    processObj: setupProcess,
  });

  failingSetupHandler();

  assert.equal(serverClosed, true);
  assert.equal(setupProcess.exitCode, 1);
  assert.equal(setupErrorLogs.length, 1);
  assert.match(setupErrorLogs[0], /Could not generate Google authorization:/);
  assert.match(setupErrorLogs[0], /OAUTH_URL_GEN_FAILED/);
  assert.equal(setupErrorLogs[0].includes(secretToken), false);
  assert.equal(setupErrorLogs[0].includes(clientSecret), false);
  assert.equal(setupErrorLogs[0].includes(bearerToken), false);
  assert.equal(setupErrorLogs[0].includes(authCode), false);

  // 2. Normal OAuth setup handler still writes 0600 file and opens it cleanly
  const writtenFiles = [];
  let openedFileCount = 0;
  let capturedTimeout = null;
  const okSetupProcess = { exitCode: 0 };
  const okSetupHandler = createOAuthSetupHandler({
    server: {
      address: () => ({ port: 43211 }),
      close: () => {},
    },
    credentials: {
      client_id: 'test-client.apps.example.invalid',
      client_secret: clientSecret,
    },
    state: 'test-state-ok',
    googleAuth: {
      OAuth2: class {
        generateAuthUrl(opts) {
          assert.equal(opts.access_type, 'offline');
          assert.equal(opts.prompt, 'consent');
          return 'https://accounts.google.com/o/oauth2/v2/auth?state=test-state-ok';
        }
      },
    },
    fsModule: {
      writeFileSync(filePath, content, options) {
        writtenFiles.push({ filePath, content, options });
      },
      unlinkSync() {},
    },
    authorizationFile: 'C:\\mock-temp\\smarttask-auth.txt',
    openAuthorizationFileFn: () => {
      openedFileCount += 1;
    },
    logger: {
      log() {},
      error() {
        throw new Error('Unexpected error log in successful setup');
      },
    },
    processObj: okSetupProcess,
    timeoutMs: 60_000,
    onTimeoutHandle: (handle) => {
      capturedTimeout = handle;
    },
  });

  okSetupHandler();
  clearTimeout(capturedTimeout);

  assert.equal(okSetupProcess.exitCode, 0);
  assert.equal(openedFileCount, 1);
  assert.equal(writtenFiles.length, 1);
  assert.equal(writtenFiles[0].options.mode, 0o600);

  // 3. main().catch() via runCli sanitizes secrets and preserves safe error code
  const mainErrorLogs = [];
  const cliProcess = { exitCode: 0 };
  await runCli({
    mainFn: async () => {
      const err = new Error(
        `Token exchange failed {"refresh_token":"${secretToken}","client_secret":"${clientSecret}"} code=${authCode} Bearer ${bearerToken}`,
      );
      err.code = 'GMAIL_AUTH_ABORTED';
      throw err;
    },
    logger: {
      error: (...args) => mainErrorLogs.push(args.join(' ')),
    },
    processObj: cliProcess,
  });

  assert.equal(cliProcess.exitCode, 1);
  assert.equal(mainErrorLogs.length, 1);
  assert.match(mainErrorLogs[0], /Gmail sender authorization failed:/);
  assert.match(mainErrorLogs[0], /GMAIL_AUTH_ABORTED/);
  assert.equal(mainErrorLogs[0].includes(secretToken), false);
  assert.equal(mainErrorLogs[0].includes(clientSecret), false);
  assert.equal(mainErrorLogs[0].includes(authCode), false);
  assert.equal(mainErrorLogs[0].includes(bearerToken), false);

  // 4. formatSafeCliError handles errors without code cleanly
  const safeNoCode = formatSafeCliError(
    new Error(`Invalid credential refresh_token=${secretToken}`),
  );
  assert.equal(safeNoCode.includes(secretToken), false);
  assert.match(safeNoCode, /refresh_token=\[REDACTED\]/);
});
