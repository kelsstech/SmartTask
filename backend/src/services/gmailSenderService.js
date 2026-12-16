const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { getDb } = require('../database/knex');
const { env } = require('../config/env');
const { normalizeEmail, validateEmail } = require('../validators/authValidators');

const CIPHER_VERSION = 1;
const CIPHER_ALGORITHM = 'aes-256-gcm';
const TABLE_NAME = 'gmail_sender_credentials';
const MAX_SAFE_ERROR_LENGTH = 500;
const DEFAULT_CREDENTIAL_READINESS_CACHE_TTL_MS = 30_000;

const defaultCredentialReadinessCache = {
  current: null,
  inFlight: null,
};

function invalidateGmailCredentialReadinessCache(targetCache = defaultCredentialReadinessCache) {
  targetCache.current = null;
}

function recordGmailCredentialReadiness(
  { ok, status, code = null },
  { nowFn = () => Date.now(), targetCache = defaultCredentialReadinessCache } = {},
) {
  targetCache.current = {
    ok: Boolean(ok),
    status,
    code: code || null,
    checkedAtMs: nowFn(),
  };
  return targetCache.current;
}

function getCachedGmailCredentialReadiness({
  cacheTtlMs = DEFAULT_CREDENTIAL_READINESS_CACHE_TTL_MS,
  nowFn = () => Date.now(),
  targetCache = defaultCredentialReadinessCache,
} = {}) {
  if (!targetCache.current) {
    return null;
  }
  if (nowFn() - targetCache.current.checkedAtMs >= cacheTtlMs) {
    targetCache.current = null;
    return null;
  }
  return {
    ok: targetCache.current.ok,
    status: targetCache.current.status,
    code: targetCache.current.code,
  };
}

const TRANSIENT_NETWORK_CODES = new Set([
  'ETIMEDOUT',
  'ESOCKETTIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
]);

const PERMANENT_OAUTH_ERRORS = new Set([
  'invalid_grant',
  'invalid_client',
  'unauthorized_client',
  'unsupported_grant_type',
  'invalid_scope',
  'access_denied',
]);

const TRANSIENT_OAUTH_ERRORS = new Set([
  'temporarily_unavailable',
  'server_error',
]);

const TRANSIENT_GMAIL_REASONS = new Set([
  'ratelimitexceeded',
  'userratelimitexceeded',
  'quotaexceeded',
  'dailylimitexceeded',
  'backenderror',
  'sharingratelimitexceeded',
]);

function deriveGmailTokenKey(secret, keyVersion) {
  return crypto
    .createHash('sha256')
    .update(`st_gmail_token_enc:v${keyVersion}:${secret}`, 'utf8')
    .digest();
}

function resolveGmailTokenKey(
  version = null,
  securityConfig = env.security,
) {
  const keyring = securityConfig.gmailTokenEncryptionKeys || {};
  const targetVersion = version
    ? String(version)
    : securityConfig.gmailTokenActiveKeyVersion;

  const secret = targetVersion ? keyring[targetVersion] : null;

  if (!targetVersion || !secret) {
    const error = new Error(
      'Gmail token encryption keyring is not configured.',
    );
    error.statusCode = 503;
    error.code = 'GMAIL_TOKEN_KEYRING_UNAVAILABLE';
    throw error;
  }

  return {
    keyVersion: targetVersion,
    keyBytes: deriveGmailTokenKey(secret, targetVersion),
  };
}

function buildGmailTokenAad(accountEmail) {
  return Buffer.from(
    `gmail_sender_credentials:v${CIPHER_VERSION}:${normalizeEmail(accountEmail)}`,
    'utf8',
  );
}

function encryptGmailRefreshToken(
  { accountEmail, refreshToken },
  securityConfig = env.security,
) {
  const normalizedEmail = normalizeEmail(accountEmail);
  const token = String(refreshToken || '');

  if (!normalizedEmail || !token.trim()) {
    const error = new Error('Gmail account email and refresh token are required.');
    error.code = 'GMAIL_TOKEN_INPUT_INVALID';
    throw error;
  }

  const { keyVersion, keyBytes } = resolveGmailTokenKey(
    null,
    securityConfig,
  );

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(
    CIPHER_ALGORITHM,
    keyBytes,
    iv,
  );

  cipher.setAAD(buildGmailTokenAad(normalizedEmail));

  const encrypted = Buffer.concat([
    cipher.update(Buffer.from(token, 'utf8')),
    cipher.final(),
  ]);

  return {
    keyVersion,
    encryptedRefreshToken: JSON.stringify({
      v: CIPHER_VERSION,
      alg: CIPHER_ALGORITHM,
      iv: iv.toString('base64url'),
      tag: cipher.getAuthTag().toString('base64url'),
      ciphertext: encrypted.toString('base64url'),
    }),
  };
}

function decryptGmailRefreshToken(
  { accountEmail, encryptedRefreshToken, keyVersion },
  securityConfig = env.security,
) {
  if (!encryptedRefreshToken) {
    const error = new Error('Encrypted Gmail refresh token is unavailable.');
    error.code = 'GMAIL_TOKEN_UNAVAILABLE';
    throw error;
  }

  let envelope;

  try {
    envelope = JSON.parse(encryptedRefreshToken);
  } catch {
    const error = new Error('Malformed Gmail token envelope.');
    error.code = 'GMAIL_TOKEN_CORRUPT';
    throw error;
  }

  if (
    !envelope ||
    envelope.v !== CIPHER_VERSION ||
    envelope.alg !== CIPHER_ALGORITHM ||
    !envelope.iv ||
    !envelope.tag ||
    !envelope.ciphertext ||
    !keyVersion
  ) {
    const error = new Error('Unsupported Gmail token envelope.');
    error.code = 'GMAIL_TOKEN_CORRUPT';
    throw error;
  }

  const { keyBytes } = resolveGmailTokenKey(keyVersion, securityConfig);

  try {
    const decipher = crypto.createDecipheriv(
      CIPHER_ALGORITHM,
      keyBytes,
      Buffer.from(envelope.iv, 'base64url'),
    );

    decipher.setAAD(buildGmailTokenAad(accountEmail));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64url'));

    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, 'base64url')),
      decipher.final(),
    ]);

    const token = decrypted.toString('utf8');

    if (!token) {
      throw new Error('Empty token');
    }

    return token;
  } catch {
    const error = new Error('Gmail token authentication or decryption failed.');
    error.code = 'GMAIL_TOKEN_DECRYPT_FAILED';
    throw error;
  }
}

async function saveGmailSenderCredentials(
  { accountEmail, refreshToken },
  { dbOverride = null, securityConfig = env.security } = {},
) {
  const normalizedEmail = normalizeEmail(accountEmail);

  if (!normalizedEmail) {
    const error = new Error('A valid Gmail sender email is required.');
    error.code = 'GMAIL_ACCOUNT_EMAIL_INVALID';
    throw error;
  }

  const encrypted = encryptGmailRefreshToken(
    {
      accountEmail: normalizedEmail,
      refreshToken,
    },
    securityConfig,
  );

  const db = dbOverride || getDb();

  await db(TABLE_NAME)
    .insert({
      id: 1,
      account_email: normalizedEmail,
      encrypted_refresh_token: encrypted.encryptedRefreshToken,
      key_version: encrypted.keyVersion,
    })
    .onConflict('id')
    .merge({
      account_email: normalizedEmail,
      encrypted_refresh_token: encrypted.encryptedRefreshToken,
      key_version: encrypted.keyVersion,
      updated_at: db.fn.now(3),
    });

  if (!dbOverride) {
    recordGmailCredentialReadiness({ ok: true, status: 'configured', code: null });
  }

  return {
    saved: true,
    accountEmail: normalizedEmail,
    keyVersion: encrypted.keyVersion,
  };
}

async function getGmailSenderCredentials({
  dbOverride = null,
  securityConfig = env.security,
} = {}) {
  const db = dbOverride || getDb();

  const row = await db(TABLE_NAME)
    .select(
      'account_email',
      'encrypted_refresh_token',
      'key_version',
    )
    .where({ id: 1 })
    .first();

  if (!row) {
    if (!dbOverride) {
      recordGmailCredentialReadiness({
        ok: false,
        status: 'missing',
        code: 'GMAIL_CREDENTIALS_MISSING',
      });
    }
    return null;
  }

  let refreshToken;
  try {
    refreshToken = decryptGmailRefreshToken(
      {
        accountEmail: row.account_email,
        encryptedRefreshToken: row.encrypted_refresh_token,
        keyVersion: row.key_version,
      },
      securityConfig,
    );
  } catch (err) {
    if (!dbOverride) {
      recordGmailCredentialReadiness({
        ok: false,
        status: 'invalid',
        code: err?.code || 'GMAIL_TOKEN_DECRYPT_FAILED',
      });
    }
    throw err;
  }

  if (!dbOverride) {
    recordGmailCredentialReadiness({ ok: true, status: 'configured', code: null });
  }

  return {
    accountEmail: row.account_email,
    refreshToken,
  };
}

async function checkGmailSenderCredentialsReadiness({
  dbOverride = null,
  securityConfig = env.security,
  cacheTtlMs = DEFAULT_CREDENTIAL_READINESS_CACHE_TTL_MS,
  forceRefresh = false,
  nowFn = () => Date.now(),
  getGmailSenderCredentialsFn = getGmailSenderCredentials,
  readinessCache = null,
} = {}) {
  const hasExplicitCache = Boolean(readinessCache && typeof readinessCache === 'object');
  const activeCache = hasExplicitCache ? readinessCache : defaultCredentialReadinessCache;
  const canUseCache =
    hasExplicitCache ||
    (!dbOverride &&
      securityConfig === env.security &&
      getGmailSenderCredentialsFn === getGmailSenderCredentials);

  if (canUseCache && !forceRefresh) {
    const cached = getCachedGmailCredentialReadiness({
      cacheTtlMs,
      nowFn,
      targetCache: activeCache,
    });
    if (cached) {
      return cached;
    }
    if (activeCache.inFlight) {
      return activeCache.inFlight;
    }
  }

  const runProbe = (async () => {
    try {
      const credentials = await getGmailSenderCredentialsFn({
        dbOverride,
        securityConfig,
      });

      if (!credentials || !credentials.accountEmail || !credentials.refreshToken) {
        const result = {
          ok: false,
          status: 'missing',
          code: 'GMAIL_CREDENTIALS_MISSING',
        };
        if (canUseCache) {
          recordGmailCredentialReadiness(result, { nowFn, targetCache: activeCache });
        }
        return result;
      }

      const result = { ok: true, status: 'configured', code: null };
      if (canUseCache) {
        recordGmailCredentialReadiness(result, { nowFn, targetCache: activeCache });
      }
      return result;
    } catch (err) {
      const errCode = typeof err?.code === 'string' ? err.code : '';
      if (errCode.startsWith('GMAIL_TOKEN_')) {
        const result = {
          ok: false,
          status: 'invalid',
          code: errCode,
        };
        if (canUseCache) {
          recordGmailCredentialReadiness(result, { nowFn, targetCache: activeCache });
        }
        return result;
      }

      return {
        ok: false,
        status: 'unavailable',
        code: 'DATABASE_UNAVAILABLE',
      };
    }
  })();

  if (canUseCache) {
    activeCache.inFlight = runProbe.finally(() => {
      activeCache.inFlight = null;
    });
    return activeCache.inFlight;
  }

  return runProbe;
}

function getGmailOAuthClientPath(customPath = null) {
  if (typeof customPath === 'string' && customPath.trim()) {
    return customPath.trim();
  }
  const localAppData =
    typeof process.env.LOCALAPPDATA === 'string' && process.env.LOCALAPPDATA.trim()
      ? process.env.LOCALAPPDATA.trim()
      : os.homedir();
  return path.join(localAppData, 'SmartTask', 'gmail-oauth-client.json');
}

function parseGmailOAuthClientJsonString(rawJson) {
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      code: 'GMAIL_OAUTH_CLIENT_INVALID',
      message: 'Gmail OAuth client configuration is invalid.',
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      code: 'GMAIL_OAUTH_CLIENT_INVALID',
      message: 'Gmail OAuth client configuration is invalid.',
    };
  }

  const client =
    parsed.installed && typeof parsed.installed === 'object' && !Array.isArray(parsed.installed)
      ? parsed.installed
      : parsed.web && typeof parsed.web === 'object' && !Array.isArray(parsed.web)
        ? parsed.web
        : null;

  if (!client) {
    return {
      ok: false,
      code: 'GMAIL_OAUTH_CLIENT_INVALID',
      message: 'Gmail OAuth client configuration is incomplete.',
    };
  }

  const clientId =
    typeof client.client_id === 'string' ? client.client_id.trim() : '';
  const clientSecret =
    typeof client.client_secret === 'string' ? client.client_secret.trim() : '';

  if (!clientId || !clientSecret) {
    return {
      ok: false,
      code: 'GMAIL_OAUTH_CLIENT_INVALID',
      message: 'Gmail OAuth client configuration is incomplete.',
    };
  }

  if (client.redirect_uris !== undefined && !Array.isArray(client.redirect_uris)) {
    return {
      ok: false,
      code: 'GMAIL_OAUTH_CLIENT_INVALID',
      message: 'Gmail OAuth client configuration is invalid.',
    };
  }

  const redirectUri = Array.isArray(client.redirect_uris)
    ? client.redirect_uris.find((entry) => typeof entry === 'string' && entry.trim())?.trim() || ''
    : '';

  return {
    ok: true,
    clientId,
    clientSecret,
    redirectUri,
  };
}

function readGmailOAuthClientFile(targetPath, fsModule = fs) {
  if (!fsModule.existsSync(targetPath)) {
    return {
      ok: false,
      code: 'GMAIL_OAUTH_CLIENT_MISSING',
      message: 'Gmail OAuth client configuration file was not found.',
    };
  }

  let rawContent;
  try {
    rawContent = fsModule.readFileSync(targetPath, 'utf8');
  } catch {
    return {
      ok: false,
      code: 'GMAIL_OAUTH_CLIENT_INVALID',
      message: 'Gmail OAuth client configuration file is invalid.',
    };
  }

  return parseGmailOAuthClientJsonString(rawContent);
}

function readGmailOAuthClientConfig({
  credentialsPath = null,
  clientConfigJson = undefined,
  fsModule = fs,
} = {}) {
  const hasExplicitPath =
    typeof credentialsPath === 'string' && credentialsPath.trim() !== '';

  if (hasExplicitPath) {
    return readGmailOAuthClientFile(credentialsPath.trim(), fsModule);
  }

  if (clientConfigJson !== undefined && clientConfigJson !== null) {
    if (typeof clientConfigJson !== 'string') {
      return {
        ok: false,
        code: 'GMAIL_OAUTH_CLIENT_INVALID',
        message: 'Gmail OAuth client configuration is invalid.',
      };
    }

    const trimmedInjected = clientConfigJson.trim();
    if (trimmedInjected !== '') {
      return parseGmailOAuthClientJsonString(trimmedInjected);
    }
  }

  const rawEnvJson =
    typeof process.env.GMAIL_OAUTH_CLIENT_JSON === 'string'
      ? process.env.GMAIL_OAUTH_CLIENT_JSON.trim()
      : '';

  if (rawEnvJson !== '') {
    return parseGmailOAuthClientJsonString(rawEnvJson);
  }

  return readGmailOAuthClientFile(getGmailOAuthClientPath(null), fsModule);
}

function requireGmailOAuthClientConfig(options = {}) {
  const config = readGmailOAuthClientConfig(options);
  if (!config.ok) {
    const err = new Error(config.message);
    err.code = config.code;
    err.permanent = true;
    err.statusCode = 503;
    throw err;
  }
  return config;
}

function sanitizeGmailErrorText(rawValue) {
  const raw = String(rawValue || 'Gmail delivery failed.');
  return raw
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(
      /\b(refresh_token|access_token|id_token|client_secret|token|secret|code|password|key)=([^&\s"']+)/gi,
      '$1=[REDACTED]',
    )
    .replace(
      /"(refresh_token|access_token|id_token|client_secret)"\s*:\s*"[^"]*"/gi,
      '"$1":"[REDACTED]"',
    )
    .replace(
      /https:\/\/accounts\.google\.com\/o\/oauth2[^\s"']*/gi,
      '[REDACTED_AUTH_URL]',
    )
    .slice(0, MAX_SAFE_ERROR_LENGTH);
}

function createClassifiedError(message, { code, statusCode = null, permanent = false }) {
  const err = new Error(sanitizeGmailErrorText(message));
  err.code = code;
  err.permanent = Boolean(permanent);
  if (Number.isInteger(statusCode)) {
    err.statusCode = statusCode;
  }
  return err;
}

function classifyGmailSendError(error) {
  if (error?.code && typeof error.code === 'string' && error.code.startsWith('GMAIL_')) {
    return createClassifiedError(error.message || 'Gmail delivery failed.', {
      code: error.code,
      statusCode: error.statusCode || null,
      permanent: Boolean(error.permanent),
    });
  }

  if (error?.code && typeof error.code === 'string' && error.code.startsWith('EMAIL_')) {
    return createClassifiedError(error.message || 'Email message formatting failed.', {
      code: error.code,
      statusCode: error.statusCode || 400,
      permanent: true,
    });
  }

  const netCode = typeof error?.code === 'string' ? error.code.toUpperCase() : '';
  const httpStatusCandidate = Number(
    error?.response?.status ?? error?.status ?? (typeof error?.code === 'number' ? error.code : NaN),
  );
  const httpStatus = Number.isInteger(httpStatusCandidate) ? httpStatusCandidate : null;

  const responseData = error?.response?.data;
  const oauthError =
    typeof responseData?.error === 'string' ? responseData.error.trim().toLowerCase() : '';
  const apiReasonRaw =
    responseData?.error?.errors?.[0]?.reason ||
    error?.errors?.[0]?.reason ||
    '';
  const apiReason = String(apiReasonRaw).trim().toLowerCase();

  if (PERMANENT_OAUTH_ERRORS.has(oauthError)) {
    return createClassifiedError(
      `Gmail OAuth authorization failed (${oauthError}). Re-authorization is required.`,
      {
        code: `GMAIL_OAUTH_${oauthError.toUpperCase()}`,
        statusCode: httpStatus || 401,
        permanent: true,
      },
    );
  }

  if (TRANSIENT_OAUTH_ERRORS.has(oauthError)) {
    return createClassifiedError(
      `Gmail OAuth token endpoint is temporarily unavailable (${oauthError}).`,
      {
        code: 'GMAIL_OAUTH_TRANSIENT_ERROR',
        statusCode: httpStatus || 503,
        permanent: false,
      },
    );
  }

  if (TRANSIENT_NETWORK_CODES.has(netCode)) {
    return createClassifiedError(
      `Transient network error while contacting Gmail API (${netCode}).`,
      {
        code: `GMAIL_NETWORK_${netCode}`,
        statusCode: 503,
        permanent: false,
      },
    );
  }

  if (httpStatus === 429 || (httpStatus !== null && httpStatus >= 500 && httpStatus < 600)) {
    return createClassifiedError(
      `Gmail API returned a temporary error (HTTP ${httpStatus}).`,
      {
        code: httpStatus === 429 ? 'GMAIL_API_RATE_LIMITED' : 'GMAIL_API_TRANSIENT_ERROR',
        statusCode: httpStatus,
        permanent: false,
      },
    );
  }

  if (httpStatus === 403) {
    if (TRANSIENT_GMAIL_REASONS.has(apiReason)) {
      return createClassifiedError(
        `Gmail API quota or rate limit exceeded (${apiReason}).`,
        {
          code: 'GMAIL_API_RATE_LIMITED',
          statusCode: 403,
          permanent: false,
        },
      );
    }

    return createClassifiedError(
      apiReason
        ? `Gmail API permission error (${apiReason}).`
        : 'Gmail API request was forbidden due to permissions or API configuration.',
      {
        code: 'GMAIL_API_FORBIDDEN',
        statusCode: 403,
        permanent: true,
      },
    );
  }

  if (httpStatus === 401) {
    return createClassifiedError(
      'Gmail API authorization was rejected. Re-authorization is required.',
      {
        code: 'GMAIL_API_UNAUTHORIZED',
        statusCode: 401,
        permanent: true,
      },
    );
  }

  if (httpStatus === 400 || httpStatus === 404) {
    return createClassifiedError(
      apiReason
        ? `Gmail API rejected the message request (${apiReason}).`
        : `Gmail API rejected the message request (HTTP ${httpStatus}).`,
      {
        code: 'GMAIL_API_BAD_REQUEST',
        statusCode: httpStatus,
        permanent: true,
      },
    );
  }

  if (
    netCode === 'DATABASE_UNAVAILABLE' ||
    netCode === 'ER_LOCK_DEADLOCK' ||
    netCode === 'ER_LOCK_WAIT_TIMEOUT' ||
    netCode === 'PROTOCOL_CONNECTION_LOST'
  ) {
    return createClassifiedError(
      'Database temporarily unavailable while loading Gmail sender credentials.',
      {
        code: netCode,
        statusCode: 503,
        permanent: false,
      },
    );
  }

  return createClassifiedError(
    error?.message || 'Gmail API delivery failed due to a temporary error.',
    {
      code: netCode || 'GMAIL_SEND_FAILED',
      statusCode: httpStatus || 503,
      permanent: false,
    },
  );
}

function assertSingleLineHeaderValue(value, fieldName) {
  const str = String(value ?? '').trim();
  if (!str || /[\r\n\0]/.test(str)) {
    const err = new Error(`Invalid email header value for "${fieldName}".`);
    err.code = 'EMAIL_HEADER_INVALID';
    err.permanent = true;
    throw err;
  }
  return str;
}

function formatMimeSubject(subject) {
  const safe = assertSingleLineHeaderValue(subject, 'Subject');
  if (/^[\x20-\x7E]+$/.test(safe)) {
    return safe;
  }
  return `=?UTF-8?B?${Buffer.from(safe, 'utf8').toString('base64')}?=`;
}

function wrapBase64Lines(inputBuffer) {
  const encoded = Buffer.from(inputBuffer, 'utf8').toString('base64');
  const lines = [];
  for (let i = 0; i < encoded.length; i += 76) {
    lines.push(encoded.slice(i, i + 76));
  }
  return lines.join('\r\n');
}

function buildGmailRawMessage({ from, to, subject, text, html }) {
  const fromCheck = validateEmail(assertSingleLineHeaderValue(from, 'From'));
  const toCheck = validateEmail(assertSingleLineHeaderValue(to, 'To'));
  if (!fromCheck.ok || !toCheck.ok) {
    const err = new Error('Valid sender and recipient email addresses are required.');
    err.code = 'EMAIL_ADDRESS_INVALID';
    err.permanent = true;
    throw err;
  }
  const safeFrom = fromCheck.value;
  const safeTo = toCheck.value;

  const encodedSubject = formatMimeSubject(subject);
  const hasText = typeof text === 'string' && text.length > 0;
  const hasHtml = typeof html === 'string' && html.length > 0;

  if (!hasText && !hasHtml) {
    const err = new Error('Email content must include text or HTML body.');
    err.code = 'EMAIL_BODY_EMPTY';
    err.permanent = true;
    throw err;
  }

  const headers = [
    `From: SmartTask <${safeFrom}>`,
    `To: ${safeTo}`,
    `Subject: ${encodedSubject}`,
    'MIME-Version: 1.0',
  ];

  let mimeDocument;
  if (hasText && hasHtml) {
    const boundary = `st_alt_${crypto.randomBytes(16).toString('hex')}`;
    mimeDocument = [
      ...headers,
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64Lines(text),
      '',
      `--${boundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64Lines(html),
      '',
      `--${boundary}--`,
      '',
    ].join('\r\n');
  } else {
    const contentType = hasHtml
      ? 'Content-Type: text/html; charset="UTF-8"'
      : 'Content-Type: text/plain; charset="UTF-8"';
    mimeDocument = [
      ...headers,
      contentType,
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64Lines(hasHtml ? html : text),
      '',
    ].join('\r\n');
  }

  return Buffer.from(mimeDocument, 'utf8').toString('base64url');
}

function loadGoogleapisPackage(googleapisModule = null) {
  if (googleapisModule) {
    return googleapisModule;
  }
  try {
    return require('googleapis');
  } catch {
    const err = new Error('Package "googleapis" is not installed.');
    err.code = 'GMAIL_PACKAGE_MISSING';
    err.statusCode = 503;
    err.permanent = true;
    throw err;
  }
}

async function sendEmailWithGmail(
  mailOptions,
  {
    dbOverride = null,
    securityConfig = env.security,
    gmailClientPath = null,
    gmailClientJson = undefined,
    fsModule = fs,
    googleapisModule = null,
    getGmailSenderCredentialsFn = getGmailSenderCredentials,
  } = {},
) {
  const pkg = loadGoogleapisPackage(googleapisModule);
  const google = pkg?.google || pkg;
  if (!google?.auth?.OAuth2 || typeof google?.gmail !== 'function') {
    throw createClassifiedError('Invalid "googleapis" module provided.', {
      code: 'GMAIL_PACKAGE_MISSING',
      statusCode: 503,
      permanent: true,
    });
  }

  const clientConfig = requireGmailOAuthClientConfig({
    credentialsPath: gmailClientPath,
    clientConfigJson: gmailClientJson,
    fsModule,
  });

  let credentials;
  try {
    credentials = await getGmailSenderCredentialsFn({
      dbOverride,
      securityConfig,
    });
  } catch (err) {
    if (err?.code && String(err.code).startsWith('GMAIL_TOKEN_')) {
      throw createClassifiedError(err.message, {
        code: err.code,
        statusCode: err.statusCode || 503,
        permanent: true,
      });
    }
    throw classifyGmailSendError(err);
  }

  if (!credentials || !credentials.accountEmail || !credentials.refreshToken) {
    throw createClassifiedError(
      'Gmail sender credentials are not configured.',
      {
        code: 'GMAIL_CREDENTIALS_MISSING',
        statusCode: 503,
        permanent: false,
      },
    );
  }

  const raw = buildGmailRawMessage({
    from: credentials.accountEmail,
    to: mailOptions?.to,
    subject: mailOptions?.subject,
    text: mailOptions?.text,
    html: mailOptions?.html,
  });

  const oauth2Client = new google.auth.OAuth2({
    clientId: clientConfig.clientId,
    clientSecret: clientConfig.clientSecret,
    ...(clientConfig.redirectUri ? { redirectUri: clientConfig.redirectUri } : {}),
  });
  oauth2Client.setCredentials({
    refresh_token: credentials.refreshToken,
  });

  const gmail = google.gmail({
    version: 'v1',
    auth: oauth2Client,
  });

  try {
    const response = await gmail.users.messages.send({
      userId: 'me',
      requestBody: { raw },
    });
    return {
      provider: 'gmail',
      messageId: response?.data?.id || null,
    };
  } catch (err) {
    throw classifyGmailSendError(err);
  }
}

function createGmailTransport(options = {}) {
  return {
    sendMail(mailOptions) {
      return sendEmailWithGmail(mailOptions, options);
    },
  };
}

module.exports = {
  encryptGmailRefreshToken,
  decryptGmailRefreshToken,
  saveGmailSenderCredentials,
  getGmailSenderCredentials,
  checkGmailSenderCredentialsReadiness,
  getCachedGmailCredentialReadiness,
  invalidateGmailCredentialReadinessCache,
  getGmailOAuthClientPath,
  readGmailOAuthClientConfig,
  sanitizeGmailErrorText,
  classifyGmailSendError,
  buildGmailRawMessage,
  sendEmailWithGmail,
  createGmailTransport,
};