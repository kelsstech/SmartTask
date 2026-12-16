
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const readline = require('node:readline/promises');

const { google } = require('googleapis');

const { destroyDb } = require('../src/database/knex');
const {
  readGmailOAuthClientConfig,
  sanitizeGmailErrorText,
  saveGmailSenderCredentials,
} = require('../src/services/gmailSenderService');

const AUTHORIZATION_FILE = path.join(
  os.tmpdir(),
  'smarttask-gmail-authorization.txt',
);

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
];

const CALLBACK_PATH = '/oauth2callback';
const TIMEOUT_MS = 5 * 60 * 1000;

function readDesktopCredentials() {
  const clientConfig = readGmailOAuthClientConfig();
  if (!clientConfig.ok) {
    throw new Error(clientConfig.message);
  }

  return {
    client_id: clientConfig.clientId,
    client_secret: clientConfig.clientSecret,
  };
}

async function askForSenderEmail() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    const answer = await rl.question(
      'Enter the Gmail sender account used by SmartTask: ',
    );

    const email = answer.trim().toLowerCase();

    const validEmail =
      /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

    if (!validEmail.test(email)) {
      throw new Error('Please enter a valid email address.');
    }

    return email;
  } finally {
    rl.close();
  }
}

function sendPage(res, statusCode, message) {
  if (res.headersSent) return;

  res.writeHead(statusCode, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });

  res.end(message);
}

function openAuthorizationFile() {
  if (process.platform !== 'win32') {
    console.log(
      'Open the authorization file manually:',
      AUTHORIZATION_FILE,
    );
    return;
  }

  const notepad = spawn(
    'notepad.exe',
    [AUTHORIZATION_FILE],
    {
      detached: true,
      stdio: 'ignore',
    },
  );

  notepad.unref();
}

function formatSafeCliError(error, fallbackMessage = 'Operation failed.') {
  const sanitized = sanitizeGmailErrorText(error?.message || fallbackMessage);
  const code =
    typeof error?.code === 'string' && error.code.trim()
      ? error.code.trim()
      : null;

  return code ? `${code}: ${sanitized}` : sanitized;
}

function createOAuthSetupHandler({
  server,
  credentials,
  state,
  onTimeoutHandle = () => {},
  googleAuth = google.auth,
  fsModule = fs,
  authorizationFile = AUTHORIZATION_FILE,
  openAuthorizationFileFn = openAuthorizationFile,
  logger = console,
  processObj = process,
  timeoutMs = TIMEOUT_MS,
}) {
  return () => {
    try {
      const redirectUri =
        `http://127.0.0.1:${server.address().port}${CALLBACK_PATH}`;

      const oauth2Client = new googleAuth.OAuth2(
        credentials.client_id,
        credentials.client_secret,
        redirectUri,
      );

      const authorizationUrl =
        oauth2Client.generateAuthUrl({
          access_type: 'offline',
          prompt: 'consent',
          scope: SCOPES,
          state,
        });

      fsModule.writeFileSync(
        authorizationFile,
        authorizationUrl,
        {
          encoding: 'utf8',
          mode: 0o600,
        },
      );

      logger.log('\nLOCAL OAUTH SERVER READY');
      logger.log(
        'Authorization URL length:',
        authorizationUrl.length,
      );
      logger.log(
        'Authorization URL saved to temporary file.',
      );

      openAuthorizationFileFn();

      logger.log(
        '\nWaiting for Google authorization...',
      );

      const timeoutHandle = setTimeout(() => {
        logger.error('OAuth authorization timed out.');

        server.close();

        try {
          fsModule.unlinkSync(authorizationFile);
        } catch {
          // Temporary file cleanup is best-effort.
        }
      }, timeoutMs);

      onTimeoutHandle(timeoutHandle);
    } catch (error) {
      logger.error(
        'Could not generate Google authorization:',
        formatSafeCliError(error, 'Could not initialize OAuth request.'),
      );

      server.close();
      processObj.exitCode = 1;
    }
  };
}

async function main() {
  const credentials = readDesktopCredentials();
  const accountEmail = await askForSenderEmail();

  const state = crypto.randomBytes(32).toString('base64url');

  let callbackHandled = false;
  let timeout;

  const server = http.createServer(async (req, res) => {
    const requestUrl = new URL(
      req.url,
      'http://127.0.0.1',
    );

    if (
      req.method !== 'GET' ||
      requestUrl.pathname !== CALLBACK_PATH
    ) {
      sendPage(res, 404, 'Not found.');
      return;
    }

    if (callbackHandled) {
      sendPage(
        res,
        409,
        'Authorization callback already received.',
      );
      return;
    }

    callbackHandled = true;

    if (requestUrl.searchParams.get('state') !== state) {
      sendPage(res, 400, 'Invalid authorization state.');
      console.error('OAuth state validation failed.');
      clearTimeout(timeout);
      server.close();
      return;
    }

    if (requestUrl.searchParams.has('error')) {
      sendPage(
        res,
        400,
        'Google authorization was not completed.',
      );

      console.error(
        'Google authorization was declined or cancelled.',
      );

      clearTimeout(timeout);
      server.close();
      return;
    }

    const code = requestUrl.searchParams.get('code');

    if (!code) {
      sendPage(
        res,
        400,
        'Authorization code is missing.',
      );

      console.error('OAuth authorization code is missing.');

      clearTimeout(timeout);
      server.close();
      return;
    }

    try {
      const redirectUri =
        `http://127.0.0.1:${server.address().port}${CALLBACK_PATH}`;

      const oauth2Client = new google.auth.OAuth2(
        credentials.client_id,
        credentials.client_secret,
        redirectUri,
      );

      const { tokens } = await oauth2Client.getToken(code);

      if (!tokens.refresh_token) {
        throw new Error(
          'Google did not return a refresh token. Authorization may need to be repeated with consent.',
        );
      }

      await saveGmailSenderCredentials({
        accountEmail,
        refreshToken: tokens.refresh_token,
      });

      sendPage(
        res,
        200,
        'SmartTask Gmail sender authorization was saved. You may close this tab.',
      );

      console.log(
        '\nGmail sender authorization saved successfully.',
      );
    } catch (error) {
      sendPage(
        res,
        500,
        'Authorization could not be saved. Check the backend terminal.',
      );

      console.error(
        'Gmail sender authorization failed:',
        error?.code || 'OAUTH_OR_STORAGE_ERROR',
      );
      process.exitCode = 1;
    } finally {
      clearTimeout(timeout);
      server.close();
      await destroyDb().catch(() => {});

      try {
        fs.unlinkSync(AUTHORIZATION_FILE);
      } catch {
        // Temporary file cleanup is best-effort.
      }
    }
  });

  server.on('error', (error) => {
    clearTimeout(timeout);

    console.error(
      'Local OAuth server error:',
      formatSafeCliError(error, 'Local OAuth server failed.'),
    );

    process.exitCode = 1;
  });

  server.listen(
    0,
    '127.0.0.1',
    createOAuthSetupHandler({
      server,
      credentials,
      state,
      onTimeoutHandle: (handle) => {
        timeout = handle;
      },
    }),
  );
}

function runCli({
  mainFn = main,
  logger = console,
  processObj = process,
} = {}) {
  return Promise.resolve()
    .then(() => mainFn())
    .catch((error) => {
      logger.error(
        'Gmail sender authorization failed:',
        formatSafeCliError(error, 'Gmail sender authorization failed.'),
      );

      processObj.exitCode = 1;
    });
}

if (require.main === module) {
  runCli();
}

module.exports = {
  formatSafeCliError,
  createOAuthSetupHandler,
  main,
  runCli,
};
