const crypto = require('node:crypto');
const { env } = require('../config/env');
const { getRedisClient } = require('../config/redis');

const TX_ID_REGEX = /^[a-f0-9]{32}$/;
const BUCKET_TAG_REGEX = /^[a-f0-9]{64}$/;

function buildOAuthTxKey(bucketTag, txId) {
  return `smarttask:{bq:${bucketTag}}:oauth:tx:${txId}`;
}

function buildOAuthIndexKey(bucketTag) {
  return `smarttask:{bq:${bucketTag}}:oauth:index`;
}

function buildPendingKey(bucketTag, signupId) {
  return `smarttask:{bq:${bucketTag}}:pending:${signupId}`;
}

function buildPendingIndexKey(bucketTag) {
  return `smarttask:{bq:${bucketTag}}:pending:index`;
}

const MIN_BROWSER_QUOTA_ROTATION_INTERVAL_MS = 15 * 60 * 1000;

/**
 * Approved Item G Option B (Browser Quota HMAC Key Rotation):
 * - Preserves unversioned 32-byte CSPRNG __Host-smarttask_bqid and single-slot
 *   Redis Cluster {bq:<bucketTag>} isolation using only the active HMAC key.
 * - Limitation: Rotating BROWSER_QUOTA_ACTIVE_KEY_VERSION creates a distinct new
 *   bucketTag slot for subsequent starts while existing 5m OAuth / 10m pending
 *   transactions stay pinned via their cookie/record bucketTag (zero transfer or
 *   cross-slot reconstruction). Strict per-browser cap continuity is temporarily
 *   bounded across the rotation overlap; enforcing >= 15 minutes between key
 *   rotations operationally bounds repeated overlap (stateless config cannot
 *   enforce this across deploys/restarts without an external store).
 */
function deriveBucketTag(bqid, securityConfig = env.security) {
  const keyring = securityConfig.browserQuotaHmacKeys || {};
  const activeVer = securityConfig.browserQuotaActiveKeyVersion;
  const secret = activeVer ? keyring[activeVer] : null;

  if (!activeVer || !secret) {
    const error = new Error('Browser quota HMAC keyring is not configured.');
    error.statusCode = 503;
    error.code = 'QUOTA_KEYRING_UNAVAILABLE';
    throw error;
  }

  return {
    keyVersion: activeVer,
    bucketTag: crypto
      .createHmac('sha256', secret)
      .update(`st_bq:v${activeVer}:${bqid}`, 'utf8')
      .digest('hex'),
  };
}

function parseBucketCookieValue(rawCookieVal) {
  if (typeof rawCookieVal !== 'string') {
    return null;
  }
  const dotIdx = rawCookieVal.indexOf('.');
  if (dotIdx <= 0) {
    return null;
  }
  const bucketTag = rawCookieVal.slice(0, dotIdx);
  const secret = rawCookieVal.slice(dotIdx + 1);
  if (!BUCKET_TAG_REGEX.test(bucketTag) || !/^[A-Za-z0-9_-]{43}$/.test(secret)) {
    return null;
  }
  return { bucketTag, secret };
}

const LUA_RESERVE_OAUTH_TX = `
local capKey = KEYS[1]
local txKey = KEYS[2]
local txId = ARGV[1]
local txJson = ARGV[2]
local nowMs = tonumber(ARGV[3])
local expiresAtMs = tonumber(ARGV[4])
local cap = tonumber(ARGV[5])
local ttlMs = tonumber(ARGV[6])

if not nowMs or not expiresAtMs or not cap or not ttlMs or ttlMs <= 0 or expiresAtMs <= nowMs then
  return 'INVALID_ARGS'
end

local capType = redis.call('TYPE', capKey).ok
if capType ~= 'none' and capType ~= 'zset' then
  return 'WRONGTYPE_CAP'
end

local txType = redis.call('TYPE', txKey).ok
if txType ~= 'none' then
  return 'TX_CONFLICT'
end

local activeCount = redis.call('ZCOUNT', capKey, '(' .. nowMs, '+inf')
if activeCount >= cap then
  return 'CAP_EXCEEDED'
end

redis.call('ZREMRANGEBYSCORE', capKey, '-inf', nowMs)

local setRes = redis.pcall('SET', txKey, txJson, 'PX', ttlMs, 'NX')
if not setRes or setRes.err then
  return 'SET_FAILED'
end

local zaddRes = redis.pcall('ZADD', capKey, expiresAtMs, txId)
if not zaddRes or zaddRes.err then
  redis.pcall('DEL', txKey)
  return 'ZADD_FAILED'
end

local pexpRes = redis.pcall('PEXPIRE', capKey, ttlMs)
if not pexpRes or pexpRes.err then
  redis.pcall('ZREM', capKey, txId)
  redis.pcall('DEL', txKey)
  return 'PEXPIRE_FAILED'
end

return 'OK'
`;

const LUA_CLAIM_OAUTH_CONSUMING = `
local txKey = KEYS[1]
local nowMs = tonumber(ARGV[1])
local expectedStateHash = ARGV[2]
local expectedSecretHash = ARGV[3]

if not nowMs then return { 'INVALID_ARGS' } end

local txType = redis.call('TYPE', txKey).ok
if txType ~= 'string' then return { 'NOT_FOUND' } end

local pttl = redis.call('PTTL', txKey)
if pttl <= 0 then return { 'EXPIRED' } end

local raw = redis.call('GET', txKey)
if not raw then return { 'NOT_FOUND' } end

local okDecode, obj = pcall(cjson.decode, raw)
if not okDecode or type(obj) ~= 'table' then return { 'CORRUPT' } end

if nowMs >= tonumber(obj.expiresAtMs or 0) then return { 'EXPIRED' } end
if obj.status ~= 'pending' then return { 'STATUS_NOT_PENDING', tostring(obj.status or '') } end
if obj.stateHash ~= expectedStateHash or obj.txSecretHash ~= expectedSecretHash then
  return { 'SECRET_MISMATCH' }
end

obj.status = 'consuming'
local updated = cjson.encode(obj)
local setRes = redis.pcall('SET', txKey, updated, 'PX', pttl)
if not setRes or setRes.err then
  return { 'WRITE_FAILED' }
end

return { 'OK', updated }
`;

const LUA_RELEASE_OAUTH_TX = `
local capKey = KEYS[1]
local txKey = KEYS[2]
local txId = ARGV[1]
local expectedBucket = ARGV[2]
local requiredStatus = ARGV[3]
local terminalStatus = ARGV[4]
local nowMs = tonumber(ARGV[5])
local expectedStateHash = ARGV[6]
local expectedSecretHash = ARGV[7]

if not nowMs or not expectedStateHash or not expectedSecretHash or expectedStateHash == '' or expectedSecretHash == '' then
  return 'INVALID_ARGS'
end

local capType = redis.call('TYPE', capKey).ok
if capType ~= 'none' and capType ~= 'zset' then return 'WRONGTYPE_CAP' end

local txType = redis.call('TYPE', txKey).ok
if txType == 'none' then
  local sc = redis.call('ZSCORE', capKey, txId)
  if sc and tonumber(sc) <= nowMs then
    redis.pcall('ZREM', capKey, txId)
  end
  return 'MISSING'
end
if txType ~= 'string' then return 'WRONGTYPE_TX' end

local pttl = redis.call('PTTL', txKey)
local raw = redis.call('GET', txKey)
local okDecode, obj = pcall(cjson.decode, raw or '')
if not okDecode or type(obj) ~= 'table' then return 'CORRUPT' end
if obj.txId ~= txId or obj.bucketTag ~= expectedBucket then return 'OWNERSHIP_MISMATCH' end
if obj.stateHash ~= expectedStateHash or obj.txSecretHash ~= expectedSecretHash then
  return 'SECRET_MISMATCH'
end

if requiredStatus == 'pending' and obj.status == 'pending' then
  redis.pcall('DEL', txKey)
  redis.pcall('ZREM', capKey, txId)
  return 'OK'
end

if obj.status == terminalStatus then
  redis.pcall('ZREM', capKey, txId)
  return 'OK'
end

if obj.status ~= requiredStatus or pttl <= 0 then
  return 'STATUS_MISMATCH'
end

obj.status = terminalStatus
obj.codeVerifierEnc = nil
local setRes = redis.pcall('SET', txKey, cjson.encode(obj), 'PX', pttl)
if not setRes or setRes.err then
  return 'WRITE_FAILED'
end
redis.pcall('ZREM', capKey, txId)
return 'OK'
`;

const LUA_COMMIT_PENDING_SIGNUP = `
local oauthCapKey = KEYS[1]
local oauthTxKey = KEYS[2]
local pendCapKey = KEYS[3]
local pendTxKey = KEYS[4]

local txId = ARGV[1]
local signupId = ARGV[2]
local expectedBucket = ARGV[3]
local pendJson = ARGV[4]
local nowMs = tonumber(ARGV[5])
local pendExpiresAtMs = tonumber(ARGV[6])
local pendCap = tonumber(ARGV[7])
local pendTtlMs = tonumber(ARGV[8])

if not nowMs or not pendExpiresAtMs or not pendCap or pendTtlMs ~= 600000 or txId == signupId then
  return 'INVALID_ARGS'
end

if redis.call('TYPE', oauthTxKey).ok ~= 'string' then return 'OAUTH_MISSING' end
if redis.call('TYPE', pendTxKey).ok ~= 'none' then return 'SIGNUP_COLLISION' end
local pendCapType = redis.call('TYPE', pendCapKey).ok
if pendCapType ~= 'none' and pendCapType ~= 'zset' then return 'WRONGTYPE_PEND_CAP' end

local oauthPttl = redis.call('PTTL', oauthTxKey)
if oauthPttl <= 0 then return 'OAUTH_EXPIRED' end

local rawOauth = redis.call('GET', oauthTxKey)
local okDecode, tx = pcall(cjson.decode, rawOauth or '')
if not okDecode or type(tx) ~= 'table' then return 'OAUTH_CORRUPT' end
if tx.txId ~= txId or tx.bucketTag ~= expectedBucket or tx.status ~= 'consuming' or tx.mode == 'link' then
  return 'OAUTH_INVALID_STATE'
end
if nowMs >= tonumber(tx.expiresAtMs or 0) then return 'OAUTH_EXPIRED' end

local activePendCount = redis.call('ZCOUNT', pendCapKey, '(' .. nowMs, '+inf')
if activePendCount >= pendCap then
  tx.status = 'consumed'
  tx.codeVerifierEnc = nil
  local setErr = redis.pcall('SET', oauthTxKey, cjson.encode(tx), 'PX', oauthPttl)
  if not setErr or setErr.err then return 'OAUTH_FINALIZE_FAILED' end
  redis.pcall('ZREM', oauthCapKey, txId)
  return 'PEND_CAP_EXCEEDED'
end

redis.pcall('ZREMRANGEBYSCORE', pendCapKey, '-inf', nowMs)

local setPend = redis.pcall('SET', pendTxKey, pendJson, 'PX', pendTtlMs, 'NX')
if not setPend or setPend.err then
  return 'PEND_CREATE_FAILED'
end

local zaddPend = redis.pcall('ZADD', pendCapKey, pendExpiresAtMs, signupId)
if not zaddPend or zaddPend.err then
  redis.pcall('DEL', pendTxKey)
  return 'PEND_CAP_WRITE_FAILED'
end

local pexpPend = redis.pcall('PEXPIRE', pendCapKey, pendTtlMs)
if not pexpPend or pexpPend.err then
  redis.pcall('ZREM', pendCapKey, signupId)
  redis.pcall('DEL', pendTxKey)
  return 'PEND_CAP_EXPIRE_FAILED'
end

tx.status = 'consumed'
tx.codeVerifierEnc = nil
local finOauth = redis.pcall('SET', oauthTxKey, cjson.encode(tx), 'PX', oauthPttl)
if not finOauth or finOauth.err then
  redis.pcall('ZREM', pendCapKey, signupId)
  redis.pcall('DEL', pendTxKey)
  return 'OAUTH_FINALIZE_FAILED'
end

redis.pcall('ZREM', oauthCapKey, txId)
return 'OK'
`;

async function reserveOAuthTransaction(
  { bucketTag, txId, txRecord, ttlMs = env.security.oauthTxTtlMs },
  redisOverride = null,
) {
  if (!BUCKET_TAG_REGEX.test(bucketTag) || !TX_ID_REGEX.test(txId)) {
    throw new Error('Invalid bucketTag or txId format.');
  }
  const client = redisOverride || (await getRedisClient());
  const nowMs = Date.now();
  const expiresAtMs = txRecord.expiresAtMs || nowMs + ttlMs;
  return client.eval(LUA_RESERVE_OAUTH_TX, {
    keys: [buildOAuthIndexKey(bucketTag), buildOAuthTxKey(bucketTag, txId)],
    arguments: [
      txId,
      JSON.stringify(txRecord),
      String(nowMs),
      String(expiresAtMs),
      String(env.security.oauthMaxActiveTx),
      String(ttlMs),
    ],
  });
}

async function claimOAuthConsuming(
  { bucketTag, txId, expectedStateHash, expectedTxSecretHash },
  redisOverride = null,
) {
  if (!BUCKET_TAG_REGEX.test(bucketTag) || !TX_ID_REGEX.test(txId)) {
    return ['INVALID_ARGS'];
  }
  const client = redisOverride || (await getRedisClient());
  return client.eval(LUA_CLAIM_OAUTH_CONSUMING, {
    keys: [buildOAuthTxKey(bucketTag, txId)],
    arguments: [String(Date.now()), expectedStateHash, expectedTxSecretHash],
  });
}

async function releaseOAuthTransaction(
  {
    bucketTag,
    txId,
    requiredStatus,
    terminalStatus,
    expectedStateHash = '',
    expectedTxSecretHash = '',
  },
  redisOverride = null,
) {
  if (
    !BUCKET_TAG_REGEX.test(bucketTag) ||
    !TX_ID_REGEX.test(txId) ||
    !/^[a-f0-9]{64}$/.test(String(expectedStateHash)) ||
    !/^[a-f0-9]{64}$/.test(String(expectedTxSecretHash))
  ) {
    return 'INVALID_ARGS';
  }
  const client = redisOverride || (await getRedisClient());
  return client.eval(LUA_RELEASE_OAUTH_TX, {
    keys: [buildOAuthIndexKey(bucketTag), buildOAuthTxKey(bucketTag, txId)],
    arguments: [
      txId,
      bucketTag,
      requiredStatus,
      terminalStatus,
      String(Date.now()),
      expectedStateHash,
      expectedTxSecretHash,
    ],
  });
}

async function commitPendingSignupFromCallback(
  { bucketTag, txId, signupId, pendingRecord },
  redisOverride = null,
) {
  if (!BUCKET_TAG_REGEX.test(bucketTag) || !TX_ID_REGEX.test(txId) || !TX_ID_REGEX.test(signupId)) {
    return 'INVALID_ARGS';
  }
  const client = redisOverride || (await getRedisClient());
  const nowMs = Date.now();
  return client.eval(LUA_COMMIT_PENDING_SIGNUP, {
    keys: [
      buildOAuthIndexKey(bucketTag),
      buildOAuthTxKey(bucketTag, txId),
      buildPendingIndexKey(bucketTag),
      buildPendingKey(bucketTag, signupId),
    ],
    arguments: [
      txId,
      signupId,
      bucketTag,
      JSON.stringify(pendingRecord),
      String(nowMs),
      String(pendingRecord.expiresAtMs),
      String(env.security.pendingMaxActiveTx),
      String(env.security.pendingSignupTtlMs),
    ],
  });
}

async function getPendingRecord({ bucketTag, signupId }, redisOverride = null) {
  if (!BUCKET_TAG_REGEX.test(bucketTag) || !TX_ID_REGEX.test(signupId)) {
    return null;
  }
  const client = redisOverride || (await getRedisClient());
  const key = buildPendingKey(bucketTag, signupId);
  const raw = await client.get(key);
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

module.exports = {
  TX_ID_REGEX,
  BUCKET_TAG_REGEX,
  buildOAuthTxKey,
  buildOAuthIndexKey,
  buildPendingKey,
  buildPendingIndexKey,
  MIN_BROWSER_QUOTA_ROTATION_INTERVAL_MS,
  deriveBucketTag,
  parseBucketCookieValue,
  reserveOAuthTransaction,
  claimOAuthConsuming,
  releaseOAuthTransaction,
  commitPendingSignupFromCallback,
  getPendingRecord,
  LUA_RESERVE_OAUTH_TX,
  LUA_CLAIM_OAUTH_CONSUMING,
  LUA_RELEASE_OAUTH_TX,
  LUA_COMMIT_PENDING_SIGNUP,
};
