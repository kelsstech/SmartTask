const readline = require('node:readline/promises');

const {
  createGmailTransport,
  sanitizeGmailErrorText,
} = require('../src/services/gmailSenderService');
const { validateEmail } = require('../src/validators/authValidators');
const { destroyDb } = require('../src/database/knex');

const DEFAULT_SUBJECT = 'SmartTask Gmail OAuth2 Delivery Test';
const REQUIRED_CONFIRMATION = 'SEND';

function buildTestDeliveryMessage(recipientEmail, { timestamp = new Date() } = {}) {
  const isoTimestamp = timestamp.toISOString();
  const text = [
    'SmartTask Gmail OAuth2 Delivery Test',
    '',
    'This is a controlled single-email delivery test sent directly via the SmartTask Gmail API OAuth2 transport.',
    'It does not use email_outbox and is not an account verification email.',
    `Timestamp (UTC): ${isoTimestamp}`,
  ].join('\n');

  const html = [
    '<p><strong>SmartTask Gmail OAuth2 Delivery Test</strong></p>',
    '<p>This is a controlled single-email delivery test sent directly via the SmartTask Gmail API OAuth2 transport.</p>',
    '<p>It does not use <code>email_outbox</code> and is not an account verification email.</p>',
    `<p>Timestamp (UTC): ${isoTimestamp}</p>`,
  ].join('');

  return {
    to: recipientEmail,
    subject: DEFAULT_SUBJECT,
    text,
    html,
  };
}

async function runGmailDeliveryTest({
  askQuestion = null,
  transport = null,
  gmailOptions = {},
  destroyDbFn = destroyDb,
  log = console.log,
  errorLog = console.error,
} = {}) {
  const rl = askQuestion
    ? null
    : readline.createInterface({
        input: process.stdin,
        output: process.stdout,
      });

  const prompt = askQuestion || ((question) => rl.question(question));

  try {
    const rawRecipient = await prompt(
      'Enter recipient email address for the Gmail delivery test: ',
    );

    const emailCheck = validateEmail(rawRecipient);
    if (!emailCheck.ok) {
      errorLog(
        `Invalid recipient email address: ${emailCheck.message} Cancelled; no email was sent.`,
      );
      return {
        ok: false,
        sent: false,
        cancelled: true,
        reason: 'INVALID_RECIPIENT',
        exitCode: 1,
      };
    }

    const recipientEmail = emailCheck.value;
    const message = buildTestDeliveryMessage(recipientEmail);

    log('\n--- SmartTask Gmail Delivery Test Summary ---');
    log(`Recipient : ${recipientEmail}`);
    log(`Subject   : ${message.subject}`);
    log('Purpose   : Send 1 controlled test email using saved Gmail OAuth2 credentials.');
    log('Scope     : Direct Gmail API send only (does not touch email_outbox or verification links).');
    log('--------------------------------------------\n');

    const confirmation = await prompt(
      `Type ${REQUIRED_CONFIRMATION} to send this test email (anything else cancels): `,
    );

    if (String(confirmation ?? '').trim() !== REQUIRED_CONFIRMATION) {
      log('Test email cancelled. Nothing was sent.');
      return {
        ok: false,
        sent: false,
        cancelled: true,
        reason: 'USER_CANCELLED',
        exitCode: 0,
      };
    }

    const mailTransport = transport || createGmailTransport(gmailOptions);
    const result = await mailTransport.sendMail(message);

    log('Gmail test email sent successfully.');
    if (result?.messageId) {
      log(`Gmail message ID: ${result.messageId}`);
    }

    return {
      ok: true,
      sent: true,
      cancelled: false,
      messageId: result?.messageId || null,
      exitCode: 0,
    };
  } catch (error) {
    const safeMessage = sanitizeGmailErrorText(
      error?.message || 'Gmail delivery test failed.',
    );
    const codePrefix = error?.code ? `[${error.code}] ` : '';
    errorLog(`Gmail delivery test failed: ${codePrefix}${safeMessage}`);
    return {
      ok: false,
      sent: false,
      cancelled: false,
      errorCode: error?.code || 'GMAIL_SEND_FAILED',
      errorMessage: safeMessage,
      exitCode: 1,
    };
  } finally {
    if (rl) {
      rl.close();
    }
    try {
      await destroyDbFn();
    } catch {
      // Best-effort database pool cleanup on script exit.
    }
  }
}

if (require.main === module) {
  runGmailDeliveryTest()
    .then((result) => {
      if (result && Number.isInteger(result.exitCode)) {
        process.exitCode = result.exitCode;
      }
    })
    .catch((error) => {
      console.error(
        'Gmail delivery test failed:',
        sanitizeGmailErrorText(error?.message || 'Unexpected error.'),
      );
      process.exitCode = 1;
    });
}

module.exports = {
  DEFAULT_SUBJECT,
  REQUIRED_CONFIRMATION,
  buildTestDeliveryMessage,
  runGmailDeliveryTest,
};
