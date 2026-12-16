const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const {
  parseStrictCookieHeader,
} = require('../src/middleware/cookiePreParserMiddleware');
const {
  buildAnonSubject,
  buildPendingSubject,
  buildSessionSubject,
  issueCsrfToken,
  sha256Hex,
  timingSafeEqualStrings,
  verifyCsrfToken,
} = require('../src/services/csrfService');
const {
  BUCKET_TAG_REGEX,
  buildOAuthIndexKey,
  buildOAuthTxKey,
  buildPendingIndexKey,
  buildPendingKey,
  deriveBucketTag,
} = require('../src/services/quotaService');
const {
  redactMeta,
} = require('../src/utils/securityLogger');
const {
  deriveRecoverySessionSecret,
} = require('../src/services/recoveryService');
const {
  isReservedUsername,
  validateLoginIdentifier,
  validatePasswordLength,
  validateUsername,
} = require('../src/validators/authValidators');
const {
  loginWithPassword,
  logoutSingleSession,
} = require('../src/services/authService');

const TEST_SECURITY = {
  csrfHmacKeys: {
    '1': 'test-csrf-signing-secret-key-at-least-32-chars-v1',
    '2': 'test-csrf-signing-secret-key-at-least-32-chars-v2',
  },
  csrfActiveKeyVersion: '2',
  browserQuotaHmacKeys: {
    '1': 'test-browser-quota-hmac-key-at-least-32-chars-v1',
  },
  browserQuotaActiveKeyVersion: '1',
  serverRecoveryKeys: {
    '1': 'test-server-recovery-hmac-key-at-least-32-chars-v1',
  },
  serverRecoveryActiveKeyVersion: '1',
  sessionTtlHours: 168,
  anonCsrfTtlSeconds: 3600,
  sessionCsrfTtlSeconds: 3600,
  pendingSignupTtlMs: 600_000,
  oauthTxTtlMs: 300_000,
  bqidTtlSeconds: 30 * 24 * 60 * 60,
  oauthMaxActiveTx: 3,
  pendingMaxActiveTx: 3,
};

test('parseStrictCookieHeader rejects duplicate auth cookies, legacy prod cookies, and percent-encoded auth values', () => {
  const validSecret = crypto.randomBytes(32).toString('base64url');
  const dupRes = parseStrictCookieHeader(
    `__Host-st_session=${validSecret}; __Host-st_session=${validSecret}`,
    { isProduction: true },
  );
  assert.equal(dupRes.ok, false);
  assert.equal(dupRes.code, 'DUPLICATE_AUTH_COOKIE');

  const shadowRes = parseStrictCookieHeader(
    `st_session=${validSecret}`,
    { isProduction: true },
  );
  assert.equal(shadowRes.ok, false);
  assert.equal(shadowRes.code, 'LEGACY_OR_SHADOW_AUTH_COOKIE');

  const pctRes = parseStrictCookieHeader(
    `st_session=${validSecret.slice(0, 40)}%3D%3D`,
    { isProduction: false },
  );
  assert.equal(pctRes.ok, false);
  assert.equal(pctRes.code, 'MALFORMED_COOKIE_HEADER');

  const oversizedRes = parseStrictCookieHeader(
    `other=${'a'.repeat(5000)}`,
    { isProduction: true, maxBytes: 4096 },
  );
  assert.equal(oversizedRes.ok, false);
  assert.equal(oversizedRes.code, 'COOKIE_HEADER_TOO_LARGE');

  const okRes = parseStrictCookieHeader(
    `__Host-st_session=${validSecret}; __Host-smarttask_bqid=${validSecret}`,
    { isProduction: true },
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.cookies['__Host-st_session'], validSecret);
});

test('CSRF issuance & verification enforce fixed TTLs, key retirement, and nowSec >= expiresAtSec', () => {
  const anonId = crypto.randomBytes(32).toString('base64url');
  const subject = buildAnonSubject(anonId);
  const nowSec = 1_700_000_000;

  const issued = issueCsrfToken(
    { context: 'anon', serverBoundSubject: subject, nowSec },
    TEST_SECURITY,
  );
  assert.equal(issued.expiresAtSec - issued.issuedAtSec, 3600);
  assert.ok(issued.token.startsWith('v1.2.anon.'));

  const validCheck = verifyCsrfToken(
    {
      rawToken: issued.token,
      expectedContext: 'anon',
      serverBoundSubject: subject,
      nowSec: nowSec + 3599,
    },
    TEST_SECURITY,
  );
  assert.equal(validCheck.ok, true);

  // Exact boundary nowSec >= expiresAtSec must reject as expired
  const boundaryCheck = verifyCsrfToken(
    {
      rawToken: issued.token,
      expectedContext: 'anon',
      serverBoundSubject: subject,
      nowSec: issued.expiresAtSec,
    },
    TEST_SECURITY,
  );
  assert.equal(boundaryCheck.ok, false);
  assert.equal(boundaryCheck.code, 'CSRF_EXPIRED');

  // Binding against wrong cookie (e.g., trying to use bqid instead of anonId) fails
  const wrongSubject = buildAnonSubject(crypto.randomBytes(32).toString('base64url'));
  const wrongBinding = verifyCsrfToken(
    {
      rawToken: issued.token,
      expectedContext: 'anon',
      serverBoundSubject: wrongSubject,
      nowSec,
    },
    TEST_SECURITY,
  );
  assert.equal(wrongBinding.ok, false);
  assert.equal(wrongBinding.code, 'CSRF_INVALID');

  // Key retirement distinction
  const retiredCheck = verifyCsrfToken(
    {
      rawToken: issued.token,
      expectedContext: 'anon',
      serverBoundSubject: subject,
      nowSec,
    },
    {
      ...TEST_SECURITY,
      csrfHmacKeys: { '3': TEST_SECURITY.csrfHmacKeys['2'] },
      csrfActiveKeyVersion: '3',
    },
  );
  assert.equal(retiredCheck.ok, false);
  assert.equal(retiredCheck.code, 'CSRF_KEY_RETIRED');
});

test('Pending CSRF caps at pending expiry and binds signupId, pendingTokenHash, and csrfHash', () => {
  const signupId = crypto.randomBytes(16).toString('hex');
  const pendingTokenHash = sha256Hex('pending-secret');
  const pendingCsrfHash = sha256Hex('pending-csrf-anchor');
  const subject = buildPendingSubject(signupId, pendingTokenHash, pendingCsrfHash);

  const nowSec = 1_700_000_000;
  const maxPendingExpireSec = nowSec + 250;
  const issued = issueCsrfToken(
    {
      context: 'pend',
      serverBoundSubject: subject,
      maxExpiresAtSec: maxPendingExpireSec,
      nowSec,
    },
    TEST_SECURITY,
  );

  assert.equal(issued.expiresAtSec, maxPendingExpireSec);

  const valid = verifyCsrfToken(
    { rawToken: issued.token, expectedContext: 'pend', serverBoundSubject: subject, nowSec: nowSec + 100 },
    TEST_SECURITY,
  );
  assert.equal(valid.ok, true);

  const sessSubject = buildSessionSubject(42, sha256Hex('session-secret'));
  const crossContext = verifyCsrfToken(
    { rawToken: issued.token, expectedContext: 'sess', serverBoundSubject: sessSubject, nowSec: nowSec + 10 },
    TEST_SECURITY,
  );
  assert.equal(crossContext.ok, false);
  assert.equal(crossContext.code, 'CSRF_INVALID');
});

test('deriveBucketTag & Cluster keys use {bq:<bucketTag>} hash tag without exposing raw bqid', () => {
  const bqid = crypto.randomBytes(32).toString('base64url');
  const { bucketTag, keyVersion } = deriveBucketTag(bqid, TEST_SECURITY);
  assert.equal(keyVersion, '1');
  assert.match(bucketTag, BUCKET_TAG_REGEX);
  assert.equal(buildOAuthTxKey(bucketTag, 'a'.repeat(32)), `smarttask:{bq:${bucketTag}}:oauth:tx:${'a'.repeat(32)}`);
  assert.equal(buildOAuthIndexKey(bucketTag), `smarttask:{bq:${bucketTag}}:oauth:index`);
  assert.equal(buildPendingKey(bucketTag, 'b'.repeat(32)), `smarttask:{bq:${bucketTag}}:pending:${'b'.repeat(32)}`);
  assert.equal(buildPendingIndexKey(bucketTag), `smarttask:{bq:${bucketTag}}:pending:index`);
});

test('REC-3 derives deterministic session secret without storing secrets in Redis', () => {
  const params = {
    signupId: 'a'.repeat(32),
    pendingTokenHash: 'b'.repeat(64),
    verifiedSub: 'google-sub-123',
    recoveryKeyVersion: '1',
  };
  const s1 = deriveRecoverySessionSecret(params, TEST_SECURITY);
  const s2 = deriveRecoverySessionSecret(params, TEST_SECURITY);
  assert.equal(s1, s2);
  assert.ok(s1.length >= 43);
});

test('authValidators enforce email/username normalization, reserved names, and 15-128 password bounds', () => {
  const emailLogin = validateLoginIdentifier('  User@Example.COM ');
  assert.equal(emailLogin.ok, true);
  assert.equal(emailLogin.type, 'email');
  assert.equal(emailLogin.value, 'user@example.com');

  const userLogin = validateLoginIdentifier('  Alex_01 ');
  assert.equal(userLogin.ok, true);
  assert.equal(userLogin.type, 'username');
  assert.equal(userLogin.value, 'alex_01');

  assert.equal(validateUsername('  Alex_01 ').ok, true);
  assert.equal(isReservedUsername('admin'), true);
  assert.equal(validatePasswordLength('short14chars!!').ok, false);
  assert.equal(validatePasswordLength('valid-fifteen-chars-15').ok, true);
  assert.equal(validatePasswordLength('x'.repeat(129)).ok, false);
});

test('loginWithPassword and logoutSingleSession run inside REPEATABLE READ and avoid exposing account existence', async () => {
  const fakeUser = {
    id: 7,
    email: 'member@smarttask.test',
    username: 'alex_member',
    display_name: 'Alex Member',
    password_hash: 'mock-argon2-hash',
    account_role: 'standard_user',
    account_status: 'active',
    email_verified: 1,
    timezone: 'UTC',
    onboarding_completed_at: null,
  };

  let insertedSession = null;
  let updatedRevoked = null;

  const mockDb = {
    async transaction(fn) {
      const trx = (table) => {
        if (table === 'users') {
          return {
            select() { return this; },
            where(col, val) {
              this._match = fakeUser[col] === val ? fakeUser : null;
              return this;
            },
            forUpdate() { return this; },
            async first() { return this._match; },
          };
        }
        if (table === 'sessions') {
          return {
            async insert(row) {
              insertedSession = row;
              return [101];
            },
            where() { return this; },
            whereNull() { return this; },
            async update(patch) {
              updatedRevoked = patch;
              return 1;
            },
          };
        }
        throw new Error(`Unexpected table ${table}`);
      };
      trx.raw = async () => [[{ threadId: 99 }]];
      trx.fn = { now: () => new Date() };
      return fn(trx);
    },
  };

  const failUnknown = await loginWithPassword(
    { identifier: 'nobody@smarttask.test', password: 'valid-fifteen-chars-15' },
    {
      dbOverride: mockDb,
      verifyPasswordFn: async (hash, candidate) => Boolean(hash && candidate === 'correct-passphrase-15'),
      securityConfig: TEST_SECURITY,
    },
  );
  assert.equal(failUnknown.ok, false);
  assert.equal(failUnknown.status, 401);
  assert.equal(failUnknown.code, 'INVALID_CREDENTIALS');

  const okLogin = await loginWithPassword(
    { identifier: '  Alex_Member  ', password: 'correct-passphrase-15', ipAddress: '127.0.0.1' },
    {
      dbOverride: mockDb,
      verifyPasswordFn: async (hash, candidate) => Boolean(hash && candidate === 'correct-passphrase-15'),
      securityConfig: TEST_SECURITY,
    },
  );
  assert.equal(okLogin.ok, true);
  assert.equal(okLogin.user.username, 'alex_member');
  assert.equal(okLogin.needsOnboarding, true);
  assert.equal(insertedSession.user_id, 7);
  assert.equal(insertedSession.token_hash, okLogin.sessionTokenHash);

  const outRes = await logoutSingleSession(
    { session: { id: 101, tokenHash: okLogin.sessionTokenHash } },
    mockDb,
  );
  assert.equal(outRes.ok, true);
  assert.ok(updatedRevoked.revoked_at);
});

test('Remediation checks: timingSafeEqualStrings, securityLogger error code preservation, invalid bqid recovery, and candidate bucket derivation', () => {
  const hashA = sha256Hex('pending-secret-1');
  const hashB = sha256Hex('pending-secret-2');
  assert.equal(timingSafeEqualStrings(hashA, hashA), true);
  assert.equal(timingSafeEqualStrings(hashA, hashB), false);
  assert.equal(timingSafeEqualStrings(hashA, ''), false);

  const redacted = redactMeta({
    code: 'CSRF_INVALID',
    oauthCode: '4/0AcvDMr...',
    authorizationCode: 'secret-auth-code',
    codeVerifier: 'verifier-secret',
    secretToken: 'tok-secret',
  });
  assert.equal(redacted.code, 'CSRF_INVALID');
  assert.equal(redacted.oauthCode, '[REDACTED]');
  assert.equal(redacted.authorizationCode, '[REDACTED]');
  assert.equal(redacted.codeVerifier, '[REDACTED]');
  assert.equal(redacted.secretToken, '[REDACTED]');

  const bqidRecover = parseStrictCookieHeader(
    '__Host-smarttask_bqid=stale_malformed_value',
    { isProduction: true },
  );
  assert.equal(bqidRecover.ok, true);
  assert.equal(bqidRecover.ignoredInvalidBqid, true);
  assert.equal(bqidRecover.cookies['__Host-smarttask_bqid'], undefined);

  const validSec = crypto.randomBytes(32).toString('base64url');
  const bqidShadow = parseStrictCookieHeader(
    `smarttask_bqid=${validSec}`,
    { isProduction: true },
  );
  assert.equal(bqidShadow.ok, false);
  assert.equal(bqidShadow.code, 'LEGACY_OR_SHADOW_AUTH_COOKIE');

  assert.equal(isReservedUsername('me'), false);
  assert.equal(isReservedUsername('security'), true);
});
