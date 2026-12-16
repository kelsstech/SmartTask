const crypto = require('node:crypto');
const { env } = require('../config/env');
const { getDb, withRepeatableReadTransaction } = require('../database/knex');
const { verifyPassword, hashPassword } = require('./passwordService');
const { sha256Hex } = require('./csrfService');
const { toPublicUser } = require('../middleware/authMiddleware');
const { deriveRecoverySessionSecret } = require('./recoveryService');
const { encryptOutboxPayload } = require('./outboxService');
const {
  isReservedUsername,
  validateDisplayName,
  validateEmail,
  validateLoginIdentifier,
  validatePasswordLength,
  validateUsername,
} = require('../validators/authValidators');

const EMAIL_VERIFY_TTL_HOURS = 24;

function generateOpaqueSecret(byteCount = 32) {
  return crypto.randomBytes(byteCount).toString('base64url');
}

function generateHexId(byteCount = 16) {
  return crypto.randomBytes(byteCount).toString('hex');
}

function computeSessionExpiresAtDate(securityConfig = env.security) {
  return new Date(Date.now() + securityConfig.sessionTtlHours * 3600 * 1000);
}

async function loginWithPassword(
  { identifier, password, ipAddress = null, userAgent = null },
  {
    dbOverride = null,
    verifyPasswordFn = verifyPassword,
    securityConfig = env.security,
  } = {},
) {
  const idResult = validateLoginIdentifier(identifier);
  if (!idResult.ok || typeof password !== 'string' || password.length === 0) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Please enter a valid email address or username and password.',
    };
  }

  const meetsPolicyLength = password.length >= 15 && password.length <= 128;

  return withRepeatableReadTransaction(async (trx) => {
    const column = idResult.type === 'email' ? 'email' : 'username';
    const userRow = await trx('users')
      .select('*')
      .where(column, idResult.value)
      .forUpdate()
      .first();

    const passwordMatches = meetsPolicyLength
      ? await verifyPasswordFn(userRow?.password_hash || null, password)
      : await (async () => {
          await verifyPasswordFn(null, '');
          return false;
        })();

    if (!userRow || !passwordMatches) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email/username or password.',
      };
    }

    if (!userRow.email_verified || userRow.account_status === 'pending_verification') {
      return {
        ok: false,
        status: 403,
        code: 'EMAIL_NOT_VERIFIED',
        message: 'Verify your email address before signing in.',
      };
    }

    if (userRow.account_status !== 'active') {
      return {
        ok: false,
        status: 403,
        code: 'ACCOUNT_UNAVAILABLE',
        message: 'This account is currently unavailable. Contact support if needed.',
      };
    }

    const sessionSecret = generateOpaqueSecret(32);
    const tokenHash = sha256Hex(sessionSecret);
    const expiresAt = computeSessionExpiresAtDate(securityConfig);

    const [insertedSessionId] = await trx('sessions').insert({
      user_id: userRow.id,
      token_hash: tokenHash,
      ip_address: ipAddress ? String(ipAddress).slice(0, 45) : null,
      user_agent: userAgent ? String(userAgent).slice(0, 512) : null,
      expires_at: expiresAt,
      revoked_at: null,
    });

    return {
      ok: true,
      user: toPublicUser(userRow),
      needsOnboarding: userRow.onboarding_completed_at === null,
      sessionId: Number(insertedSessionId),
      sessionTokenHash: tokenHash,
      sessionSecret,
      sessionExpiresAt: expiresAt,
    };
  }, dbOverride);
}

async function logoutSingleSession({ session }, dbOverride = null) {
  return withRepeatableReadTransaction(async (trx) => {
    await trx('sessions')
      .where({ id: session.id, token_hash: session.tokenHash })
      .whereNull('revoked_at')
      .update({
        revoked_at: trx.fn.now(3),
      });
    return { ok: true };
  }, dbOverride);
}

async function reconcileOAuthLoginCommitOnPrimary(
  { expectedSessionTokenHash, verifiedSub },
  dbOverride = null,
) {
  if (!expectedSessionTokenHash || !verifiedSub) {
    return { found: false };
  }
  const db = dbOverride || getDb();
  const row = await db('sessions as s')
    .innerJoin('users as u', 'u.id', 's.user_id')
    .innerJoin('user_auth_identities as i', function joinIdentity() {
      this.on('i.user_id', '=', 'u.id')
        .andOnVal('i.provider', '=', 'google')
        .andOnVal('i.provider_subject', '=', verifiedSub);
    })
    .select(
      'u.id',
      'u.email',
      'u.username',
      'u.display_name',
      'u.account_role',
      'u.account_status',
      'u.email_verified',
      'u.timezone',
      'u.onboarding_completed_at',
      's.id as session_id',
      's.expires_at as session_expires_at',
      's.revoked_at as session_revoked_at',
    )
    .where('s.token_hash', expectedSessionTokenHash)
    .whereNull('s.revoked_at')
    .where('s.expires_at', '>', db.fn.now(3))
    .where('u.account_status', 'active')
    .where('u.email_verified', 1)
    .first();

  const expiresMs = row ? new Date(row.session_expires_at).getTime() : NaN;
  if (
    !row ||
    row.session_revoked_at !== null ||
    !Number.isFinite(expiresMs) ||
    Date.now() >= expiresMs ||
    row.account_status !== 'active' ||
    !row.email_verified
  ) {
    return { found: false };
  }

  return {
    found: true,
    sessionId: row.session_id,
    user: toPublicUser(row),
    needsOnboarding: row.onboarding_completed_at === null,
    sessionExpiresAt: row.session_expires_at,
  };
}

async function reconcileOAuthLinkCommitOnPrimary(
  { userId, verifiedSub },
  dbOverride = null,
) {
  if (!userId || !verifiedSub) {
    return { found: false };
  }
  const db = dbOverride || getDb();
  const row = await db('user_auth_identities')
    .select('id')
    .where({
      user_id: userId,
      provider: 'google',
      provider_subject: verifiedSub,
    })
    .first();

  return { found: Boolean(row) };
}

async function resolveGoogleCallbackInDb(
  { tx, claims, ipAddress = null, userAgent = null },
  { dbOverride = null, securityConfig = env.security } = {},
) {
  const sessionSecret = generateOpaqueSecret(32);
  const expectedSessionTokenHash = sha256Hex(sessionSecret);
  let commitAttempted = false;

  try {
    const db = dbOverride || getDb();
    const result = await db.transaction(async (trx) => {
      await trx.raw('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');

      if (tx.mode === 'link') {
        if (!tx.initUserId || !tx.initSessionTokenHash) {
          return { outcome: 'link_unauthorized' };
        }

        // Canonical parent-first lock order: users -> user_auth_identities -> sessions
        const linkUser = await trx('users')
          .select('id', 'account_status', 'email_verified')
          .where({ id: tx.initUserId })
          .forUpdate()
          .first();

        if (!linkUser || linkUser.account_status !== 'active' || !linkUser.email_verified) {
          return { outcome: 'link_session_invalid' };
        }

        const existingGoogleForUser = await trx('user_auth_identities')
          .where({ user_id: tx.initUserId, provider: 'google' })
          .forUpdate()
          .first();

        if (existingGoogleForUser) {
          if (existingGoogleForUser.provider_subject === claims.sub) {
            return { outcome: 'linked_already' };
          }
          return { outcome: 'link_user_has_other_google' };
        }

        const subOwner = await trx('user_auth_identities')
          .where({ provider: 'google', provider_subject: claims.sub })
          .forUpdate()
          .first();

        if (subOwner && Number(subOwner.user_id) !== Number(tx.initUserId)) {
          return { outcome: 'link_sub_in_use' };
        }

        const linkSession = await trx('sessions')
          .select('id', 'user_id', 'expires_at', 'revoked_at')
          .where({ token_hash: tx.initSessionTokenHash, user_id: tx.initUserId })
          .forUpdate()
          .first();

        const nowMs = Date.now();
        if (
          !linkSession ||
          Number(linkSession.user_id) !== Number(tx.initUserId) ||
          linkSession.revoked_at !== null ||
          new Date(linkSession.expires_at).getTime() <= nowMs
        ) {
          return { outcome: 'link_session_invalid' };
        }

        if (nowMs - Number(tx.createdAtMs || 0) > 300_000) {
          return { outcome: 'link_reauth_expired' };
        }

        await trx('user_auth_identities').insert({
          user_id: tx.initUserId,
          provider: 'google',
          provider_subject: claims.sub,
          provider_email: claims.email,
          last_login_at: trx.fn.now(3),
        });

        commitAttempted = true;
        return { outcome: 'linked_ok' };
      }

      // Non-locking candidate discovery before canonical parent-first locking (users -> user_auth_identities -> sessions)
      const candidateIdentity = await trx('user_auth_identities')
        .select('id', 'user_id')
        .where({ provider: 'google', provider_subject: claims.sub })
        .first();
      const candidateEmailUser = await trx('users')
        .select('id')
        .where({ email: claims.email })
        .first();

      const candidateUserIds = [
        ...new Set(
          [candidateIdentity?.user_id, candidateEmailUser?.id]
            .filter(Boolean)
            .map(Number),
        ),
      ].sort((a, b) => a - b);

      const lockedUsers =
        candidateUserIds.length > 0
          ? await trx('users')
              .whereIn('id', candidateUserIds)
              .orderBy('id', 'asc')
              .forUpdate()
          : [];
      const userById = new Map(lockedUsers.map((row) => [Number(row.id), row]));

      const completeLoginWithLockedRows = async (userRow, linkedIdentity) => {
        if (!userRow || userRow.account_status !== 'active' || !userRow.email_verified) {
          return { outcome: 'account_unavailable' };
        }

        await trx('user_auth_identities')
          .where({ id: linkedIdentity.id })
          .update({ last_login_at: trx.fn.now(3) });

        const expiresAt = computeSessionExpiresAtDate(securityConfig);
        const [sessionId] = await trx('sessions').insert({
          user_id: userRow.id,
          token_hash: expectedSessionTokenHash,
          ip_address: ipAddress ? String(ipAddress).slice(0, 45) : null,
          user_agent: userAgent ? String(userAgent).slice(0, 512) : null,
          expires_at: expiresAt,
          revoked_at: null,
        });

        commitAttempted = true;
        return {
          outcome: 'login_ok',
          sessionId,
          sessionTokenHash: expectedSessionTokenHash,
          user: toPublicUser(userRow),
          needsOnboarding: userRow.onboarding_completed_at === null,
          sessionSecret,
          sessionExpiresAt: expiresAt,
        };
      };

      if (candidateIdentity) {
        const userRow = userById.get(Number(candidateIdentity.user_id)) || null;
        const linkedIdentity = await trx('user_auth_identities')
          .where({ id: candidateIdentity.id, provider: 'google', provider_subject: claims.sub })
          .forUpdate()
          .first();

        if (!linkedIdentity || !userRow || Number(linkedIdentity.user_id) !== Number(userRow.id)) {
          return { outcome: 'account_unavailable' };
        }

        return completeLoginWithLockedRows(userRow, linkedIdentity);
      }

      const emailMatch =
        lockedUsers.find((row) => String(row.email).toLowerCase() === claims.email) || null;
      const recheckedIdentity = await trx('user_auth_identities')
        .select('id', 'user_id')
        .where({ provider: 'google', provider_subject: claims.sub })
        .first();

      if (recheckedIdentity) {
        if (emailMatch && Number(recheckedIdentity.user_id) === Number(emailMatch.id)) {
          const lockedIdentity = await trx('user_auth_identities')
            .where({ id: recheckedIdentity.id, provider: 'google', provider_subject: claims.sub })
            .forUpdate()
            .first();
          if (lockedIdentity && Number(lockedIdentity.user_id) === Number(emailMatch.id)) {
            return completeLoginWithLockedRows(emailMatch, lockedIdentity);
          }
        }
        // Concurrent identity creation for a user not locked upfront; fail closed without reverse lock.
        return { outcome: 'service_unavailable' };
      }

      if (emailMatch) {
        return { outcome: 'account_link_required' };
      }

      return { outcome: 'new_pending_signup' };
    });

    return result;
  } catch (error) {
    return {
      outcome: 'db_error',
      mode: tx.mode,
      error,
      commitAttempted,
      sessionSecret,
      expectedSessionTokenHash,
    };
  }
}

const LUA_MARK_PENDING_CONSUMED = `
  local k = KEYS[1]
  local capK = KEYS[2]
  local sid = ARGV[1]
  local pttl = redis.call('PTTL', k)
  if pttl <= 0 then return 'EXPIRED' end
  local raw = redis.call('GET', k)
  local okD, obj = pcall(cjson.decode, raw or '')
  if not okD or type(obj) ~= 'table' then return 'CORRUPT' end
  obj.status = 'consumed'
  redis.pcall('SET', k, cjson.encode(obj), 'PX', pttl)
  redis.pcall('ZREM', capK, sid)
  return 'OK'
`;

async function markPendingRecordConsumed(client, pendKey, pendCapKey, signupId) {
  return client.eval(LUA_MARK_PENDING_CONSUMED, {
    keys: [pendKey, pendCapKey],
    arguments: [signupId],
  });
}

async function completePendingGoogleSignup(
  {
    pendingContext,
    usernameInput,
    ipAddress = null,
    userAgent = null,
  },
  { dbOverride = null, redisOverride = null, securityConfig = env.security } = {},
) {
  const { signupId, bucketTag, record } = pendingContext;
  const userCheck = validateUsername(usernameInput);
  if (!userCheck.ok) {
    return {
      ok: false,
      status: 422,
      code: 'INVALID_USERNAME_FORMAT',
      message: userCheck.message,
    };
  }

  const normalizedUsername = userCheck.value;
  const { getRedisClient } = require('../config/redis');
  const { buildPendingKey, buildPendingIndexKey } = require('./quotaService');
  const pendKey = buildPendingKey(bucketTag, signupId);
  const pendCapKey = buildPendingIndexKey(bucketTag);
  const nowMs = Date.now();
  const claimNonce = generateHexId(16);

  const LUA_CLAIM_PENDING_ATTEMPT = `
    local k = KEYS[1]
    local nowMs = tonumber(ARGV[1])
    local nonce = ARGV[2]
    local pttl = redis.call('PTTL', k)
    if pttl <= 0 then return { 'EXPIRED' } end
    local raw = redis.call('GET', k)
    if not raw then return { 'EXPIRED' } end
    local okD, obj = pcall(cjson.decode, raw)
    if not okD or type(obj) ~= 'table' then return { 'CORRUPT' } end
    if nowMs >= tonumber(obj.expiresAtMs or 0) then return { 'EXPIRED' } end
    if obj.status == 'consumed' then return { 'CONSUMED' } end
    if obj.status == 'uncertain_reconciliation' then return { 'UNCERTAIN' } end
    if obj.status == 'in_flight' then return { 'IN_FLIGHT' } end
    if obj.status == 'exhausted' or tonumber(obj.attemptsUsed or 0) >= 3 then
      obj.status = 'exhausted'
      redis.pcall('SET', k, cjson.encode(obj), 'PX', pttl)
      return { 'EXHAUSTED' }
    end
    if obj.status ~= 'active' then return { 'INVALID_STATUS', tostring(obj.status or '') } end
    obj.attemptsUsed = tonumber(obj.attemptsUsed or 0) + 1
    obj.status = 'in_flight'
    obj.claimNonce = nonce
    local res = redis.pcall('SET', k, cjson.encode(obj), 'PX', pttl)
    if not res or res.err then return { 'WRITE_FAILED' } end
    return { 'OK', tostring(obj.attemptsUsed) }
  `;

  let client;
  let claimRes;
  try {
    client = redisOverride || (await getRedisClient());
    claimRes = await client.eval(LUA_CLAIM_PENDING_ATTEMPT, {
      keys: [pendKey],
      arguments: [String(nowMs), claimNonce],
    });
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'REDIS_UNAVAILABLE',
      preCommit: true,
      message: 'Temporary verification service outage. Your attempt was not consumed; please try again.',
    };
  }

  const claimStatus = Array.isArray(claimRes) ? claimRes[0] : claimRes;
  if (claimStatus === 'EXPIRED') {
    return { ok: false, status: 410, code: 'PENDING_SIGNUP_EXPIRED', message: 'Pending sign-up expired.' };
  }
  if (claimStatus === 'EXHAUSTED') {
    return {
      ok: false,
      status: 410,
      code: 'PENDING_SIGNUP_ATTEMPTS_EXCEEDED',
      message: 'Maximum username attempts reached. Start Google Sign-In again.',
    };
  }
  if (claimStatus === 'IN_FLIGHT') {
    return { ok: false, status: 409, code: 'SIGNUP_IN_PROGRESS', message: 'Sign-up is already in progress.' };
  }
  if (claimStatus === 'UNCERTAIN' || claimStatus === 'CONSUMED') {
    return {
      ok: false,
      status: 409,
      code: 'RECOVERY_REQUIRED',
      message: 'Please retry session recovery.',
    };
  }
  if (claimStatus !== 'OK') {
    return { ok: false, status: 503, code: 'SERVICE_UNAVAILABLE', message: 'Unable to process sign-up.' };
  }

  const attemptsUsed = Number(claimRes[1] || 1);

  const releaseToActiveOrExhausted = async () => {
    const LUA_REL = `
      local k = KEYS[1]
      local capK = KEYS[2]
      local sid = ARGV[1]
      local nonce = ARGV[2]
      local pttl = redis.call('PTTL', k)
      if pttl <= 0 then return 'EXPIRED' end
      local raw = redis.call('GET', k)
      local okD, obj = pcall(cjson.decode, raw or '')
      if not okD or type(obj) ~= 'table' then return 'CORRUPT' end
      if obj.status ~= 'in_flight' or obj.claimNonce ~= nonce then return 'STALE' end
      if tonumber(obj.attemptsUsed or 0) >= 3 then
        obj.status = 'exhausted'
        redis.pcall('SET', k, cjson.encode(obj), 'PX', pttl)
        redis.pcall('ZREM', capK, sid)
        return 'EXHAUSTED'
      end
      obj.status = 'active'
      redis.pcall('SET', k, cjson.encode(obj), 'PX', pttl)
      return 'ACTIVE'
    `;
    try {
      return await client.eval(LUA_REL, { keys: [pendKey, pendCapKey], arguments: [signupId, claimNonce] });
    } catch {
      return 'REL_ERROR';
    }
  };

  if (isReservedUsername(normalizedUsername)) {
    const rel = await releaseToActiveOrExhausted();
    return {
      ok: false,
      status: 409,
      code: 'USERNAME_TAKEN',
      remainingAttempts: Math.max(0, 3 - attemptsUsed),
      exhausted: rel === 'EXHAUSTED',
      message: 'That username is not available. Please choose another.',
    };
  }

  const sessionSecret = deriveRecoverySessionSecret(
    {
      signupId,
      pendingTokenHash: record.pendingTokenHash,
      verifiedSub: record.verifiedSub,
      recoveryKeyVersion: record.recoveryKeyVersion,
    },
    securityConfig,
  );
  const expectedTokenHash = sha256Hex(sessionSecret);
  const sessionExpiresAt = computeSessionExpiresAtDate(securityConfig);
  let commitSent = false;

  try {
    const db = dbOverride || getDb();
    const txOut = await db.transaction(async (trx) => {
      await trx.raw('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');

      // Non-locking fast pre-checks before authoritative parent-first inserts; unique constraints serialize races cleanly without multi-gap-lock deadlocks.
      const existingUser = await trx('users')
        .select('id', 'email', 'username')
        .where('email', record.verifiedEmail)
        .orWhere('username', normalizedUsername)
        .first();

      if (existingUser) {
        if (String(existingUser.email || '').toLowerCase() === String(record.verifiedEmail || '').toLowerCase()) {
          return { conflict: 'ACCOUNT_LINK_REQUIRED' };
        }
        return { conflict: 'USERNAME_TAKEN' };
      }

      const existingIdentity = await trx('user_auth_identities')
        .select('id')
        .where({ provider: 'google', provider_subject: record.verifiedSub })
        .first();

      if (existingIdentity) {
        return { conflict: 'IDENTITY_ALREADY_EXISTS' };
      }

      const [userId] = await trx('users').insert({
        email: record.verifiedEmail,
        username: normalizedUsername,
        display_name: (record.verifiedName || normalizedUsername).slice(0, 120),
        password_hash: null,
        account_role: 'standard_user',
        account_status: 'active',
        email_verified: 1,
        email_verified_at: trx.fn.now(3),
        timezone: 'UTC',
        onboarding_completed_at: null,
      });

      await trx('user_auth_identities').insert({
        user_id: userId,
        provider: 'google',
        provider_subject: record.verifiedSub,
        provider_email: record.verifiedEmail,
        last_login_at: trx.fn.now(3),
      });

      await trx('solo_workspaces').insert({
        owner_user_id: userId,
        name: 'Personal Workspace',
        timezone: 'UTC',
      });

      const [sessionId] = await trx('sessions').insert({
        user_id: userId,
        token_hash: expectedTokenHash,
        ip_address: ipAddress ? String(ipAddress).slice(0, 45) : null,
        user_agent: userAgent ? String(userAgent).slice(0, 512) : null,
        expires_at: sessionExpiresAt,
        revoked_at: null,
      });

      commitSent = true;
      const userRow = await trx('users').where({ id: userId }).first();
      return {
        conflict: null,
        sessionId,
        sessionTokenHash: expectedTokenHash,
        user: toPublicUser(userRow),
      };
    });

    if (txOut?.conflict === 'USERNAME_TAKEN') {
      const rel = await releaseToActiveOrExhausted();
      return {
        ok: false,
        status: 409,
        code: 'USERNAME_TAKEN',
        remainingAttempts: Math.max(0, 3 - attemptsUsed),
        exhausted: rel === 'EXHAUSTED',
        message: 'That username is not available. Please choose another.',
      };
    }

    if (txOut?.conflict === 'ACCOUNT_LINK_REQUIRED') {
      await markPendingRecordConsumed(client, pendKey, pendCapKey, signupId).catch(() => {});
      return {
        ok: false,
        status: 409,
        code: 'ACCOUNT_LINK_REQUIRED',
        message: 'An existing SmartTask account uses this email. Sign in locally and link Google explicitly.',
      };
    }

    if (txOut?.conflict === 'IDENTITY_ALREADY_EXISTS') {
      await markPendingRecordConsumed(client, pendKey, pendCapKey, signupId).catch(() => {});
      return {
        ok: false,
        status: 409,
        code: 'GOOGLE_ACCOUNT_ALREADY_REGISTERED',
        message: 'This Google account is already registered. Please sign in with Google again.',
      };
    }

    try {
      await markPendingRecordConsumed(client, pendKey, pendCapKey, signupId);
    } catch {
      // Primary MySQL already committed; deliver exact REC-3 session cleanly.
    }

    return {
      ok: true,
      sessionId: txOut.sessionId,
      sessionTokenHash: txOut.sessionTokenHash,
      user: txOut.user,
      needsOnboarding: true,
      sessionSecret,
      sessionExpiresAt,
    };
  } catch (err) {
    const errMsg = String(err?.sqlMessage || err?.message || '');
    const isDup = err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062;
    if (isDup && errMsg.includes('uq_users_username')) {
      const rel = await releaseToActiveOrExhausted();
      return {
        ok: false,
        status: 409,
        code: 'USERNAME_TAKEN',
        remainingAttempts: Math.max(0, 3 - attemptsUsed),
        exhausted: rel === 'EXHAUSTED',
        message: 'That username is not available. Please choose another.',
      };
    }

    if (isDup && errMsg.includes('uq_identity_provider_sub')) {
      await markPendingRecordConsumed(client, pendKey, pendCapKey, signupId).catch(() => {});
      return {
        ok: false,
        status: 409,
        code: 'GOOGLE_ACCOUNT_ALREADY_REGISTERED',
        message: 'This Google account is already registered. Please sign in with Google again.',
      };
    }

    if (isDup && errMsg.includes('uq_users_email')) {
      await markPendingRecordConsumed(client, pendKey, pendCapKey, signupId).catch(() => {});
      return {
        ok: false,
        status: 409,
        code: 'ACCOUNT_LINK_REQUIRED',
        message: 'An existing SmartTask account uses this email. Sign in locally and link Google explicitly.',
      };
    }

    if (!commitSent) {
      const rel = await releaseToActiveOrExhausted();
      return {
        ok: false,
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        preCommit: true,
        exhausted: rel === 'EXHAUSTED',
        remainingAttempts: Math.max(0, 3 - attemptsUsed),
        message: 'Sign-up could not be completed due to a temporary service issue. Please try again.',
      };
    }

    const LUA_UNCERTAIN = `
      local k = KEYS[1]
      local pttl = redis.call('PTTL', k)
      if pttl > 0 then
        local raw = redis.call('GET', k)
        local okD, obj = pcall(cjson.decode, raw or '')
        if okD and type(obj) == 'table' and obj.status == 'in_flight' then
          obj.status = 'uncertain_reconciliation'
          redis.pcall('SET', k, cjson.encode(obj), 'PX', pttl)
        end
      end
      return 'OK'
    `;
    try {
      await client.eval(LUA_UNCERTAIN, { keys: [pendKey], arguments: [] });
    } catch {
      // Fail closed cleanly (record remains 'in_flight', recoverable via primary DB proof without resetting to active).
    }

    return {
      ok: false,
      status: 503,
      code: 'PENDING_SIGNUP_RECOVERY_REQUIRED',
      preCommit: false,
      message: 'Account creation outcome is pending verification. Retrying automatic session recovery.',
    };
  }
}

async function recoverPendingGoogleSignup(
  { pendingContext },
  { dbOverride = null, redisOverride = null, securityConfig = env.security } = {},
) {
  const { signupId, bucketTag, record } = pendingContext;
  if (Date.now() >= Number(record.expiresAtMs || 0)) {
    return {
      ok: false,
      status: 410,
      code: 'PENDING_SIGNUP_EXPIRED',
      message: 'Pending sign-up window expired. Please start Google Sign-In again.',
    };
  }

  const sessionSecret = deriveRecoverySessionSecret(
    {
      signupId,
      pendingTokenHash: record.pendingTokenHash,
      verifiedSub: record.verifiedSub,
      recoveryKeyVersion: record.recoveryKeyVersion,
    },
    securityConfig,
  );
  const expectedTokenHash = sha256Hex(sessionSecret);
  let row;
  try {
    const db = dbOverride || getDb();
    row = await db('sessions as s')
      .innerJoin('users as u', 'u.id', 's.user_id')
      .innerJoin('user_auth_identities as i', function joinId() {
        this.on('i.user_id', '=', 'u.id')
          .andOnVal('i.provider', '=', 'google')
          .andOnVal('i.provider_subject', '=', record.verifiedSub);
      })
      .innerJoin('solo_workspaces as sw', 'sw.owner_user_id', 'u.id')
      .select(
        'u.id',
        'u.email',
        'u.username',
        'u.display_name',
        'u.account_role',
        'u.account_status',
        'u.email_verified',
        'u.timezone',
        'u.onboarding_completed_at',
        's.id as session_id',
        's.expires_at as session_expires_at',
        's.revoked_at as session_revoked_at',
      )
      .where('s.token_hash', expectedTokenHash)
      .whereNull('s.revoked_at')
      .where('s.expires_at', '>', db.fn.now(3))
      .where('u.account_status', 'active')
      .where('u.email_verified', 1)
      .first();
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
      message: 'Session confirmation store is temporarily unavailable. Please try again shortly.',
    };
  }

  const expiresMs = row ? new Date(row.session_expires_at).getTime() : NaN;
  if (
    !row ||
    row.session_revoked_at !== null ||
    !Number.isFinite(expiresMs) ||
    Date.now() >= expiresMs ||
    row.account_status !== 'active' ||
    !row.email_verified
  ) {
    return {
      ok: false,
      status: 503,
      code: 'PENDING_SIGNUP_RECOVERY_UNAVAILABLE',
      canRetryUsername: record.status === 'active' && Number(record.attemptsUsed || 0) < 3,
      message: 'Session confirmation is not yet available. Please try again shortly or sign in again.',
    };
  }

  const { getRedisClient } = require('../config/redis');
  const { buildPendingKey, buildPendingIndexKey } = require('./quotaService');
  const pendKey = buildPendingKey(bucketTag, signupId);
  const pendCapKey = buildPendingIndexKey(bucketTag);

  try {
    const client = redisOverride || (await getRedisClient());
    const markRes = await markPendingRecordConsumed(client, pendKey, pendCapKey, signupId);
    if (markRes !== 'OK') {
      return {
        ok: false,
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Recovery coordination failed. Please retry shortly.',
      };
    }
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'REDIS_UNAVAILABLE',
      message: 'Recovery store unavailable. Please retry shortly.',
    };
  }

  return {
    ok: true,
    sessionId: row.session_id,
    sessionTokenHash: expectedTokenHash,
    user: toPublicUser(row),
    needsOnboarding: row.onboarding_completed_at === null,
    sessionSecret,
    sessionExpiresAt: row.session_expires_at,
  };
}

async function registerLocalAccount(
  {
    fullName,
    displayName,
    username,
    email,
    password,
    frontendOrigin = env.frontendOrigins[0] || 'http://localhost:5173',
  },
  {
    dbOverride = null,
    hashPasswordFn = hashPassword,
    outboxEncryptFn = encryptOutboxPayload,
    securityConfig = env.security,
  } = {},
) {
  const nameCheck = validateDisplayName(displayName ?? fullName);
  if (!nameCheck.ok) {
    return { ok: false, status: 422, code: 'VALIDATION_ERROR', message: nameCheck.message };
  }

  const emailCheck = validateEmail(email);
  if (!emailCheck.ok) {
    return { ok: false, status: 422, code: 'VALIDATION_ERROR', message: emailCheck.message };
  }

  const usernameCheck = validateUsername(username);
  if (!usernameCheck.ok) {
    return { ok: false, status: 422, code: 'INVALID_USERNAME_FORMAT', message: usernameCheck.message };
  }

  const passwordCheck = validatePasswordLength(password);
  if (!passwordCheck.ok) {
    return { ok: false, status: 422, code: 'VALIDATION_ERROR', message: passwordCheck.message };
  }

  if (isReservedUsername(usernameCheck.value)) {
    return {
      ok: false,
      status: 409,
      code: 'USERNAME_TAKEN',
      message: 'That username is not available. Please choose another.',
    };
  }

  const rawVerifyToken = generateOpaqueSecret(32);
  const verifyTokenHash = sha256Hex(rawVerifyToken);
  const expiresAt = new Date(Date.now() + EMAIL_VERIFY_TTL_HOURS * 3600 * 1000);
  const verificationUrl = `${frontendOrigin.replace(/\/+$/, '')}/verify-email?token=${encodeURIComponent(rawVerifyToken)}`;

  const encryptedPayload = outboxEncryptFn(
    {
      emailType: 'email_verify',
      recipientEmail: emailCheck.value,
      payload: {
        verificationUrl,
        displayName: nameCheck.value,
        expiresInHours: EMAIL_VERIFY_TTL_HOURS,
      },
    },
    securityConfig,
  );

  const passwordHash = await hashPasswordFn(passwordCheck.value);

  try {
    return await withRepeatableReadTransaction(async (trx) => {
      const existingEmail = await trx('users')
        .select('id')
        .where({ email: emailCheck.value })
        .first();

      if (existingEmail) {
        return {
          ok: true,
          status: 202,
          code: 'REGISTRATION_SUBMITTED',
          duplicateEmailSuppressed: true,
          message: 'If this email address is eligible, verification instructions have been prepared.',
        };
      }

      const existingUsername = await trx('users')
        .select('id')
        .where({ username: usernameCheck.value })
        .first();

      if (existingUsername) {
        return {
          ok: false,
          status: 409,
          code: 'USERNAME_TAKEN',
          message: 'That username is not available. Please choose another.',
        };
      }

      const [userId] = await trx('users').insert({
        email: emailCheck.value,
        username: usernameCheck.value,
        display_name: nameCheck.value,
        password_hash: passwordHash,
        account_role: 'standard_user',
        account_status: 'pending_verification',
        email_verified: 0,
        email_verified_at: null,
        timezone: 'UTC',
        onboarding_completed_at: null,
      });

      const [tokenId] = await trx('auth_tokens').insert({
        user_id: userId,
        token_type: 'email_verify',
        token_hash: verifyTokenHash,
        expires_at: expiresAt,
        consumed_at: null,
        invalidated_at: null,
      });

      const [outboxId] = await trx('email_outbox').insert({
        recipient_user_id: userId,
        auth_token_id: tokenId,
        email_type: 'email_verify',
        recipient_email: emailCheck.value,
        encrypted_payload: encryptedPayload,
        status: 'pending',
        attempt_count: 0,
        claim_generation: 0,
      });

      return {
        ok: true,
        status: 201,
        code: 'REGISTRATION_SUBMITTED',
        userId: Number(userId),
        outboxId: Number(outboxId),
        message: 'Account created. Verify your email address before signing in.',
      };
    }, dbOverride);
  } catch (err) {
    const errMsg = String(err?.sqlMessage || err?.message || '');
    const isDup = err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062;
    if (isDup && errMsg.includes('uq_users_username')) {
      return {
        ok: false,
        status: 409,
        code: 'USERNAME_TAKEN',
        message: 'That username is not available. Please choose another.',
      };
    }
    if (isDup && errMsg.includes('uq_users_email')) {
      return {
        ok: true,
        status: 202,
        code: 'REGISTRATION_SUBMITTED',
        duplicateEmailSuppressed: true,
        message: 'If this email address is eligible, verification instructions have been prepared.',
      };
    }
    throw err;
  }
}

async function verifyEmailTokenAndActivate(
  { token, ipAddress = null, userAgent = null },
  { dbOverride = null, securityConfig = env.security } = {},
) {
  const trimmedToken = typeof token === 'string' ? token.trim() : '';
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(trimmedToken)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_VERIFICATION_TOKEN',
      message: 'Verification link is invalid or malformed.',
    };
  }

  const tokenHash = sha256Hex(trimmedToken);

  return withRepeatableReadTransaction(async (trx) => {
    const candidate = await trx('auth_tokens')
      .select('id', 'user_id')
      .where({ token_hash: tokenHash, token_type: 'email_verify' })
      .first();

    if (!candidate) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_OR_EXPIRED_VERIFICATION_TOKEN',
        message: 'Verification link is invalid or expired.',
      };
    }

    // Canonical parent-first lock order: users -> auth_tokens -> solo_workspaces -> sessions
    const userRow = await trx('users')
      .where({ id: candidate.user_id })
      .forUpdate()
      .first();

    const tokenRow = await trx('auth_tokens')
      .where({ id: candidate.id, token_hash: tokenHash, token_type: 'email_verify' })
      .forUpdate()
      .first();

    if (!tokenRow || !userRow || Number(tokenRow.user_id) !== Number(userRow.id)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_OR_EXPIRED_VERIFICATION_TOKEN',
        message: 'Verification link is invalid or expired.',
      };
    }

    if (tokenRow.consumed_at !== null || tokenRow.invalidated_at !== null) {
      return {
        ok: false,
        status: 410,
        code: 'VERIFICATION_TOKEN_USED',
        message: 'This verification link has already been used or superseded.',
      };
    }

    const expiresMs = new Date(tokenRow.expires_at).getTime();
    if (!Number.isFinite(expiresMs) || Date.now() >= expiresMs) {
      return {
        ok: false,
        status: 410,
        code: 'VERIFICATION_TOKEN_EXPIRED',
        message: 'This verification link has expired. Request a new verification email.',
      };
    }

    if (
      userRow.account_status !== 'pending_verification' &&
      userRow.account_status !== 'active'
    ) {
      return {
        ok: false,
        status: 403,
        code: 'ACCOUNT_UNAVAILABLE',
        message: 'This account is currently unavailable. Contact support if needed.',
      };
    }

    await trx('auth_tokens')
      .where({ id: tokenRow.id })
      .update({ consumed_at: trx.fn.now(3) });

    await trx('auth_tokens')
      .where({ user_id: userRow.id, token_type: 'email_verify' })
      .whereNot({ id: tokenRow.id })
      .whereNull('consumed_at')
      .whereNull('invalidated_at')
      .update({ invalidated_at: trx.fn.now(3) });

    await trx('users')
      .where({ id: userRow.id })
      .update({
        email_verified: 1,
        email_verified_at: userRow.email_verified_at || trx.fn.now(3),
        account_status: 'active',
      });

    const existingWorkspace = await trx('solo_workspaces')
      .where({ owner_user_id: userRow.id })
      .forUpdate()
      .first();

    if (!existingWorkspace) {
      await trx('solo_workspaces').insert({
        owner_user_id: userRow.id,
        name: 'Personal Workspace',
        timezone: userRow.timezone || 'UTC',
      });
    }

    const sessionSecret = generateOpaqueSecret(32);
    const sessionTokenHash = sha256Hex(sessionSecret);
    const sessionExpiresAt = computeSessionExpiresAtDate(securityConfig);

    const [insertedSessionId] = await trx('sessions').insert({
      user_id: userRow.id,
      token_hash: sessionTokenHash,
      ip_address: ipAddress ? String(ipAddress).slice(0, 45) : null,
      user_agent: userAgent ? String(userAgent).slice(0, 512) : null,
      expires_at: sessionExpiresAt,
      revoked_at: null,
    });

    const activatedUser = await trx('users').where({ id: userRow.id }).first();

    return {
      ok: true,
      status: 200,
      user: toPublicUser(activatedUser),
      needsOnboarding: activatedUser.onboarding_completed_at === null,
      sessionId: Number(insertedSessionId),
      sessionTokenHash,
      sessionSecret,
      sessionExpiresAt,
    };
  }, dbOverride);
}

async function resendVerificationEmail(
  {
    email,
    frontendOrigin = env.frontendOrigins[0] || 'http://localhost:5173',
  },
  {
    dbOverride = null,
    outboxEncryptFn = encryptOutboxPayload,
    securityConfig = env.security,
  } = {},
) {
  const emailCheck = validateEmail(email);
  if (!emailCheck.ok) {
    return { ok: false, status: 422, code: 'VALIDATION_ERROR', message: emailCheck.message };
  }

  return withRepeatableReadTransaction(async (trx) => {
    const userRow = await trx('users')
      .where({ email: emailCheck.value })
      .forUpdate()
      .first();

    let outboxId = null;
    if (
      userRow &&
      userRow.account_status === 'pending_verification' &&
      !userRow.email_verified &&
      userRow.password_hash !== null
    ) {
      const rawVerifyToken = generateOpaqueSecret(32);
      const verifyTokenHash = sha256Hex(rawVerifyToken);
      const expiresAt = new Date(Date.now() + EMAIL_VERIFY_TTL_HOURS * 3600 * 1000);
      const verificationUrl = `${frontendOrigin.replace(/\/+$/, '')}/verify-email?token=${encodeURIComponent(rawVerifyToken)}`;

      const encryptedPayload = outboxEncryptFn(
        {
          emailType: 'email_verify',
          recipientEmail: userRow.email,
          payload: {
            verificationUrl,
            displayName: userRow.display_name,
            expiresInHours: EMAIL_VERIFY_TTL_HOURS,
          },
        },
        securityConfig,
      );

      await trx('auth_tokens')
        .where({ user_id: userRow.id, token_type: 'email_verify' })
        .whereNull('consumed_at')
        .whereNull('invalidated_at')
        .forUpdate()
        .update({ invalidated_at: trx.fn.now(3) });

      const [tokenId] = await trx('auth_tokens').insert({
        user_id: userRow.id,
        token_type: 'email_verify',
        token_hash: verifyTokenHash,
        expires_at: expiresAt,
        consumed_at: null,
        invalidated_at: null,
      });

      const [insertedOutboxId] = await trx('email_outbox').insert({
        recipient_user_id: userRow.id,
        auth_token_id: tokenId,
        email_type: 'email_verify',
        recipient_email: userRow.email,
        encrypted_payload: encryptedPayload,
        status: 'pending',
        attempt_count: 0,
        claim_generation: 0,
      });
      outboxId = Number(insertedOutboxId);
    }

    return {
      ok: true,
      status: 200,
      code: 'VERIFICATION_RESEND_QUEUED',
      outboxId,
      message:
        'If an unverified account matches that email address, a fresh single-use verification link has been prepared.',
    };
  }, dbOverride);
}

module.exports = {
  generateOpaqueSecret,
  generateHexId,
  loginWithPassword,
  logoutSingleSession,
  registerLocalAccount,
  verifyEmailTokenAndActivate,
  resendVerificationEmail,
  reconcileOAuthLoginCommitOnPrimary,
  reconcileOAuthLinkCommitOnPrimary,
  resolveGoogleCallbackInDb,
  completePendingGoogleSignup,
  recoverPendingGoogleSignup,
};
