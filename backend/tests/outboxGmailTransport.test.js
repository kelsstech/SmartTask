const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  encryptGmailRefreshToken,
  saveGmailSenderCredentials,
  getGmailSenderCredentials,
  readGmailOAuthClientConfig,
  buildGmailRawMessage,
} = require('../src/services/gmailSenderService');

const {
  encryptOutboxPayload,
  getMailConfigurationStatus,
  resolveMailTransport,
  processClaimedOutboxRow,
  runOutboxWorkerPass,
} = require('../src/services/outboxService');

function makeRandomSecret() {
  return crypto.randomBytes(24).toString('hex');
}

function createTestSecurityConfig() {
  return {
    outboxEncryptionKeys: { 1: makeRandomSecret() },
    outboxActiveKeyVersion: '1',
    gmailTokenEncryptionKeys: { 1: makeRandomSecret() },
    gmailTokenActiveKeyVersion: '1',
  };
}

function createTempOAuthClientFile(t, payload) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-gmail-test-'));
  const filePath = path.join(dir, 'gmail-oauth-client.json');
  fs.writeFileSync(filePath, JSON.stringify(payload), 'utf8');
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return filePath;
}

function createFakeOutboxDb({ outboxRows = [], credentialRow = null } = {}) {
  const state = {
    outbox: outboxRows.map((row) => ({ ...row })),
    credentials: credentialRow ? { ...credentialRow } : null,
  };

  function makeTableQuery(tableName, trxMode) {
    let selectedFields = null;
    const predicates = [];
    let orderRules = [];
    let maxRows = null;

    function applyPredicates(rows) {
      return rows.filter((row) =>
        predicates.every((pred) => {
          if (pred.type === 'eq') {
            return Object.entries(pred.obj).every(
              ([k, v]) => row[k] === v,
            );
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
        return Promise.resolve(runSelect()).then(onFulfilled, onRejected);
      },
    };

    return query;
  }

  function makeExecutor() {
    const exec = (tableName) => makeTableQuery(tableName, true);
    exec.fn = {
      now: () => new Date(),
    };
    exec.raw = async () => [[{ threadId: 101 }]];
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

function createMockGoogleapis({
  sendImpl = async () => ({ data: { id: 'mock-msg-id-1' } }),
} = {}) {
  const captured = {
    oauthOptions: null,
    credentials: null,
    gmailOptions: null,
    sendParams: null,
  };

  class MockOAuth2 {
    constructor(options) {
      captured.oauthOptions = options;
    }
    setCredentials(creds) {
      captured.credentials = creds;
    }
  }

  const googleapisModule = {
    google: {
      auth: { OAuth2: MockOAuth2 },
      gmail(opts) {
        captured.gmailOptions = opts;
        return {
          users: {
            messages: {
              async send(params) {
                captured.sendParams = params;
                return sendImpl(params);
              },
            },
          },
        };
      },
    },
  };

  return { googleapisModule, captured };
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
    for (const [key, val] of Object.entries(previous)) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
  });
}

test('Gmail OAuth is the primary transport and does not silently fall back to SMTP', (t) => {
  const securityConfig = createTestSecurityConfig();
  const missingClientPath = path.join(os.tmpdir(), `missing-${crypto.randomUUID()}.json`);
  const validClientPath = createTempOAuthClientFile(t, {
    installed: {
      client_id: 'test-client-id.apps.example.invalid',
      client_secret: 'test-client-secret-placeholder',
      redirect_uris: ['http://localhost'],
    },
  });

  withEnvOverrides(t, {
    MAIL_TRANSPORT: undefined,
    SMTP_HOST: 'smtp.example.invalid',
    SMTP_FROM: 'noreply@example.invalid',
    SMTP_USER: 'smtp-user',
    SMTP_PASS: 'smtp-pass-placeholder',
  });

  const unconfiguredStatus = getMailConfigurationStatus({
    securityConfig,
    gmailClientPath: missingClientPath,
  });
  assert.equal(unconfiguredStatus.configured, false);
  assert.equal(unconfiguredStatus.provider, 'gmail');
  assert.equal(unconfiguredStatus.reason, 'GMAIL_OAUTH_CLIENT_MISSING');

  const unresolved = resolveMailTransport(null, {
    securityConfig,
    gmailClientPath: missingClientPath,
  });
  assert.equal(unresolved.configured, false);
  assert.equal(unresolved.provider, 'gmail');
  assert.equal(unresolved.reason, 'GMAIL_OAUTH_CLIENT_MISSING');

  const configuredStatus = getMailConfigurationStatus({
    securityConfig,
    gmailClientPath: validClientPath,
  });
  assert.equal(configuredStatus.configured, true);
  assert.equal(configuredStatus.provider, 'gmail');
  assert.equal(configuredStatus.hasOAuthClientConfig, true);
  assert.equal(configuredStatus.hasGmailTokenKeyring, true);
});

test('SMTP transport is retained only when MAIL_TRANSPORT=smtp is explicitly set', (t) => {
  const securityConfig = createTestSecurityConfig();

  withEnvOverrides(t, {
    MAIL_TRANSPORT: 'smtp',
    SMTP_HOST: 'smtp.example.invalid',
    SMTP_PORT: '587',
    SMTP_FROM: 'noreply@example.invalid',
    SMTP_USER: 'smtp-user',
    SMTP_PASS: 'smtp-secret-placeholder',
  });

  const status = getMailConfigurationStatus({ securityConfig });
  assert.equal(status.configured, true);
  assert.equal(status.provider, 'smtp');
  assert.equal('pass' in status.transportConfig, false);
});

test('missing Gmail DB credentials retry safely without dead-lettering or scrubbing, while missing OAuth client fails closed', async (t) => {
  const securityConfig = createTestSecurityConfig();
  const missingClientPath = path.join(os.tmpdir(), `missing-${crypto.randomUUID()}.json`);
  const validClientPath = createTempOAuthClientFile(t, {
    installed: {
      client_id: 'test-client-id.apps.example.invalid',
      client_secret: 'test-client-secret-placeholder',
      redirect_uris: ['http://localhost'],
    },
  });

  withEnvOverrides(t, {
    MAIL_TRANSPORT: undefined,
    SMTP_HOST: 'smtp.example.invalid',
    SMTP_FROM: 'noreply@example.invalid',
  });

  const recipient = 'recipient@example.test';
  const encryptedPayload = encryptOutboxPayload(
    {
      emailType: 'email_verify',
      recipientEmail: recipient,
      payload: {
        verificationUrl: 'http://localhost:5173/verify-email?token=verify-secret-token-123456',
        displayName: 'Test User',
        expiresInHours: 24,
      },
    },
    securityConfig,
  );

  // 1. Missing DB sender credential row is temporary (retried, payload preserved)
  const dbMissingCred = createFakeOutboxDb({
    outboxRows: [
      {
        id: 1,
        email_type: 'email_verify',
        recipient_email: recipient,
        encrypted_payload: encryptedPayload,
        status: 'pending',
        attempt_count: 0,
        next_attempt_at: new Date(Date.now() - 1000),
        locked_at: null,
        claim_generation: 0,
        created_at: new Date(Date.now() - 2000),
      },
    ],
    credentialRow: null,
  });

  const { googleapisModule } = createMockGoogleapis();
  const summary = await runOutboxWorkerPass({
    dbOverride: dbMissingCred,
    securityConfig,
    gmailClientPath: validClientPath,
    googleapisModule,
    getGmailSenderCredentialsFn: () =>
      getGmailSenderCredentials({ dbOverride: dbMissingCred, securityConfig }),
  });

  assert.equal(summary.claimed, 1);
  assert.equal(summary.sent, 0);
  assert.equal(summary.retried, 1);
  assert.equal(summary.deadLettered, 0);
  assert.equal(summary.unconfigured, true);
  assert.equal(dbMissingCred._state.outbox[0].status, 'pending');
  assert.equal(dbMissingCred._state.outbox[0].attempt_count, 1);
  assert.equal(dbMissingCred._state.outbox[0].encrypted_payload, encryptedPayload);
  assert.ok(dbMissingCred._state.outbox[0].next_attempt_at.getTime() > Date.now());
  assert.match(dbMissingCred._state.outbox[0].last_error, /Gmail sender credentials are not configured/i);
  assert.doesNotMatch(dbMissingCred._state.outbox[0].last_error, /test-client-secret-placeholder/);

  // 2. Missing OAuth client config remains a configuration dead-letter without SMTP fallback
  const dbMissingClient = createFakeOutboxDb({
    outboxRows: [
      {
        id: 2,
        email_type: 'email_verify',
        recipient_email: recipient,
        encrypted_payload: encryptedPayload,
        status: 'pending',
        attempt_count: 0,
        next_attempt_at: new Date(Date.now() - 1000),
        locked_at: null,
        claim_generation: 0,
        created_at: new Date(Date.now() - 2000),
      },
    ],
  });

  const missingClientSummary = await runOutboxWorkerPass({
    dbOverride: dbMissingClient,
    securityConfig,
    gmailClientPath: missingClientPath,
    googleapisModule,
  });

  assert.equal(missingClientSummary.deadLettered, 1);
  assert.equal(missingClientSummary.unconfigured, true);
  assert.equal(dbMissingClient._state.outbox[0].status, 'dead_letter');
  assert.equal(dbMissingClient._state.outbox[0].encrypted_payload, '[SCRUBBED]');
});

test('successful mocked Gmail API delivery sends text and HTML email_verify content and marks outbox sent', async (t) => {
  const securityConfig = createTestSecurityConfig();
  const clientPath = createTempOAuthClientFile(t, {
    installed: {
      client_id: 'test-client-id.apps.example.invalid',
      client_secret: 'test-client-secret-placeholder',
      redirect_uris: ['http://localhost'],
    },
  });

  const senderEmail = 'sender@example.test';
  const recipientEmail = 'recipient@example.test';
  const refreshToken = `rt_${makeRandomSecret()}`;
  const verifyToken = 'opaque-verify-token-abcdef123456';
  const verificationUrl = `http://localhost:5173/verify-email?token=${verifyToken}`;

  const encryptedPayload = encryptOutboxPayload(
    {
      emailType: 'email_verify',
      recipientEmail,
      payload: {
        verificationUrl,
        displayName: 'Test User',
        expiresInHours: 24,
      },
    },
    securityConfig,
  );

  const db = createFakeOutboxDb({
    outboxRows: [
      {
        id: 10,
        email_type: 'email_verify',
        recipient_email: recipientEmail,
        encrypted_payload: encryptedPayload,
        status: 'pending',
        attempt_count: 0,
        next_attempt_at: new Date(Date.now() - 1000),
        locked_at: null,
        claim_generation: 0,
        created_at: new Date(Date.now() - 2000),
      },
    ],
  });

  await saveGmailSenderCredentials(
    { accountEmail: senderEmail, refreshToken },
    { dbOverride: db, securityConfig },
  );

  const { googleapisModule, captured } = createMockGoogleapis();

  const summary = await runOutboxWorkerPass({
    dbOverride: db,
    securityConfig,
    gmailClientPath: clientPath,
    googleapisModule,
    getGmailSenderCredentialsFn: () =>
      getGmailSenderCredentials({ dbOverride: db, securityConfig }),
  });

  assert.equal(summary.claimed, 1);
  assert.equal(summary.sent, 1);
  assert.equal(summary.retried, 0);
  assert.equal(summary.deadLettered, 0);
  assert.equal(summary.unconfigured, false);

  assert.equal(captured.oauthOptions.clientId, 'test-client-id.apps.example.invalid');
  assert.equal(captured.oauthOptions.clientSecret, 'test-client-secret-placeholder');
  assert.equal(captured.credentials.refresh_token, refreshToken);
  assert.equal(captured.gmailOptions.version, 'v1');
  assert.equal(captured.sendParams.userId, 'me');
  assert.equal(typeof captured.sendParams.requestBody.raw, 'string');

  const decodedMime = Buffer.from(captured.sendParams.requestBody.raw, 'base64url').toString('utf8');
  assert.match(decodedMime, new RegExp(`^From: SmartTask <${senderEmail}>`, 'm'));
  assert.match(decodedMime, new RegExp(`^To: ${recipientEmail}`, 'm'));
  assert.match(decodedMime, /^Subject: Verify your SmartTask email address/m);
  assert.match(decodedMime, /^Content-Type: multipart\/alternative; boundary="/m);
  assert.match(decodedMime, /Content-Type: text\/plain; charset="UTF-8"/);
  assert.match(decodedMime, /Content-Type: text\/html; charset="UTF-8"/);

  const boundaryMatch = /boundary="([^"]+)"/.exec(decodedMime);
  assert.ok(boundaryMatch, 'MIME multipart/alternative boundary must be present');
  const parts = decodedMime.split(`--${boundaryMatch[1]}`);
  const textPartB64 = parts[1].split('\r\n\r\n')[1].trim().replace(/\r\n/g, '');
  const htmlPartB64 = parts[2].split('\r\n\r\n')[1].trim().replace(/\r\n/g, '');
  const decodedText = Buffer.from(textPartB64, 'base64').toString('utf8');
  const decodedHtml = Buffer.from(htmlPartB64, 'base64').toString('utf8');

  assert.match(decodedText, /Hi Test User,/);
  assert.ok(decodedText.includes(verificationUrl));
  assert.match(decodedHtml, /<p>Hi Test User,<\/p>/);
  assert.ok(decodedHtml.includes(`<a href="${verificationUrl}">Verify Email Address</a>`));

  const outboxRow = db._state.outbox[0];
  assert.equal(outboxRow.status, 'sent');
  assert.ok(outboxRow.sent_at instanceof Date);
  assert.equal(outboxRow.locked_at, null);
  assert.equal(outboxRow.last_error, null);
  assert.equal(outboxRow.encrypted_payload, '[SCRUBBED]');
  assert.ok(outboxRow.scrubbed_at instanceof Date);
  assert.equal(outboxRow.claim_generation, 1);
});

test('transient Gmail API errors schedule retry with exponential backoff', async (t) => {
  const securityConfig = createTestSecurityConfig();
  const clientPath = createTempOAuthClientFile(t, {
    installed: {
      client_id: 'test-client-id.apps.example.invalid',
      client_secret: 'test-client-secret-placeholder',
    },
  });

  const senderEmail = 'sender@example.test';
  const recipientEmail = 'recipient@example.test';
  const encryptedToken = encryptGmailRefreshToken(
    { accountEmail: senderEmail, refreshToken: 'rt_transient_test_placeholder' },
    securityConfig,
  );
  const encryptedPayload = encryptOutboxPayload(
    {
      emailType: 'email_verify',
      recipientEmail,
      payload: {
        verificationUrl: 'http://localhost:5173/verify-email?token=verify-retry-token-123456',
        displayName: 'Retry User',
        expiresInHours: 24,
      },
    },
    securityConfig,
  );

  const db = createFakeOutboxDb({
    outboxRows: [
      {
        id: 20,
        email_type: 'email_verify',
        recipient_email: recipientEmail,
        encrypted_payload: encryptedPayload,
        status: 'pending',
        attempt_count: 0,
        next_attempt_at: new Date(Date.now() - 1000),
        locked_at: null,
        claim_generation: 0,
        created_at: new Date(Date.now() - 2000),
      },
    ],
    credentialRow: {
      id: 1,
      account_email: senderEmail,
      encrypted_refresh_token: encryptedToken.encryptedRefreshToken,
      key_version: encryptedToken.keyVersion,
    },
  });

  const { googleapisModule } = createMockGoogleapis({
    sendImpl: async () => {
      const err = new Error('Quota exceeded for Bearer ya29.secret-access-token');
      err.response = {
        status: 403,
        data: { error: { errors: [{ reason: 'userRateLimitExceeded' }] } },
      };
      throw err;
    },
  });

  const summary = await runOutboxWorkerPass({
    dbOverride: db,
    securityConfig,
    gmailClientPath: clientPath,
    googleapisModule,
    getGmailSenderCredentialsFn: () =>
      getGmailSenderCredentials({ dbOverride: db, securityConfig }),
  });

  assert.equal(summary.claimed, 1);
  assert.equal(summary.retried, 1);
  assert.equal(summary.deadLettered, 0);
  const row = db._state.outbox[0];
  assert.equal(row.status, 'pending');
  assert.equal(row.attempt_count, 1);
  assert.equal(row.encrypted_payload, encryptedPayload);
  assert.ok(row.next_attempt_at.getTime() > Date.now());
  assert.doesNotMatch(row.last_error, /ya29\.secret-access-token/);
});

test('permanent Gmail OAuth/API errors dead-letter immediately and never leak tokens or secrets', async (t) => {
  const securityConfig = createTestSecurityConfig();
  const clientPath = createTempOAuthClientFile(t, {
    installed: {
      client_id: 'test-client-id.apps.example.invalid',
      client_secret: 'test-client-secret-placeholder',
    },
  });

  const senderEmail = 'sender@example.test';
  const recipientEmail = 'recipient@example.test';
  const encryptedToken = encryptGmailRefreshToken(
    { accountEmail: senderEmail, refreshToken: 'rt_perm_test_placeholder' },
    securityConfig,
  );
  const encryptedPayload = encryptOutboxPayload(
    {
      emailType: 'email_verify',
      recipientEmail,
      payload: {
        verificationUrl: 'http://localhost:5173/verify-email?token=verify-perm-token-123456',
        displayName: 'Permanent Error User',
        expiresInHours: 24,
      },
    },
    securityConfig,
  );

  const db = createFakeOutboxDb({
    outboxRows: [
      {
        id: 30,
        email_type: 'email_verify',
        recipient_email: recipientEmail,
        encrypted_payload: encryptedPayload,
        status: 'pending',
        attempt_count: 0,
        next_attempt_at: new Date(Date.now() - 1000),
        locked_at: null,
        claim_generation: 0,
        created_at: new Date(Date.now() - 2000),
      },
    ],
    credentialRow: {
      id: 1,
      account_email: senderEmail,
      encrypted_refresh_token: encryptedToken.encryptedRefreshToken,
      key_version: encryptedToken.keyVersion,
    },
  });

  const { googleapisModule } = createMockGoogleapis({
    sendImpl: async () => {
      const err = new Error(
        'refresh_token=secret-rt-value&client_secret=super-secret-value https://accounts.google.com/o/oauth2/v2/auth?code=123',
      );
      err.response = {
        status: 400,
        data: { error: 'invalid_grant' },
      };
      throw err;
    },
  });

  const summary = await runOutboxWorkerPass({
    dbOverride: db,
    securityConfig,
    gmailClientPath: clientPath,
    googleapisModule,
    getGmailSenderCredentialsFn: () =>
      getGmailSenderCredentials({ dbOverride: db, securityConfig }),
  });

  assert.equal(summary.claimed, 1);
  assert.equal(summary.deadLettered, 1);
  assert.equal(summary.retried, 0);
  const row = db._state.outbox[0];
  assert.equal(row.status, 'dead_letter');
  assert.equal(row.attempt_count, 1);
  assert.equal(row.encrypted_payload, '[SCRUBBED]');
  assert.match(row.last_error, /invalid_grant/i);
  assert.doesNotMatch(row.last_error, /secret-rt-value/);
  assert.doesNotMatch(row.last_error, /super-secret-value/);
  assert.doesNotMatch(row.last_error, /accounts\.google\.com/);
});

test('transportOverride continues to work in processClaimedOutboxRow', async () => {
  const securityConfig = createTestSecurityConfig();
  const recipientEmail = 'override@example.test';
  const encryptedPayload = encryptOutboxPayload(
    {
      emailType: 'email_verify',
      recipientEmail,
      payload: {
        verificationUrl: 'http://localhost:5173/verify-email?token=override-token-123456',
        displayName: 'Override User',
        expiresInHours: 24,
      },
    },
    securityConfig,
  );

  const db = createFakeOutboxDb({
    outboxRows: [
      {
        id: 40,
        email_type: 'email_verify',
        recipient_email: recipientEmail,
        encrypted_payload: encryptedPayload,
        status: 'processing',
        attempt_count: 0,
        locked_at: new Date(),
        claim_generation: 1,
      },
    ],
  });

  const sentMessages = [];
  const res = await processClaimedOutboxRow(
    {
      id: 40,
      emailType: 'email_verify',
      recipientEmail,
      encryptedPayload,
      attemptCount: 0,
      claimGeneration: 1,
    },
    {
      dbOverride: db,
      securityConfig,
      transportOverride: {
        async sendMail(msg) {
          sentMessages.push(msg);
        },
      },
    },
  );

  assert.equal(res.outcome, 'sent');
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].to, recipientEmail);
  assert.equal(db._state.outbox[0].status, 'sent');
  assert.equal(db._state.outbox[0].encrypted_payload, '[SCRUBBED]');
});

test('buildGmailRawMessage rejects header injection attempts', () => {
  assert.throws(
    () =>
      buildGmailRawMessage({
        from: 'sender@example.test',
        to: 'recipient@example.test\r\nBcc: attacker@example.invalid',
        subject: 'Verify',
        text: 'Hello',
        html: '<p>Hello</p>',
      }),
    (err) => err.code === 'EMAIL_HEADER_INVALID' && err.permanent === true,
  );
});

test('GMAIL_OAUTH_CLIENT_JSON supports installed and web configs without a local file', async (t) => {
  const securityConfig = createTestSecurityConfig();
  const emptyLocalAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'st-gmail-empty-'));
  t.after(() => {
    fs.rmSync(emptyLocalAppData, { recursive: true, force: true });
  });

  const installedJson = JSON.stringify({
    installed: {
      client_id: 'env-installed-client.apps.example.invalid',
      client_secret: 'env-installed-secret-placeholder',
      redirect_uris: ['http://localhost'],
    },
  });

  withEnvOverrides(t, {
    LOCALAPPDATA: emptyLocalAppData,
    MAIL_TRANSPORT: undefined,
    GMAIL_OAUTH_CLIENT_JSON: installedJson,
  });

  const status = getMailConfigurationStatus({ securityConfig });
  assert.equal(status.configured, true);
  assert.equal(status.provider, 'gmail');
  assert.equal(status.hasOAuthClientConfig, true);

  const senderEmail = 'sender@example.test';
  const recipientEmail = 'cloud@example.test';
  const refreshToken = `rt_${makeRandomSecret()}`;
  const encryptedPayload = encryptOutboxPayload(
    {
      emailType: 'email_verify',
      recipientEmail,
      payload: {
        verificationUrl: 'https://smarttask.vercel.app/verify-email?token=cloud-verify-123456',
        displayName: 'Cloud User',
        expiresInHours: 24,
      },
    },
    securityConfig,
  );

  const db = createFakeOutboxDb({
    outboxRows: [
      {
        id: 100,
        email_type: 'email_verify',
        recipient_email: recipientEmail,
        encrypted_payload: encryptedPayload,
        status: 'pending',
        attempt_count: 0,
        next_attempt_at: new Date(Date.now() - 1000),
        locked_at: null,
        claim_generation: 0,
        created_at: new Date(Date.now() - 2000),
      },
    ],
  });

  await saveGmailSenderCredentials(
    { accountEmail: senderEmail, refreshToken },
    { dbOverride: db, securityConfig },
  );

  const { googleapisModule, captured } = createMockGoogleapis();
  const summary = await runOutboxWorkerPass({
    dbOverride: db,
    securityConfig,
    googleapisModule,
    getGmailSenderCredentialsFn: () =>
      getGmailSenderCredentials({ dbOverride: db, securityConfig }),
  });

  assert.equal(summary.sent, 1);
  assert.equal(summary.unconfigured, false);
  assert.equal(captured.oauthOptions.clientId, 'env-installed-client.apps.example.invalid');
  assert.equal(captured.oauthOptions.clientSecret, 'env-installed-secret-placeholder');

  const webConfig = readGmailOAuthClientConfig({
    clientConfigJson: JSON.stringify({
      web: {
        client_id: 'env-web-client.apps.example.invalid',
        client_secret: 'env-web-secret-placeholder',
        redirect_uris: ['https://smarttask.vercel.app/oauth2callback'],
      },
    }),
  });
  assert.deepEqual(webConfig, {
    ok: true,
    clientId: 'env-web-client.apps.example.invalid',
    clientSecret: 'env-web-secret-placeholder',
    redirectUri: 'https://smarttask.vercel.app/oauth2callback',
  });
});

test('malformed or incomplete GMAIL_OAUTH_CLIENT_JSON fails closed without disk fallback or secret leaks', async (t) => {
  const securityConfig = createTestSecurityConfig();
  const localAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'st-gmail-fallback-'));
  const diskDir = path.join(localAppData, 'SmartTask');
  fs.mkdirSync(diskDir, { recursive: true });
  fs.writeFileSync(
    path.join(diskDir, 'gmail-oauth-client.json'),
    JSON.stringify({
      installed: {
        client_id: 'disk-fallback-client.apps.example.invalid',
        client_secret: 'disk-fallback-secret-placeholder',
      },
    }),
    'utf8',
  );
  t.after(() => {
    fs.rmSync(localAppData, { recursive: true, force: true });
  });

  const canarySecret = 'do-not-leak-env-client-secret-999';
  const invalidPayloads = [
    `{"installed":{"client_secret":"${canarySecret}"`,
    '[]',
    JSON.stringify({ other: { client_id: 'id', client_secret: canarySecret } }),
    JSON.stringify({ installed: { client_id: 'only-id', client_secret: '' } }),
    JSON.stringify({ installed: { client_id: '', client_secret: canarySecret } }),
    JSON.stringify({
      installed: {
        client_id: 'id-ok',
        client_secret: canarySecret,
        redirect_uris: 'not-an-array',
      },
    }),
  ];

  for (const badJson of invalidPayloads) {
    withEnvOverrides(t, {
      LOCALAPPDATA: localAppData,
      MAIL_TRANSPORT: undefined,
      GMAIL_OAUTH_CLIENT_JSON: badJson,
    });

    const parsed = readGmailOAuthClientConfig();
    assert.equal(parsed.ok, false);
    assert.equal(parsed.code, 'GMAIL_OAUTH_CLIENT_INVALID');
    assert.equal(parsed.message.includes(canarySecret), false);
    assert.equal(parsed.message.includes(badJson), false);

    const status = getMailConfigurationStatus({ securityConfig });
    assert.equal(status.configured, false);
    assert.equal(status.reason, 'GMAIL_OAUTH_CLIENT_INVALID');
    assert.equal(status.message.includes(canarySecret), false);
  }

  // Verify outbox dead-letter error never exposes OAuth secrets when env JSON is invalid
  withEnvOverrides(t, {
    LOCALAPPDATA: localAppData,
    MAIL_TRANSPORT: undefined,
    GMAIL_OAUTH_CLIENT_JSON: `{"installed":{"client_id":"id","client_secret":"${canarySecret}"}}`,
  });
  // Make JSON malformed/incomplete while retaining the secret token inside input
  process.env.GMAIL_OAUTH_CLIENT_JSON = `{"installed":{"client_id":"","client_secret":"${canarySecret}"}}`;

  const recipientEmail = 'badenv@example.test';
  const encryptedPayload = encryptOutboxPayload(
    {
      emailType: 'email_verify',
      recipientEmail,
      payload: {
        verificationUrl: 'https://smarttask.vercel.app/verify-email?token=bad-env-token-123456',
        displayName: 'Bad Env',
        expiresInHours: 24,
      },
    },
    securityConfig,
  );
  const db = createFakeOutboxDb({
    outboxRows: [
      {
        id: 101,
        email_type: 'email_verify',
        recipient_email: recipientEmail,
        encrypted_payload: encryptedPayload,
        status: 'pending',
        attempt_count: 0,
        next_attempt_at: new Date(Date.now() - 1000),
        locked_at: null,
        claim_generation: 0,
        created_at: new Date(Date.now() - 2000),
      },
    ],
  });

  const summary = await runOutboxWorkerPass({ dbOverride: db, securityConfig });
  assert.equal(summary.deadLettered, 1);
  assert.equal(summary.unconfigured, true);
  assert.equal(db._state.outbox[0].status, 'dead_letter');
  assert.equal(db._state.outbox[0].last_error.includes(canarySecret), false);
  assert.equal(db._state.outbox[0].last_error.includes('disk-fallback'), false);
});

test('precedence order: explicit path > injected JSON > GMAIL_OAUTH_CLIENT_JSON > default local file, and SMTP works independently', (t) => {
  const securityConfig = createTestSecurityConfig();
  const explicitPath = createTempOAuthClientFile(t, {
    installed: {
      client_id: 'explicit-path-id',
      client_secret: 'explicit-path-secret',
    },
  });

  const localAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'st-gmail-default-'));
  const defaultDir = path.join(localAppData, 'SmartTask');
  fs.mkdirSync(defaultDir, { recursive: true });
  fs.writeFileSync(
    path.join(defaultDir, 'gmail-oauth-client.json'),
    JSON.stringify({
      installed: {
        client_id: 'default-file-id',
        client_secret: 'default-file-secret',
      },
    }),
    'utf8',
  );
  t.after(() => {
    fs.rmSync(localAppData, { recursive: true, force: true });
  });

  const envJson = JSON.stringify({
    installed: {
      client_id: 'env-json-id',
      client_secret: 'env-json-secret',
    },
  });
  const injectedJson = JSON.stringify({
    installed: {
      client_id: 'injected-json-id',
      client_secret: 'injected-json-secret',
    },
  });

  withEnvOverrides(t, {
    LOCALAPPDATA: localAppData,
    GMAIL_OAUTH_CLIENT_JSON: envJson,
    MAIL_TRANSPORT: undefined,
  });

  // 1. Explicit path beats injected and env JSON
  assert.equal(
    readGmailOAuthClientConfig({
      credentialsPath: explicitPath,
      clientConfigJson: injectedJson,
    }).clientId,
    'explicit-path-id',
  );

  // 2. Injected JSON beats env JSON and default file
  assert.equal(
    readGmailOAuthClientConfig({ clientConfigJson: injectedJson }).clientId,
    'injected-json-id',
  );

  // 3. Env JSON beats default file
  assert.equal(readGmailOAuthClientConfig().clientId, 'env-json-id');

  // 4. Empty or unset env var falls back to default local file
  process.env.GMAIL_OAUTH_CLIENT_JSON = '   ';
  assert.equal(readGmailOAuthClientConfig().clientId, 'default-file-id');
  delete process.env.GMAIL_OAUTH_CLIENT_JSON;
  assert.equal(readGmailOAuthClientConfig().clientId, 'default-file-id');

  // 5. Explicit SMTP transport works even when Gmail env JSON is invalid
  withEnvOverrides(t, {
    MAIL_TRANSPORT: 'smtp',
    GMAIL_OAUTH_CLIENT_JSON: 'not-valid-json',
    SMTP_HOST: 'smtp.example.invalid',
    SMTP_PORT: '587',
    SMTP_FROM: 'noreply@example.invalid',
    SMTP_USER: 'smtp-user',
    SMTP_PASS: 'smtp-secret-placeholder',
  });

  const smtpStatus = getMailConfigurationStatus({ securityConfig });
  assert.equal(smtpStatus.configured, true);
  assert.equal(smtpStatus.provider, 'smtp');
});
