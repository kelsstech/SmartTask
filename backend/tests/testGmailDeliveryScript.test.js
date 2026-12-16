const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  DEFAULT_SUBJECT,
  buildTestDeliveryMessage,
  runGmailDeliveryTest,
} = require('../scripts/testGmailDelivery');

function createTempClientFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-gmail-cli-test-'));
  const filePath = path.join(dir, 'gmail-oauth-client.json');
  fs.writeFileSync(
    filePath,
    JSON.stringify({
      installed: {
        client_id: 'cli-test-client.apps.example.invalid',
        client_secret: 'cli-test-client-secret-placeholder',
        redirect_uris: ['http://localhost'],
      },
    }),
    'utf8',
  );
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return filePath;
}

function createPromptSequence(answers) {
  let index = 0;
  const prompts = [];
  const askQuestion = async (question) => {
    prompts.push(question);
    const value = index < answers.length ? answers[index] : '';
    index += 1;
    return value;
  };
  return { askQuestion, prompts };
}

function createMockGoogleapis({
  sendImpl = async () => ({ data: { id: 'mock-cli-msg-1' } }),
} = {}) {
  const state = {
    sendCalls: 0,
    oauthOptions: null,
    credentials: null,
    sendParams: null,
  };

  class MockOAuth2 {
    constructor(options) {
      state.oauthOptions = options;
    }
    setCredentials(creds) {
      state.credentials = creds;
    }
  }

  const googleapisModule = {
    google: {
      auth: { OAuth2: MockOAuth2 },
      gmail() {
        return {
          users: {
            messages: {
              async send(params) {
                state.sendCalls += 1;
                state.sendParams = params;
                return sendImpl(params);
              },
            },
          },
        };
      },
    },
  };

  return { googleapisModule, state };
}

test('runGmailDeliveryTest cancels when confirmation is anything other than SEND', async (t) => {
  const clientPath = createTempClientFile(t);
  const { googleapisModule, state } = createMockGoogleapis();

  for (const nonSendAnswer of ['send', 'yes', '', 'CANCEL']) {
    const { askQuestion, prompts } = createPromptSequence([
      'recipient@example.test',
      nonSendAnswer,
    ]);
    const logs = [];
    const errors = [];
    let dbDestroyed = false;

    const result = await runGmailDeliveryTest({
      askQuestion,
      gmailOptions: {
        gmailClientPath: clientPath,
        googleapisModule,
        getGmailSenderCredentialsFn: async () => ({
          accountEmail: 'sender@example.test',
          refreshToken: 'rt_cli_test_placeholder',
        }),
      },
      destroyDbFn: async () => {
        dbDestroyed = true;
      },
      log: (msg) => logs.push(String(msg)),
      errorLog: (msg) => errors.push(String(msg)),
    });

    assert.equal(result.ok, false);
    assert.equal(result.sent, false);
    assert.equal(result.cancelled, true);
    assert.equal(result.reason, 'USER_CANCELLED');
    assert.equal(result.exitCode, 0);
    assert.equal(prompts.length, 2);
    assert.equal(state.sendCalls, 0);
    assert.equal(errors.length, 0);
    assert.equal(dbDestroyed, true);
    assert.ok(logs.some((line) => line.includes('recipient@example.test')));
    assert.ok(logs.some((line) => line.includes(DEFAULT_SUBJECT)));
  }
});

test('runGmailDeliveryTest cancels on invalid recipient without asking for SEND or calling Gmail API', async (t) => {
  const clientPath = createTempClientFile(t);
  const { googleapisModule, state } = createMockGoogleapis();
  const { askQuestion, prompts } = createPromptSequence(['invalid-email']);
  const errors = [];

  const result = await runGmailDeliveryTest({
    askQuestion,
    gmailOptions: {
      gmailClientPath: clientPath,
      googleapisModule,
      getGmailSenderCredentialsFn: async () => ({
        accountEmail: 'sender@example.test',
        refreshToken: 'rt_cli_test_placeholder',
      }),
    },
    destroyDbFn: async () => {},
    log: () => {},
    errorLog: (msg) => errors.push(String(msg)),
  });

  assert.equal(result.ok, false);
  assert.equal(result.sent, false);
  assert.equal(result.cancelled, true);
  assert.equal(result.reason, 'INVALID_RECIPIENT');
  assert.equal(result.exitCode, 1);
  assert.equal(prompts.length, 1);
  assert.equal(state.sendCalls, 0);
  assert.equal(errors.length, 1);
});

test('runGmailDeliveryTest sends one controlled test email after SEND confirmation via mocked Gmail API', async (t) => {
  const clientPath = createTempClientFile(t);
  const refreshToken = `rt_${crypto.randomBytes(12).toString('hex')}`;
  const { googleapisModule, state } = createMockGoogleapis();
  const { askQuestion } = createPromptSequence(['Recipient@Example.Test', 'SEND']);
  const logs = [];
  const errors = [];

  const result = await runGmailDeliveryTest({
    askQuestion,
    gmailOptions: {
      gmailClientPath: clientPath,
      googleapisModule,
      getGmailSenderCredentialsFn: async () => ({
        accountEmail: 'sender@example.test',
        refreshToken,
      }),
    },
    destroyDbFn: async () => {},
    log: (msg) => logs.push(String(msg)),
    errorLog: (msg) => errors.push(String(msg)),
  });

  assert.equal(result.ok, true);
  assert.equal(result.sent, true);
  assert.equal(result.cancelled, false);
  assert.equal(result.messageId, 'mock-cli-msg-1');
  assert.equal(result.exitCode, 0);
  assert.equal(errors.length, 0);

  assert.equal(state.sendCalls, 1);
  assert.equal(state.credentials.refresh_token, refreshToken);
  assert.equal(state.sendParams.userId, 'me');

  const decodedMime = Buffer.from(state.sendParams.requestBody.raw, 'base64url').toString('utf8');
  assert.match(decodedMime, /^From: SmartTask <sender@example\.test>/m);
  assert.match(decodedMime, /^To: recipient@example\.test/m);
  assert.match(decodedMime, /^Subject: SmartTask Gmail OAuth2 Delivery Test/m);
  assert.match(decodedMime, /Content-Type: text\/plain; charset="UTF-8"/);
  assert.match(decodedMime, /Content-Type: text\/html; charset="UTF-8"/);
  assert.doesNotMatch(decodedMime, /verify-email\?token=/);

  const combinedLogs = logs.join('\n');
  assert.ok(!combinedLogs.includes(refreshToken));
  assert.ok(!combinedLogs.includes('cli-test-client-secret-placeholder'));
  assert.ok(!combinedLogs.includes('accounts.google.com'));
});

test('runGmailDeliveryTest handles Gmail API errors safely without retry or secret exposure', async (t) => {
  const clientPath = createTempClientFile(t);
  const refreshToken = `rt_${crypto.randomBytes(12).toString('hex')}`;
  const { googleapisModule, state } = createMockGoogleapis({
    sendImpl: async () => {
      const err = new Error(
        `Bearer ya29.test-access-token refresh_token=${refreshToken} client_secret=cli-test-client-secret-placeholder https://accounts.google.com/o/oauth2/v2/auth?code=123`,
      );
      err.response = {
        status: 400,
        data: { error: 'invalid_grant' },
      };
      throw err;
    },
  });

  const { askQuestion } = createPromptSequence(['recipient@example.test', 'SEND']);
  const errors = [];

  const result = await runGmailDeliveryTest({
    askQuestion,
    gmailOptions: {
      gmailClientPath: clientPath,
      googleapisModule,
      getGmailSenderCredentialsFn: async () => ({
        accountEmail: 'sender@example.test',
        refreshToken,
      }),
    },
    destroyDbFn: async () => {},
    log: () => {},
    errorLog: (msg) => errors.push(String(msg)),
  });

  assert.equal(result.ok, false);
  assert.equal(result.sent, false);
  assert.equal(result.errorCode, 'GMAIL_OAUTH_INVALID_GRANT');
  assert.equal(result.exitCode, 1);
  assert.equal(state.sendCalls, 1);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /GMAIL_OAUTH_INVALID_GRANT/);
  assert.ok(!errors[0].includes(refreshToken));
  assert.ok(!errors[0].includes('ya29.test-access-token'));
  assert.ok(!errors[0].includes('cli-test-client-secret-placeholder'));
  assert.ok(!errors[0].includes('accounts.google.com'));
});

test('runGmailDeliveryTest fails safely when Gmail sender credentials are missing', async (t) => {
  const clientPath = createTempClientFile(t);
  const { googleapisModule, state } = createMockGoogleapis();
  const { askQuestion } = createPromptSequence(['recipient@example.test', 'SEND']);
  const errors = [];

  const result = await runGmailDeliveryTest({
    askQuestion,
    gmailOptions: {
      gmailClientPath: clientPath,
      googleapisModule,
      getGmailSenderCredentialsFn: async () => null,
    },
    destroyDbFn: async () => {},
    log: () => {},
    errorLog: (msg) => errors.push(String(msg)),
  });

  assert.equal(result.ok, false);
  assert.equal(result.sent, false);
  assert.equal(result.errorCode, 'GMAIL_CREDENTIALS_MISSING');
  assert.equal(result.exitCode, 1);
  assert.equal(state.sendCalls, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /GMAIL_CREDENTIALS_MISSING/);
});

test('buildTestDeliveryMessage builds clear test text and HTML bodies without verification links', () => {
  const fixedDate = new Date('2026-12-08T03:00:00.000Z');
  const msg = buildTestDeliveryMessage('recipient@example.test', { timestamp: fixedDate });
  assert.equal(msg.to, 'recipient@example.test');
  assert.equal(msg.subject, DEFAULT_SUBJECT);
  assert.match(msg.text, /2026-12-08T03:00:00\.000Z/);
  assert.match(msg.html, /2026-12-08T03:00:00\.000Z/);
  assert.doesNotMatch(msg.text, /verify-email/);
  assert.doesNotMatch(msg.html, /verify-email/);
});
