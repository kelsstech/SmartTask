
const path = require('node:path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

function parsePort(rawPort) {
  if (rawPort === undefined || rawPort === '') {
    return 5000;
  }

  const parsed = Number(rawPort);

  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(
      `Invalid PORT environment variable: "${rawPort}". Expected an integer between 1 and 65535.`,
    );
  }

  return parsed;
}

function isLoopbackOrLocalhostHostname(hostname) {
  const bare = String(hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');

  return (
    bare === 'localhost' ||
    bare.endsWith('.localhost') ||
    /^127\.(?:[0-9]{1,3}\.){2}[0-9]{1,3}$/.test(bare) ||
    bare === '::1' ||
    /^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(bare)
  );
}

function parseFrontendOrigins(rawOrigins, { isProduction = false } = {}) {
  const hasExplicitOrigins = Boolean(rawOrigins && rawOrigins.trim() !== '');
  if (isProduction && !hasExplicitOrigins) {
    throw new Error('FRONTEND_URL must be explicitly set in production.');
  }

  const source = hasExplicitOrigins ? rawOrigins : 'http://localhost:5173';

  const entries = source
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

  if (entries.length === 0) {
    throw new Error('FRONTEND_URL must specify at least one valid origin.');
  }

  const normalizedOrigins = [];

  for (const entry of entries) {
    if (entry === '*' || entry.includes('*')) {
      throw new Error(
        `FRONTEND_URL cannot contain wildcard origin "${entry}" when credentials are enabled.`,
      );
    }

    let parsed;

    try {
      parsed = new URL(entry);
    } catch {
      throw new Error(`Invalid origin in FRONTEND_URL: "${entry}".`);
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(
        `Unsupported protocol in FRONTEND_URL origin: "${entry}". Expected http or https.`,
      );
    }

    if (isProduction && parsed.protocol !== 'https:') {
      throw new Error(
        'FRONTEND_URL origins in production must use the https protocol.',
      );
    }

    if (isProduction && isLoopbackOrLocalhostHostname(parsed.hostname)) {
      throw new Error(
        'FRONTEND_URL origins in production cannot use localhost or loopback addresses.',
      );
    }

    if (parsed.username !== '' || parsed.password !== '' || entry.includes('@')) {
      throw new Error(
        `FRONTEND_URL origin must not contain credentials: "${entry}".`,
      );
    }

    if (parsed.pathname !== '/') {
      throw new Error(
        `FRONTEND_URL origin must not contain a path other than "/": "${entry}".`,
      );
    }

    if (parsed.search !== '' || entry.includes('?')) {
      throw new Error(
        `FRONTEND_URL origin must not contain a query string: "${entry}".`,
      );
    }

    if (parsed.hash !== '' || entry.includes('#')) {
      throw new Error(
        `FRONTEND_URL origin must not contain a fragment: "${entry}".`,
      );
    }

    if (!normalizedOrigins.includes(parsed.origin)) {
      normalizedOrigins.push(parsed.origin);
    }
  }

  return normalizedOrigins;
}

const ALLOWED_NODE_ENVS = Object.freeze(['development', 'test', 'production']);

function parseNodeEnv(rawNodeEnv) {
  if (rawNodeEnv === undefined) {
    return 'development';
  }

  if (typeof rawNodeEnv !== 'string') {
    throw new Error(
      'Invalid NODE_ENV environment variable. Expected one of: development, test, production.',
    );
  }

  const normalized = rawNodeEnv.trim().toLowerCase();
  if (!ALLOWED_NODE_ENVS.includes(normalized)) {
    throw new Error(
      'Invalid NODE_ENV environment variable. Expected one of: development, test, production.',
    );
  }

  return normalized;
}

const ALLOWED_DATABASES_BY_ENV = Object.freeze({
  development: 'smarttask_dev',
  test: 'smarttask_test',
});

function parsePositiveInt(
  rawValue,
  defaultValue,
  name,
  min = 1,
  max = Number.MAX_SAFE_INTEGER,
) {
  if (rawValue === undefined || rawValue === '') {
    return defaultValue;
  }

  const parsed = Number(rawValue);

  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(
      `Invalid ${name} environment variable: expected integer between ${min} and ${max}.`,
    );
  }

  return parsed;
}

function parseOptionalNonEmptyString(rawValue) {
  if (typeof rawValue !== 'string') {
    return '';
  }

  return rawValue.trim();
}

function parseStrictBoolean(rawValue, defaultValue, envName) {
  if (rawValue === undefined) {
    return defaultValue;
  }

  if (typeof rawValue !== 'string') {
    throw new Error(
      `Invalid ${envName} environment variable. Expected "true" or "false".`,
    );
  }

  const normalized = rawValue.trim().toLowerCase();
  if (normalized === '') {
    return defaultValue;
  }

  if (normalized === 'true') {
    return true;
  }

  if (normalized === 'false') {
    return false;
  }

  throw new Error(
    `Invalid ${envName} environment variable. Expected "true" or "false".`,
  );
}

function isValidPemCertificateBundle(text) {
  if (typeof text !== 'string') {
    return false;
  }

  const beginMarker = '-----BEGIN CERTIFICATE-----';
  const endMarker = '-----END CERTIFICATE-----';
  const beginIdx = text.indexOf(beginMarker);
  if (beginIdx === -1) {
    return false;
  }

  const endIdx = text.indexOf(endMarker, beginIdx + beginMarker.length);
  if (endIdx === -1) {
    return false;
  }

  const body = text
    .slice(beginIdx + beginMarker.length, endIdx)
    .replace(/\s+/g, '');

  return body.length > 0 && /^[A-Za-z0-9+/=]+$/.test(body);
}

function parseDbSslCa(rawValue) {
  if (rawValue === undefined) {
    return '';
  }

  if (typeof rawValue !== 'string') {
    throw new Error(
      'DB_SSL_CA must be a valid PEM certificate or base64-encoded PEM certificate.',
    );
  }

  const trimmed = rawValue.trim();
  if (trimmed === '') {
    return '';
  }

  const normalizedPem = trimmed
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\r\n/g, '\n');

  if (isValidPemCertificateBundle(normalizedPem)) {
    return normalizedPem;
  }

  const compact = trimmed.replace(/\s+/g, '');
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(compact) && compact.length % 4 === 0) {
    const decoded = Buffer.from(compact, 'base64')
      .toString('utf8')
      .replace(/\r\n/g, '\n')
      .trim();

    if (isValidPemCertificateBundle(decoded)) {
      return decoded;
    }
  }

  throw new Error(
    'DB_SSL_CA must be a valid PEM certificate or base64-encoded PEM certificate.',
  );
}

function buildDbSslConfig({ sslEnabled, sslRejectUnauthorized, sslCa }) {
  if (!sslEnabled) {
    return null;
  }

  const sslConfig = {
    rejectUnauthorized: sslRejectUnauthorized,
  };

  if (sslCa) {
    sslConfig.ca = sslCa;
  }

  return Object.freeze(sslConfig);
}

function parseVersionedKeyring(rawJson, envName) {
  if (!rawJson || rawJson.trim() === '') {
    return Object.freeze({});
  }

  let parsed;

  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error(
      `${envName} must be valid JSON mapping key version strings to secrets.`,
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${envName} must be a JSON object of versioned keys.`);
  }

  const normalized = {};

  for (const [version, secret] of Object.entries(parsed)) {
    if (!/^[1-9][0-9]{0,3}$/.test(version)) {
      throw new Error(
        `${envName} contains invalid key version "${version}". Expected positive integer string.`,
      );
    }

    if (typeof secret !== 'string' || secret.length < 32) {
      throw new Error(
        `${envName} key version "${version}" must be a string of at least 32 characters.`,
      );
    }

    normalized[version] = secret;
  }

  return Object.freeze(normalized);
}

function parseKeyVersion(rawVersion, keyring, envName) {
  if (!rawVersion || rawVersion.trim() === '') {
    return '';
  }

  const version = rawVersion.trim();

  if (!/^[1-9][0-9]{0,3}$/.test(version)) {
    throw new Error(
      `${envName} must be a positive integer version string.`,
    );
  }

  if (
    Object.keys(keyring).length > 0 &&
    !Object.prototype.hasOwnProperty.call(keyring, version)
  ) {
    throw new Error(
      `${envName} "${version}" does not exist in its corresponding keyring.`,
    );
  }

  return version;
}

function resolveDatabaseName(rawName, targetEnv) {
  const normalizedEnv = parseNodeEnv(targetEnv);

  if (normalizedEnv === 'production') {
    const dbName = typeof rawName === 'string' ? rawName.trim() : '';
    if (!dbName) {
      throw new Error('DB_NAME is required in production and cannot be empty.');
    }

    const lowered = dbName.toLowerCase();
    if (lowered === 'smarttask_dev' || lowered === 'smarttask_test') {
      throw new Error(
        'DB_NAME in production cannot use development or test database names ("smarttask_dev" or "smarttask_test").',
      );
    }

    return dbName;
  }

  const defaultName = ALLOWED_DATABASES_BY_ENV[normalizedEnv];
  const dbName =
    rawName && rawName.trim() !== ''
      ? rawName.trim()
      : defaultName;

  if (normalizedEnv === 'development' && dbName !== 'smarttask_dev') {
    throw new Error(
      'DB_NAME in development is restricted exclusively to "smarttask_dev".',
    );
  }

  if (normalizedEnv === 'test' && dbName !== 'smarttask_test') {
    throw new Error(
      'DB_TEST_NAME / DB_NAME in test is restricted exclusively to "smarttask_test".',
    );
  }

  return dbName;
}

function validateRequiredKeyring(keyring, keyringEnvName, activeVersion, versionEnvName) {
  if (!keyring || Object.keys(keyring).length === 0) {
    throw new Error(`${keyringEnvName} must define at least one valid key in production.`);
  }

  if (!activeVersion) {
    throw new Error(`${versionEnvName} is required in production.`);
  }

  if (!Object.prototype.hasOwnProperty.call(keyring, activeVersion)) {
    throw new Error(
      `${versionEnvName} "${activeVersion}" does not exist in ${keyringEnvName}.`,
    );
  }
}

function resolveEffectiveMailTransport(rawTransport) {
  const normalized =
    typeof rawTransport === 'string' ? rawTransport.trim().toLowerCase() : '';

  if (normalized === '' || normalized === 'gmail' || normalized === 'gmail_oauth') {
    return 'gmail';
  }

  return normalized;
}

function buildEnv(sourceEnv = process.env) {
  const nodeEnv = parseNodeEnv(sourceEnv.NODE_ENV);
  const isProduction = nodeEnv === 'production';
  const isTest = nodeEnv === 'test';

  const dbHost = parseOptionalNonEmptyString(sourceEnv.DB_HOST);
  if (isProduction && !dbHost) {
    throw new Error('DB_HOST is required in production.');
  }

  const dbUser = parseOptionalNonEmptyString(
    isTest
      ? sourceEnv.DB_TEST_USER || sourceEnv.DB_USER
      : sourceEnv.DB_USER,
  );
  if (isProduction && !dbUser) {
    throw new Error('DB_USER is required in production.');
  }

  const dbPassword = isTest
    ? sourceEnv.DB_TEST_PASSWORD ?? sourceEnv.DB_PASSWORD ?? ''
    : sourceEnv.DB_PASSWORD ?? '';
  if (isProduction && (typeof dbPassword !== 'string' || dbPassword.trim() === '')) {
    throw new Error('DB_PASSWORD is required in production.');
  }

  const dbSslEnabled = parseStrictBoolean(sourceEnv.DB_SSL, false, 'DB_SSL');
  const dbSslRejectUnauthorized = parseStrictBoolean(
    sourceEnv.DB_SSL_REJECT_UNAUTHORIZED,
    true,
    'DB_SSL_REJECT_UNAUTHORIZED',
  );
  const dbSslCa = parseDbSslCa(sourceEnv.DB_SSL_CA);
  const dbSsl = buildDbSslConfig({
    sslEnabled: dbSslEnabled,
    sslRejectUnauthorized: dbSslRejectUnauthorized,
    sslCa: dbSslCa,
  });

  if (isProduction && !dbSslEnabled) {
    throw new Error('DB_SSL=true is required in production.');
  }

  if (isProduction && !dbSslRejectUnauthorized) {
    throw new Error('DB_SSL_REJECT_UNAUTHORIZED cannot be false in production.');
  }

  const csrfHmacKeys = parseVersionedKeyring(
    sourceEnv.CSRF_HMAC_KEYS,
    'CSRF_HMAC_KEYS',
  );
  const csrfActiveKeyVersion = parseKeyVersion(
    sourceEnv.CSRF_ACTIVE_KEY_VERSION,
    csrfHmacKeys,
    'CSRF_ACTIVE_KEY_VERSION',
  );

  const browserQuotaHmacKeys = parseVersionedKeyring(
    sourceEnv.BROWSER_QUOTA_HMAC_KEYS,
    'BROWSER_QUOTA_HMAC_KEYS',
  );
  const browserQuotaActiveKeyVersion = parseKeyVersion(
    sourceEnv.BROWSER_QUOTA_ACTIVE_KEY_VERSION,
    browserQuotaHmacKeys,
    'BROWSER_QUOTA_ACTIVE_KEY_VERSION',
  );

  const serverRecoveryKeys = parseVersionedKeyring(
    sourceEnv.SERVER_RECOVERY_KEYS,
    'SERVER_RECOVERY_KEYS',
  );
  const serverRecoveryActiveKeyVersion = parseKeyVersion(
    sourceEnv.SERVER_RECOVERY_ACTIVE_VERSION,
    serverRecoveryKeys,
    'SERVER_RECOVERY_ACTIVE_VERSION',
  );

  const outboxEncryptionKeys = parseVersionedKeyring(
    sourceEnv.OUTBOX_ENCRYPTION_KEYS,
    'OUTBOX_ENCRYPTION_KEYS',
  );
  const outboxActiveKeyVersion = parseKeyVersion(
    sourceEnv.OUTBOX_ACTIVE_KEY_VERSION,
    outboxEncryptionKeys,
    'OUTBOX_ACTIVE_KEY_VERSION',
  );

  const gmailTokenEncryptionKeys = parseVersionedKeyring(
    sourceEnv.GMAIL_TOKEN_ENCRYPTION_KEYS,
    'GMAIL_TOKEN_ENCRYPTION_KEYS',
  );
  const gmailTokenActiveKeyVersion = parseKeyVersion(
    sourceEnv.GMAIL_TOKEN_ACTIVE_KEY_VERSION,
    gmailTokenEncryptionKeys,
    'GMAIL_TOKEN_ACTIVE_KEY_VERSION',
  );

  const proxyTrustHmacKeys = parseVersionedKeyring(
    sourceEnv.PROXY_TRUST_HMAC_KEYS,
    'PROXY_TRUST_HMAC_KEYS',
  );
  const proxyTrustActiveKeyVersion = parseKeyVersion(
    sourceEnv.PROXY_TRUST_ACTIVE_KEY_VERSION,
    proxyTrustHmacKeys,
    'PROXY_TRUST_ACTIVE_KEY_VERSION',
  );

  const mailTransport = resolveEffectiveMailTransport(sourceEnv.MAIL_TRANSPORT);

  if (isProduction) {
    validateRequiredKeyring(
      csrfHmacKeys,
      'CSRF_HMAC_KEYS',
      csrfActiveKeyVersion,
      'CSRF_ACTIVE_KEY_VERSION',
    );
    validateRequiredKeyring(
      outboxEncryptionKeys,
      'OUTBOX_ENCRYPTION_KEYS',
      outboxActiveKeyVersion,
      'OUTBOX_ACTIVE_KEY_VERSION',
    );
    validateRequiredKeyring(
      proxyTrustHmacKeys,
      'PROXY_TRUST_HMAC_KEYS',
      proxyTrustActiveKeyVersion,
      'PROXY_TRUST_ACTIVE_KEY_VERSION',
    );

    if (mailTransport !== 'gmail' && mailTransport !== 'smtp') {
      throw new Error(
        'Invalid MAIL_TRANSPORT environment variable in production. Expected "gmail" or "smtp".',
      );
    }

    if (mailTransport === 'gmail') {
      validateRequiredKeyring(
        gmailTokenEncryptionKeys,
        'GMAIL_TOKEN_ENCRYPTION_KEYS',
        gmailTokenActiveKeyVersion,
        'GMAIL_TOKEN_ACTIVE_KEY_VERSION',
      );
    }
  }

  return Object.freeze({
    nodeEnv,
    isProduction,
    isTest,

    port: parsePort(sourceEnv.PORT),

    mail: Object.freeze({
      transport: mailTransport,
    }),

    frontendOrigins: Object.freeze(
      parseFrontendOrigins(sourceEnv.FRONTEND_URL, { isProduction }),
    ),

    db: Object.freeze({
      host: dbHost || '127.0.0.1',

      port: parsePositiveInt(
        sourceEnv.DB_PORT,
        3306,
        'DB_PORT',
        1,
        65535,
      ),

      name: resolveDatabaseName(
        isTest
          ? sourceEnv.DB_TEST_NAME || sourceEnv.DB_NAME
          : sourceEnv.DB_NAME,
        nodeEnv,
      ),

      user: dbUser,

      password: dbPassword,

      sslEnabled: dbSslEnabled,

      sslRejectUnauthorized: dbSslRejectUnauthorized,

      sslCa: dbSslCa,

      ssl: dbSsl,
    }),

    redis: Object.freeze({
      url: parseOptionalNonEmptyString(sourceEnv.REDIS_URL),

      tlsEnabled:
        String(sourceEnv.REDIS_TLS_ENABLED || '').toLowerCase() === 'true',
    }),

    google: Object.freeze({
      clientId: parseOptionalNonEmptyString(
        sourceEnv.GOOGLE_CLIENT_ID,
      ),

      clientSecret: parseOptionalNonEmptyString(
        sourceEnv.GOOGLE_CLIENT_SECRET,
      ),

      redirectUri: parseOptionalNonEmptyString(
        sourceEnv.GOOGLE_REDIRECT_URI,
      ),
    }),

    security: Object.freeze({
      csrfHmacKeys,

      csrfActiveKeyVersion,

      browserQuotaHmacKeys,

      browserQuotaActiveKeyVersion,

      // PO-approved Item G Option B:
      // minimum 15m operational interval between HMAC key rotations.
      browserQuotaRotationMinIntervalMs: 15 * 60 * 1000,

      serverRecoveryKeys,

      serverRecoveryActiveKeyVersion,

      outboxEncryptionKeys,

      outboxActiveKeyVersion,

      // Dedicated encryption keyring for Gmail OAuth refresh tokens.
      // Kept separate from email outbox encryption keys.
      gmailTokenEncryptionKeys,

      gmailTokenActiveKeyVersion,

      // Signed Vercel-to-Render proxy metadata verification keyring.
      proxyTrustHmacKeys,

      proxyTrustActiveKeyVersion,

      sessionTtlHours: parsePositiveInt(
        sourceEnv.SESSION_TTL_HOURS,
        24 * 7,
        'SESSION_TTL_HOURS',
        1,
        720,
      ),

      anonCsrfTtlSeconds: 3600,
      sessionCsrfTtlSeconds: 3600,
      pendingSignupTtlMs: 600_000,
      oauthTxTtlMs: 300_000,
      bqidTtlSeconds: 30 * 24 * 60 * 60,
      oauthMaxActiveTx: 3,
      pendingMaxActiveTx: 3,

      maxCookieHeaderBytes: parsePositiveInt(
        sourceEnv.MAX_COOKIE_HEADER_BYTES,
        4096,
        'MAX_COOKIE_HEADER_BYTES',
        512,
        16384,
      ),

      maxCookieCount: parsePositiveInt(
        sourceEnv.MAX_COOKIE_COUNT,
        30,
        'MAX_COOKIE_COUNT',
        10,
        100,
      ),
    }),
  });
}

const env = buildEnv(process.env);

module.exports = {
  env,
  buildEnv,
  parseNodeEnv,
  parsePort,
  parseFrontendOrigins,
  parseVersionedKeyring,
  parseKeyVersion,
  parseStrictBoolean,
  parseDbSslCa,
  buildDbSslConfig,
  resolveDatabaseName,
  resolveEffectiveMailTransport,
  isLoopbackOrLocalhostHostname,
};
