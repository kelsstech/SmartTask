const test = require('node:test');
const assert = require('node:assert/strict');

const { sha256Hex } = require('../src/services/csrfService');
const { resolveActiveSession } = require('../src/middleware/authMiddleware');
const {
  registerLocalAccount,
  verifyEmailTokenAndActivate,
  resendVerificationEmail,
} = require('../src/services/authService');
const {
  encryptOutboxPayload,
  decryptOutboxPayload,
  claimOutboxBatch,
  processClaimedOutboxRow,
} = require('../src/services/outboxService');

const TEST_SECURITY = {
  csrfHmacKeys: { '1': 'test-csrf-signing-secret-key-at-least-32-chars-v1' },
  csrfActiveKeyVersion: '1',
  browserQuotaHmacKeys: { '1': 'test-browser-quota-hmac-key-at-least-32-chars-v1' },
  browserQuotaActiveKeyVersion: '1',
  serverRecoveryKeys: { '1': 'test-server-recovery-hmac-key-at-least-32-chars-v1' },
  serverRecoveryActiveKeyVersion: '1',
  outboxEncryptionKeys: { '1': 'test-outbox-encryption-secret-key-at-least-32-v1' },
  outboxActiveKeyVersion: '1',
  sessionTtlHours: 168,
};

function createInMemoryAuthDb() {
  const state = {
    users: [],
    auth_tokens: [],
    email_outbox: [],
    solo_workspaces: [],
    sessions: [],
    seq: { users: 1, auth_tokens: 1, email_outbox: 1, solo_workspaces: 1, sessions: 1 },
  };

  function matchFilters(row, whereObj, whereNotObj, whereNullCols, whereNotNullCols) {
    for (const [k, v] of Object.entries(whereObj || {})) {
      if (row[k] !== v) return false;
    }
    for (const [k, v] of Object.entries(whereNotObj || {})) {
      if (row[k] === v) return false;
    }
    for (const col of whereNullCols || []) {
      if (row[col] !== null && row[col] !== undefined) return false;
    }
    for (const col of whereNotNullCols || []) {
      if (row[col] === null || row[col] === undefined) return false;
    }
    return true;
  }

  function makeTableQuery(table) {
    const q = {
      _where: {},
      _whereNot: {},
      _whereNull: [],
      _whereNotNull: [],
      _limit: null,
      _joins: [],
      select() { return this; },
      where(cond, val) {
        if (typeof cond === 'string') {
          this._where[cond] = val;
        } else if (typeof cond === 'function') {
          this._customFn = cond;
        } else if (cond && typeof cond === 'object') {
          Object.assign(this._where, cond);
        }
        return this;
      },
      andWhere(col, op, val) {
        if (op === '<=') this._lte = { col, val };
        return this;
      },
      whereNot(cond) {
        Object.assign(this._whereNot, cond);
        return this;
      },
      whereNull(col) {
        this._whereNull.push(col);
        return this;
      },
      whereNotNull(col) {
        this._whereNotNull.push(col);
        return this;
      },
      forUpdate() { return this; },
      skipLocked() { return this; },
      orderBy() { return this; },
      limit(n) { this._limit = n; return this; },
      innerJoin(other) { this._joins.push(other); return this; },
      _filterRows() {
        return state[table].filter((r) => {
          if (table === 'email_outbox' && q._customFn) {
            return (
              (r.status === 'pending' && new Date(r.next_attempt_at).getTime() <= Date.now()) ||
              (r.status === 'processing' && r.locked_at !== null)
            );
          }
          return matchFilters(r, q._where, q._whereNot, q._whereNull, q._whereNotNull);
        });
      },
      async first() {
        if (table === 'sessions as s') {
          const s = state.sessions.find((row) => row.token_hash === q._where['s.token_hash']);
          if (!s) return null;
          const u = state.users.find((usr) => usr.id === s.user_id);
          if (!u) return null;
          return {
            session_id: s.id,
            session_token_hash: s.token_hash,
            session_expires_at: s.expires_at,
            session_revoked_at: s.revoked_at,
            id: u.id,
            email: u.email,
            username: u.username,
            display_name: u.display_name,
            account_role: u.account_role,
            account_status: u.account_status,
            email_verified: u.email_verified,
            timezone: u.timezone,
            onboarding_completed_at: u.onboarding_completed_at,
          };
        }
        const rows = this._filterRows();
        return rows[0] || null;
      },
      then(resolve, reject) {
        try {
          const rows = this._filterRows();
          resolve(typeof q._limit === 'number' ? rows.slice(0, q._limit) : rows);
        } catch (err) {
          reject(err);
        }
      },
      async insert(row) {
        const id = state.seq[table]++;
        const record = {
          id,
          created_at: new Date(),
          next_attempt_at: new Date(),
          locked_at: null,
          claim_generation: 0,
          attempt_count: 0,
          ...row,
        };
        state[table].push(record);
        return [id];
      },
      async update(patch) {
        const rows = this._filterRows();
        for (const r of rows) {
          Object.assign(r, patch);
        }
        return rows.length;
      },
    };
    return q;
  }

  const db = (table) => makeTableQuery(table);
  db.fn = { now: () => new Date() };
  db.transaction = async (fn) => {
    const trx = (table) => makeTableQuery(table);
    trx.raw = async () => [[{ threadId: 1 }]];
    trx.fn = { now: () => new Date() };
    return fn(trx);
  };

  return { db, state };
}

test('Registration validation rejects invalid email, invalid username, reserved username, and invalid password lengths', async () => {
  const { db, state } = createInMemoryAuthDb();
  const opts = {
    dbOverride: db,
    hashPasswordFn: async (pw) => `argon2:$${pw.length}`,
    securityConfig: TEST_SECURITY,
  };

  const badEmail = await registerLocalAccount(
    { fullName: 'Alex Rivera', username: 'alex_r', email: 'not-an-email', password: 'valid-password-15' },
    opts,
  );
  assert.equal(badEmail.ok, false);
  assert.equal(badEmail.status, 422);

  const badUser = await registerLocalAccount(
    { fullName: 'Alex Rivera', username: '1bad', email: 'alex@example.com', password: 'valid-password-15' },
    opts,
  );
  assert.equal(badUser.ok, false);
  assert.equal(badUser.status, 422);
  assert.equal(badUser.code, 'INVALID_USERNAME_FORMAT');

  const reservedUser = await registerLocalAccount(
    { fullName: 'Alex Rivera', username: 'admin', email: 'alex@example.com', password: 'valid-password-15' },
    opts,
  );
  assert.equal(reservedUser.ok, false);
  assert.equal(reservedUser.status, 409);
  assert.equal(reservedUser.code, 'USERNAME_TAKEN');

  const shortPw = await registerLocalAccount(
    { fullName: 'Alex Rivera', username: 'alex_r', email: 'alex@example.com', password: 'short-14-chars' },
    opts,
  );
  assert.equal(shortPw.ok, false);
  assert.equal(shortPw.status, 422);

  const longPw = await registerLocalAccount(
    { fullName: 'Alex Rivera', username: 'alex_r', email: 'alex@example.com', password: 'x'.repeat(129) },
    opts,
  );
  assert.equal(longPw.ok, false);
  assert.equal(longPw.status, 422);
  assert.equal(state.users.length, 0);
});

test('Registration -> Outbox encryption -> Activation -> Single Solo Workspace -> /me session & duplicate/expired/reused guards', async () => {
  const { db, state } = createInMemoryAuthDb();
  const hashFn = async (pw) => `mock-argon2id:${sha256Hex(pw)}`;

  const reg = await registerLocalAccount(
    {
      fullName: 'Alex Rivera',
      username: 'Alex_Rivera',
      email: 'ALEX@Example.com',
      password: 'strong-passphrase-15',
      frontendOrigin: 'http://localhost:5173',
    },
    { dbOverride: db, hashPasswordFn: hashFn, securityConfig: TEST_SECURITY },
  );
  assert.equal(reg.ok, true);
  assert.equal(reg.status, 201);
  assert.equal(state.users.length, 1);
  assert.equal(state.users[0].account_status, 'pending_verification');
  assert.equal(state.users[0].email_verified, 0);
  assert.equal(state.users[0].username, 'alex_rivera');
  assert.equal(state.solo_workspaces.length, 0);
  assert.equal(state.sessions.length, 0);

  // Duplicate email suppresses creation with non-enumerating 202
  const dupEmail = await registerLocalAccount(
    {
      fullName: 'Other Name',
      username: 'other_user',
      email: 'alex@example.com',
      password: 'strong-passphrase-15',
    },
    { dbOverride: db, hashPasswordFn: hashFn, securityConfig: TEST_SECURITY },
  );
  assert.equal(dupEmail.ok, true);
  assert.equal(dupEmail.status, 202);
  assert.equal(state.users.length, 1);

  // Duplicate username rejects cleanly
  const dupUser = await registerLocalAccount(
    {
      fullName: 'Other Name',
      username: 'alex_rivera',
      email: 'different@example.com',
      password: 'strong-passphrase-15',
    },
    { dbOverride: db, hashPasswordFn: hashFn, securityConfig: TEST_SECURITY },
  );
  assert.equal(dupUser.ok, false);
  assert.equal(dupUser.status, 409);
  assert.equal(dupUser.code, 'USERNAME_TAKEN');

  // Outbox stores encrypted payload only; decrypt succeeds only with matching AAD
  const outboxRow = state.email_outbox[0];
  assert.ok(!outboxRow.encrypted_payload.includes('verify-email?token='));
  const decrypted = decryptOutboxPayload(
    {
      emailType: outboxRow.email_type,
      recipientEmail: outboxRow.recipient_email,
      storedPayload: outboxRow.encrypted_payload,
    },
    TEST_SECURITY,
  );
  const rawToken = decodeURIComponent(new URL(decrypted.verificationUrl).searchParams.get('token'));
  assert.notEqual(rawToken, state.auth_tokens[0].token_hash);
  assert.equal(sha256Hex(rawToken), state.auth_tokens[0].token_hash);

  // AAD mismatch rejects tampering
  assert.throws(() =>
    decryptOutboxPayload(
      {
        emailType: outboxRow.email_type,
        recipientEmail: 'attacker@example.com',
        storedPayload: outboxRow.encrypted_payload,
      },
      TEST_SECURITY,
    ),
  );

  // Invalid verification token rejects cleanly
  const badVerify = await verifyEmailTokenAndActivate(
    { token: 'invalid-token-does-not-exist-anywhere-32chars' },
    { dbOverride: db, securityConfig: TEST_SECURITY },
  );
  assert.equal(badVerify.ok, false);
  assert.equal(badVerify.status, 400);

  // Valid token activates account, provisions 1 Solo Workspace, and establishes verifiable session
  const activated = await verifyEmailTokenAndActivate(
    { token: rawToken, ipAddress: '127.0.0.1' },
    { dbOverride: db, securityConfig: TEST_SECURITY },
  );
  assert.equal(activated.ok, true);
  assert.equal(activated.user.accountStatus, 'active');
  assert.equal(activated.user.emailVerified, true);
  assert.equal(state.solo_workspaces.length, 1);
  assert.equal(state.solo_workspaces[0].owner_user_id, activated.user.id);
  assert.equal(state.sessions.length, 1);

  const meCheck = await resolveActiveSession(
    { cookies: { st_session: activated.sessionSecret } },
    db,
  );
  assert.equal(meCheck.status, 'active');
  assert.equal(meCheck.user.id, activated.user.id);

  // Reused verification token is rejected as 410 without creating second workspace or session
  const reused = await verifyEmailTokenAndActivate(
    { token: rawToken },
    { dbOverride: db, securityConfig: TEST_SECURITY },
  );
  assert.equal(reused.ok, false);
  assert.equal(reused.status, 410);
  assert.equal(reused.code, 'VERIFICATION_TOKEN_USED');
  assert.equal(state.solo_workspaces.length, 1);
  assert.equal(state.sessions.length, 1);
});

test('Expired token rejection & resend invalidation flow', async () => {
  const { db, state } = createInMemoryAuthDb();
  const hashFn = async (pw) => `mock-argon2id:${sha256Hex(pw)}`;

  await registerLocalAccount(
    {
      fullName: 'Pending User',
      username: 'pending_user',
      email: 'pending@example.com',
      password: 'strong-passphrase-15',
    },
    { dbOverride: db, hashPasswordFn: hashFn, securityConfig: TEST_SECURITY },
  );

  const decryptedFirst = decryptOutboxPayload(
    {
      emailType: 'email_verify',
      recipientEmail: 'pending@example.com',
      storedPayload: state.email_outbox[0].encrypted_payload,
    },
    TEST_SECURITY,
  );
  const firstToken = decodeURIComponent(new URL(decryptedFirst.verificationUrl).searchParams.get('token'));

  // Simulate expired token
  state.auth_tokens[0].expires_at = new Date(Date.now() - 10_000);
  const expiredRes = await verifyEmailTokenAndActivate(
    { token: firstToken },
    { dbOverride: db, securityConfig: TEST_SECURITY },
  );
  assert.equal(expiredRes.ok, false);
  assert.equal(expiredRes.status, 410);
  assert.equal(expiredRes.code, 'VERIFICATION_TOKEN_EXPIRED');

  // Resend invalidates prior token and queues a new encrypted outbox entry
  const resendRes = await resendVerificationEmail(
    { email: 'pending@example.com' },
    { dbOverride: db, securityConfig: TEST_SECURITY },
  );
  assert.equal(resendRes.ok, true);
  assert.ok(state.auth_tokens[0].invalidated_at !== null);
  assert.equal(state.auth_tokens.length, 2);
  assert.equal(state.email_outbox.length, 2);
});

test('Outbox worker handles retry backoff, dead-letter, payload scrubbing, and stale claim_generation protection', async () => {
  const { db, state } = createInMemoryAuthDb();
  const payload = encryptOutboxPayload(
    {
      emailType: 'email_verify',
      recipientEmail: 'worker@example.com',
      payload: {
        verificationUrl: 'http://localhost:5173/verify-email?token=abc',
        displayName: 'Worker Test',
        expiresInHours: 24,
      },
    },
    TEST_SECURITY,
  );
  await db('email_outbox').insert({
    email_type: 'email_verify',
    recipient_email: 'worker@example.com',
    encrypted_payload: payload,
    status: 'pending',
    attempt_count: 0,
    next_attempt_at: new Date(Date.now() - 1000),
    locked_at: null,
    claim_generation: 0,
  });

  const claimed = await claimOutboxBatch({ limit: 5 }, db);
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].claimGeneration, 1);

  // Stale worker with generation 1 cannot overwrite after generation advances to 2
  state.email_outbox[0].claim_generation = 2;
  const staleRes = await processClaimedOutboxRow(claimed[0], {
    transportOverride: { async sendMail() { return { messageId: 'm-1' }; } },
    dbOverride: db,
    securityConfig: TEST_SECURITY,
  });
  assert.equal(staleRes.outcome, 'stale_ignored');
  assert.notEqual(state.email_outbox[0].status, 'sent');

  // Reclaim under current generation 2 and fail once -> retried with backoff (payload preserved)
  const retryRow = { ...claimed[0], claimGeneration: 2 };
  const retryRes = await processClaimedOutboxRow(retryRow, {
    transportOverride: { async sendMail() { throw new Error('SMTP timeout'); } },
    maxAttempts: 2,
    baseBackoffMs: 5000,
    dbOverride: db,
    securityConfig: TEST_SECURITY,
  });
  assert.equal(retryRes.outcome, 'retried');
  assert.equal(state.email_outbox[0].status, 'pending');
  assert.equal(state.email_outbox[0].attempt_count, 1);
  assert.notEqual(state.email_outbox[0].encrypted_payload, '[SCRUBBED]');

  // Permanent failure / max attempts -> dead_letter & scrubbed
  const deadRow = { ...retryRow, attemptCount: 1 };
  state.email_outbox[0].status = 'processing';
  const deadRes = await processClaimedOutboxRow(deadRow, {
    transportOverride: { async sendMail() { throw new Error('SMTP hard reject'); } },
    maxAttempts: 2,
    dbOverride: db,
    securityConfig: TEST_SECURITY,
  });
  assert.equal(deadRes.outcome, 'dead_lettered');
  assert.equal(state.email_outbox[0].status, 'dead_letter');
  assert.equal(state.email_outbox[0].encrypted_payload, '[SCRUBBED]');
  assert.ok(state.email_outbox[0].scrubbed_at !== null);

  // Second outbox row sends cleanly and scrubs after transport confirmation
  const id2 = await db('email_outbox').insert({
    email_type: 'email_verify',
    recipient_email: 'ok@example.com',
    encrypted_payload: encryptOutboxPayload(
      {
        emailType: 'email_verify',
        recipientEmail: 'ok@example.com',
        payload: { verificationUrl: 'http://localhost:5173/verify-email?token=xyz', displayName: 'Ok', expiresInHours: 24 },
      },
      TEST_SECURITY,
    ),
    status: 'pending',
    next_attempt_at: new Date(Date.now() - 1000),
    claim_generation: 0,
  });
  assert.ok(id2[0]);
  const batch2 = await claimOutboxBatch({ limit: 5 }, db);
  assert.equal(batch2.length, 1);
  const okRes = await processClaimedOutboxRow(batch2[0], {
    transportOverride: { async sendMail() { return { accepted: ['ok@example.com'] }; } },
    dbOverride: db,
    securityConfig: TEST_SECURITY,
  });
  assert.equal(okRes.outcome, 'sent');
  assert.equal(state.email_outbox[1].status, 'sent');
  assert.equal(state.email_outbox[1].encrypted_payload, '[SCRUBBED]');
  assert.ok(state.email_outbox[1].sent_at !== null);
  assert.ok(state.email_outbox[1].scrubbed_at !== null);
});
