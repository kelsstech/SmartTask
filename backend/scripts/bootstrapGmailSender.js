'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline/promises');

const { env } = require('../src/config/env');
const { destroyDb, getDb, isDatabaseConfigured } = require('../src/database/knex');
const {
  decryptGmailRefreshToken,
  encryptGmailRefreshToken,
  readGmailOAuthClientConfig,
  sanitizeGmailErrorText,
  saveGmailSenderCredentials,
} = require('../src/services/gmailSenderService');
const { normalizeEmail, validateEmail } = require('../src/validators/authValidators');

const SCOPES = Object.freeze(['https://www.googleapis.com/auth/gmail.send']);
const CALLBACK_PATH = '/oauth2callback';
const OAUTH_TIMEOUT_MS = 5 * 60 * 1000;
const SEALED_BUNDLE_VERSION = 1;

const FORBIDDEN_SECRET_FLAGS = new Set([
  '--refresh-token',
  '--token',
  '--secret',
  '--password',
  '--client-secret',
  '--encryption-key',
  '--access-token',
  '--code',
]);

const ALLOWED_FLAGS_BY_MODE = Object.freeze({
  authorize: new Set(['--out', '--email']),
  seed: new Set(['--sealed-file', '--sealed-stdin', '--interactive']),
});

function createCliError(code, message) {
  const err = new Error(sanitizeGmailErrorText(message));
  err.code = code;
  return err;
}

function parseCliArgs(argv = process.argv.slice(2)) {
  if (!Array.isArray(argv) || argv.length === 0) {
    throw createCliError(
      'CLI_USAGE_ERROR',
      'Subcommand required: "authorize" or "seed".',
    );
  }

  const [mode, ...rest] = argv;
  if (mode !== 'authorize' && mode !== 'seed') {
    throw createCliError(
      'CLI_USAGE_ERROR',
      'Unsupported subcommand. Expected "authorize" or "seed".',
    );
  }

  const allowedFlags = ALLOWED_FLAGS_BY_MODE[mode];
  const flags = {};

  for (const rawArg of rest) {
    if (typeof rawArg !== 'string' || !rawArg.startsWith('--')) {
      throw createCliError(
        'CLI_USAGE_ERROR',
        'Unexpected positional argument. Use explicit --flag=value options.',
      );
    }

    const eqIdx = rawArg.indexOf('=');
    const flagName = eqIdx === -1 ? rawArg : rawArg.slice(0, eqIdx);
    const flagValue = eqIdx === -1 ? null : rawArg.slice(eqIdx + 1);

    if (FORBIDDEN_SECRET_FLAGS.has(flagName)) {
      throw createCliError(
        'CLI_SECRET_FLAG_FORBIDDEN',
        `Passing secrets via ${flagName} is forbidden. Use --sealed-file, --sealed-stdin, or --interactive.`,
      );
    }

    if (!allowedFlags.has(flagName)) {
      throw createCliError(
        'CLI_USAGE_ERROR',
        `Unknown option "${flagName}" for "${mode}".`,
      );
    }

    if (Object.prototype.hasOwnProperty.call(flags, flagName)) {
      throw createCliError(
        'CLI_USAGE_ERROR',
        `Duplicate option "${flagName}".`,
      );
    }

    if (flagName === '--sealed-stdin' || flagName === '--interactive') {
      if (flagValue !== null) {
        throw createCliError(
          'CLI_USAGE_ERROR',
          `Option "${flagName}" does not take a value.`,
        );
      }
      flags[flagName] = true;
    } else {
      if (flagValue === null || flagValue.trim() === '') {
        throw createCliError(
          'CLI_USAGE_ERROR',
          `Option "${flagName}" requires a non-empty value (use ${flagName}=...).`,
        );
      }
      flags[flagName] = flagValue.trim();
    }
  }

  if (mode === 'seed') {
    const inputModes = [
      Boolean(flags['--sealed-file']),
      Boolean(flags['--sealed-stdin']),
      Boolean(flags['--interactive']),
    ].filter(Boolean).length;

    if (inputModes !== 1) {
      throw createCliError(
        'CLI_USAGE_ERROR',
        'Seed mode requires exactly one input source: --sealed-file=..., --sealed-stdin, or --interactive.',
      );
    }
  }

  return { mode, flags };
}

function createSealedCredentialBundle(
  { accountEmail, refreshToken },
  { securityConfig = env.security } = {},
) {
  const emailCheck = validateEmail(accountEmail);
  if (!emailCheck.ok) {
    throw createCliError('GMAIL_ACCOUNT_EMAIL_INVALID', emailCheck.message);
  }

  const trimmedToken = typeof refreshToken === 'string' ? refreshToken.trim() : '';
  if (!trimmedToken) {
    throw createCliError(
      'GMAIL_TOKEN_INPUT_INVALID',
      'Gmail refresh token is required.',
    );
  }

  const encrypted = encryptGmailRefreshToken(
    { accountEmail: emailCheck.value, refreshToken: trimmedToken },
    securityConfig,
  );

  return {
    version: SEALED_BUNDLE_VERSION,
    accountEmail: emailCheck.value,
    keyVersion: encrypted.keyVersion,
    encryptedRefreshToken: encrypted.encryptedRefreshToken,
  };
}

function parseSealedCredentialBundle(rawJson) {
  let parsed;
  try {
    parsed = JSON.parse(String(rawJson || ''));
  } catch {
    throw createCliError(
      'GMAIL_SEALED_BUNDLE_INVALID',
      'Sealed Gmail credential payload is not valid JSON.',
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw createCliError(
      'GMAIL_SEALED_BUNDLE_INVALID',
      'Sealed Gmail credential payload must be a JSON object.',
    );
  }

  if (parsed.version !== SEALED_BUNDLE_VERSION) {
    throw createCliError(
      'GMAIL_SEALED_BUNDLE_INVALID',
      'Unsupported sealed Gmail credential bundle version.',
    );
  }

  const emailCheck = validateEmail(parsed.accountEmail);
  if (!emailCheck.ok) {
    throw createCliError(
      'GMAIL_ACCOUNT_EMAIL_INVALID',
      'Sealed bundle contains an invalid sender email address.',
    );
  }

  const keyVersion = typeof parsed.keyVersion === 'string' ? parsed.keyVersion.trim() : '';
  if (!/^[1-9][0-9]{0,3}$/.test(keyVersion)) {
    throw createCliError(
      'GMAIL_SEALED_BUNDLE_INVALID',
      'Sealed bundle contains an invalid encryption key version.',
    );
  }

  const encryptedRefreshToken =
    typeof parsed.encryptedRefreshToken === 'string'
      ? parsed.encryptedRefreshToken.trim()
      : '';
  if (!encryptedRefreshToken) {
    throw createCliError(
      'GMAIL_SEALED_BUNDLE_INVALID',
      'Sealed bundle is missing the encrypted refresh token.',
    );
  }

  return {
    version: SEALED_BUNDLE_VERSION,
    accountEmail: normalizeEmail(emailCheck.value),
    keyVersion,
    encryptedRefreshToken,
  };
}

function validateDatabaseTargetForSeed({
  dbOverride = null,
  envConfig = env,
  isDatabaseConfiguredFn = isDatabaseConfigured,
} = {}) {
  if (!dbOverride && !isDatabaseConfiguredFn()) {
    throw createCliError(
      'DATABASE_UNAVAILABLE',
      'MySQL database configuration (DB_HOST, DB_NAME, DB_USER, DB_PASSWORD) is incomplete.',
    );
  }

  if (envConfig?.isProduction) {
    const dbName = String(envConfig.db?.name || '').trim().toLowerCase();
    if (!dbName || dbName === 'smarttask_dev' || dbName === 'smarttask_test') {
      throw createCliError(
        'DB_CONFIG_INVALID',
        'Production seed cannot target development or test databases.',
      );
    }
    if (!envConfig.db?.sslEnabled || !envConfig.db?.sslRejectUnauthorized) {
      throw createCliError(
        'DB_TLS_REQUIRED',
        'Production seeding requires DB_SSL=true and verified TLS certificates.',
      );
    }
  }
}

async function seedSealedCredentialBundle(
  bundleOrRawJson,
  {
    dbOverride = null,
    securityConfig = env.security,
    envConfig = env,
    isDatabaseConfiguredFn = isDatabaseConfigured,
  } = {},
) {
  validateDatabaseTargetForSeed({
    dbOverride,
    envConfig,
    isDatabaseConfiguredFn,
  });

  const bundle =
    typeof bundleOrRawJson === 'string'
      ? parseSealedCredentialBundle(bundleOrRawJson)
      : parseSealedCredentialBundle(JSON.stringify(bundleOrRawJson));

  // Verify decryptability with the target environment's keyring before persisting.
  decryptGmailRefreshToken(
    {
      accountEmail: bundle.accountEmail,
      encryptedRefreshToken: bundle.encryptedRefreshToken,
      keyVersion: bundle.keyVersion,
    },
    securityConfig,
  );

  const db = dbOverride || getDb();
  try {
    await db('gmail_sender_credentials')
      .insert({
        id: 1,
        account_email: bundle.accountEmail,
        encrypted_refresh_token: bundle.encryptedRefreshToken,
        key_version: bundle.keyVersion,
      })
      .onConflict('id')
      .merge({
        account_email: bundle.accountEmail,
        encrypted_refresh_token: bundle.encryptedRefreshToken,
        key_version: bundle.keyVersion,
        updated_at: db.fn.now(3),
      });
  } catch (err) {
    const code = err?.code || err?.cause?.code;
    if (code === 'ER_NO_SUCH_TABLE') {
      throw createCliError(
        'MIGRATIONS_REQUIRED',
        'Table "gmail_sender_credentials" does not exist. Run Knex migrations (001-007) before seeding.',
      );
    }
    throw createCliError(
      code || 'DB_SEED_FAILED',
      'Failed to persist encrypted Gmail sender credentials to MySQL.',
    );
  }

  return {
    saved: true,
    rowId: 1,
    accountEmail: bundle.accountEmail,
    keyVersion: bundle.keyVersion,
  };
}

async function seedInteractiveCredential(
  { accountEmail, refreshToken },
  {
    dbOverride = null,
    securityConfig = env.security,
    envConfig = env,
    isDatabaseConfiguredFn = isDatabaseConfigured,
  } = {},
) {
  validateDatabaseTargetForSeed({
    dbOverride,
    envConfig,
    isDatabaseConfiguredFn,
  });

  const emailCheck = validateEmail(accountEmail);
  if (!emailCheck.ok) {
    throw createCliError('GMAIL_ACCOUNT_EMAIL_INVALID', emailCheck.message);
  }

  const trimmedToken = typeof refreshToken === 'string' ? refreshToken.trim() : '';
  if (!trimmedToken) {
    throw createCliError(
      'GMAIL_TOKEN_INPUT_INVALID',
      'Gmail refresh token is required.',
    );
  }

  try {
    const result = await saveGmailSenderCredentials(
      { accountEmail: emailCheck.value, refreshToken: trimmedToken },
      { dbOverride, securityConfig },
    );
    return {
      saved: true,
      rowId: 1,
      accountEmail: result.accountEmail,
      keyVersion: result.keyVersion,
    };
  } catch (err) {
    const code = err?.code || err?.cause?.code;
    if (code === 'ER_NO_SUCH_TABLE') {
      throw createCliError(
        'MIGRATIONS_REQUIRED',
        'Table "gmail_sender_credentials" does not exist. Run Knex migrations (001-007) before seeding.',
      );
    }
    throw err;
  }
}

async function readHiddenSecretFromPrompt(promptText) {
  if (!process.stdin.isTTY) {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      const line = await rl.question(promptText);
      return line.trim();
    } finally {
      rl.close();
    }
  }

  process.stdout.write(promptText);
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const wasRaw = Boolean(stdin.isRaw);
    let buffer = '';
    let ignoringEscape = false;

    const cleanup = () => {
      stdin.removeListener('data', onData);
      if (typeof stdin.setRawMode === 'function') {
        stdin.setRawMode(wasRaw);
      }
      stdin.pause();
    };

    const onData = (chunk) => {
      const text = chunk.toString('utf8');
      for (const ch of text) {
        if (ignoringEscape) {
          const code = ch.charCodeAt(0);
          if (code >= 0x40 && code <= 0x7e) {
            ignoringEscape = false;
          }
          continue;
        }
        if (ch === '\x1b') {
          ignoringEscape = true;
          continue;
        }
        if (ch === '\r' || ch === '\n') {
          process.stdout.write('\n');
          cleanup();
          resolve(buffer.trim());
          return;
        }
        if (ch === '\x03') {
          process.stdout.write('\n');
          cleanup();
          reject(createCliError('CLI_CANCELLED', 'Operator cancelled input.'));
          return;
        }
        if (ch === '\x7f' || ch === '\b') {
          if (buffer.length > 0) {
            buffer = buffer.slice(0, -1);
          }
          continue;
        }
        if (ch >= ' ') {
          buffer += ch;
        }
      }
    };

    stdin.resume();
    if (typeof stdin.setRawMode === 'function') {
      stdin.setRawMode(true);
    }
    stdin.on('data', onData);
  });
}

async function promptForSenderEmail(initialEmail = null) {
  if (initialEmail) {
    const check = validateEmail(initialEmail);
    if (!check.ok) {
      throw createCliError('GMAIL_ACCOUNT_EMAIL_INVALID', check.message);
    }
    return check.value;
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    const answer = await rl.question(
      'Enter the Gmail sender account email used by SmartTask: ',
    );
    const check = validateEmail(answer);
    if (!check.ok) {
      throw createCliError('GMAIL_ACCOUNT_EMAIL_INVALID', check.message);
    }
    return check.value;
  } finally {
    rl.close();
  }
}

async function runAuthorizeCommand(flags) {
  const clientConfig = readGmailOAuthClientConfig();
  if (!clientConfig.ok) {
    throw createCliError(clientConfig.code, clientConfig.message);
  }

  const keyring = env.security?.gmailTokenEncryptionKeys || {};
  const activeKeyVer = env.security?.gmailTokenActiveKeyVersion;
  if (!activeKeyVer || !keyring[activeKeyVer]) {
    throw createCliError(
      'GMAIL_TOKEN_KEYRING_UNAVAILABLE',
      'GMAIL_TOKEN_ENCRYPTION_KEYS and GMAIL_TOKEN_ACTIVE_KEY_VERSION must be set before sealing credentials.',
    );
  }

  const accountEmail = await promptForSenderEmail(flags['--email'] || null);
  const outPath = path.resolve(
    flags['--out'] ||
      path.join(os.tmpdir(), `smarttask-gmail-sealed-${Date.now()}.json`),
  );

  const { google } = require('googleapis');
  const state = crypto.randomBytes(32).toString('base64url');
  const authUrlFile = path.join(os.tmpdir(), `smarttask-gmail-auth-url-${process.pid}.txt`);

  await new Promise((resolve, reject) => {
    let callbackHandled = false;
    let timeoutHandle = null;

    const finish = (err = null) => {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
        timeoutHandle = null;
      }
      try {
        fs.unlinkSync(authUrlFile);
      } catch {
        // Best-effort cleanup of temp auth URL file.
      }
      server.close(() => {
        if (err) reject(err);
        else resolve();
      });
    };

    const server = http.createServer(async (req, res) => {
      const requestUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method !== 'GET' || requestUrl.pathname !== CALLBACK_PATH) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found.');
        return;
      }

      if (callbackHandled) {
        res.writeHead(409, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Authorization callback already processed.');
        return;
      }
      callbackHandled = true;

      if (requestUrl.searchParams.get('state') !== state) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Invalid OAuth state.');
        finish(createCliError('OAUTH_STATE_INVALID', 'OAuth state validation failed.'));
        return;
      }

      if (requestUrl.searchParams.has('error')) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Google authorization was declined.');
        finish(createCliError('OAUTH_DENIED', 'Google authorization was declined or cancelled.'));
        return;
      }

      const code = requestUrl.searchParams.get('code');
      if (!code) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Authorization code is missing.');
        finish(createCliError('OAUTH_CODE_MISSING', 'Authorization code is missing.'));
        return;
      }

      try {
        const redirectUri = `http://127.0.0.1:${server.address().port}${CALLBACK_PATH}`;
        const oauth2Client = new google.auth.OAuth2(
          clientConfig.clientId,
          clientConfig.clientSecret,
          redirectUri,
        );
        const { tokens } = await oauth2Client.getToken(code);
        if (!tokens?.refresh_token) {
          throw createCliError(
            'OAUTH_NO_REFRESH_TOKEN',
            'Google did not return a refresh token. Repeat consent authorization.',
          );
        }

        const bundle = createSealedCredentialBundle({
          accountEmail,
          refreshToken: tokens.refresh_token,
        });
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, JSON.stringify(bundle, null, 2), {
          encoding: 'utf8',
          mode: 0o600,
        });

        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end('Gmail sender refresh token sealed locally. You may close this tab.');
        console.log(
          `[SmartTask Bootstrap] Sealed Gmail sender credential for ${bundle.accountEmail} (key_version=${bundle.keyVersion}) -> ${outPath}`,
        );
        finish();
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Failed to seal Gmail credential. Check terminal output.');
        finish(
          createCliError(
            err?.code || 'GMAIL_SEAL_FAILED',
            err?.message || 'Failed to exchange and seal Gmail OAuth credential.',
          ),
        );
      }
    });

    server.on('error', (err) => {
      finish(createCliError(err?.code || 'OAUTH_SERVER_ERROR', err?.message || 'OAuth server failed.'));
    });

    server.listen(0, '127.0.0.1', () => {
      try {
        const redirectUri = `http://127.0.0.1:${server.address().port}${CALLBACK_PATH}`;
        const oauth2Client = new google.auth.OAuth2(
          clientConfig.clientId,
          clientConfig.clientSecret,
          redirectUri,
        );
        const authUrl = oauth2Client.generateAuthUrl({
          access_type: 'offline',
          prompt: 'consent',
          scope: SCOPES,
          state,
        });
        fs.writeFileSync(authUrlFile, authUrl, { encoding: 'utf8', mode: 0o600 });
        console.log(`[SmartTask Bootstrap] Local OAuth callback ready on 127.0.0.1:${server.address().port}.`);
        console.log(`[SmartTask Bootstrap] Authorization URL written with 0600 permissions to: ${authUrlFile}`);

        timeoutHandle = setTimeout(() => {
          finish(createCliError('OAUTH_TIMEOUT', 'Gmail OAuth authorization timed out.'));
        }, OAUTH_TIMEOUT_MS);
      } catch (err) {
        finish(createCliError(err?.code || 'OAUTH_INIT_FAILED', err?.message || 'Could not initialize OAuth request.'));
      }
    });
  });
}

async function readStreamUtf8(stream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'));
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function runSeedCommand(flags) {
  try {
    let outcome;
    if (flags['--sealed-file']) {
      const targetPath = path.resolve(flags['--sealed-file']);
      if (!fs.existsSync(targetPath)) {
        throw createCliError('GMAIL_SEALED_FILE_MISSING', 'Sealed credential file was not found.');
      }
      const rawJson = fs.readFileSync(targetPath, 'utf8');
      outcome = await seedSealedCredentialBundle(rawJson);
    } else if (flags['--sealed-stdin']) {
      const rawJson = await readStreamUtf8(process.stdin);
      outcome = await seedSealedCredentialBundle(rawJson);
    } else {
      const accountEmail = await promptForSenderEmail(null);
      const refreshToken = await readHiddenSecretFromPrompt(
        'Enter Gmail OAuth refresh token (input hidden): ',
      );
      outcome = await seedInteractiveCredential({ accountEmail, refreshToken });
    }

    console.log(
      `[SmartTask Bootstrap] Seeded gmail_sender_credentials row id=${outcome.rowId} for ${outcome.accountEmail} (env=${env.nodeEnv}, db=${env.db.name}, tls=${env.db.sslEnabled}, key_version=${outcome.keyVersion}).`,
    );
  } finally {
    await destroyDb().catch(() => {});
  }
}

async function main(argv = process.argv.slice(2)) {
  const { mode, flags } = parseCliArgs(argv);
  if (mode === 'authorize') {
    await runAuthorizeCommand(flags);
    return;
  }
  await runSeedCommand(flags);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(
      `[SmartTask Bootstrap Error] ${err?.code || 'BOOTSTRAP_FAILED'}: ${sanitizeGmailErrorText(err?.message || 'Operation failed.')}`,
    );
    process.exitCode = 1;
  });
}

module.exports = {
  parseCliArgs,
  createSealedCredentialBundle,
  parseSealedCredentialBundle,
  validateDatabaseTargetForSeed,
  seedSealedCredentialBundle,
  seedInteractiveCredential,
};
