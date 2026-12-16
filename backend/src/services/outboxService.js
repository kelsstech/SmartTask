const crypto = require('node:crypto');
const fs = require('node:fs');
const { env, resolveEffectiveMailTransport } = require('../config/env');
const { withRepeatableReadTransaction } = require('../database/knex');
const { normalizeEmail } = require('../validators/authValidators');
const {
  checkGmailSenderCredentialsReadiness,
  createGmailTransport,
  getCachedGmailCredentialReadiness,
  getGmailSenderCredentials,
  invalidateGmailCredentialReadinessCache,
  readGmailOAuthClientConfig,
  sanitizeGmailErrorText,
} = require('./gmailSenderService');

const OUTBOX_CIPHER_VERSION = 1;
const OUTBOX_CIPHER_ALG = 'aes-256-gcm';
const DEFAULT_LEASE_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 30 * 60 * 1000;

function deriveOutboxAesKey(secret, keyVersion) {
  return crypto
    .createHash('sha256')
    .update(`st_outbox_enc:v${keyVersion}:${secret}`, 'utf8')
    .digest();
}

function resolveOutboxKey(version, securityConfig = env.security) {
  const keyring = securityConfig.outboxEncryptionKeys || {};
  const targetVersion = version ? String(version) : securityConfig.outboxActiveKeyVersion;
  const secret = targetVersion ? keyring[targetVersion] : null;
  if (!targetVersion || !secret) {
    const error = new Error('Outbox encryption keyring is not configured.');
    error.statusCode = 503;
    error.code = 'OUTBOX_KEYRING_UNAVAILABLE';
    throw error;
  }
  return {
    keyVersion: targetVersion,
    keyBytes: deriveOutboxAesKey(secret, targetVersion),
  };
}

function buildOutboxAad(emailType, recipientEmail) {
  return Buffer.from(
    `email_outbox:v${OUTBOX_CIPHER_VERSION}:${String(emailType)}:${normalizeEmail(recipientEmail)}`,
    'utf8',
  );
}

function encryptOutboxPayload(
  { emailType, recipientEmail, payload },
  securityConfig = env.security,
) {
  const { keyVersion, keyBytes } = resolveOutboxKey(null, securityConfig);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(OUTBOX_CIPHER_ALG, keyBytes, iv);
  cipher.setAAD(buildOutboxAad(emailType, recipientEmail));

  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return JSON.stringify({
    v: OUTBOX_CIPHER_VERSION,
    alg: OUTBOX_CIPHER_ALG,
    kVer: keyVersion,
    iv: iv.toString('base64url'),
    tag: authTag.toString('base64url'),
    ciphertext: encrypted.toString('base64url'),
  });
}

function decryptOutboxPayload(
  { emailType, recipientEmail, storedPayload },
  securityConfig = env.security,
) {
  if (!storedPayload || storedPayload === '[SCRUBBED]') {
    const err = new Error('Outbox payload is unavailable or already scrubbed.');
    err.code = 'OUTBOX_PAYLOAD_UNAVAILABLE';
    err.permanent = true;
    throw err;
  }

  let envelope;
  try {
    envelope = JSON.parse(storedPayload);
  } catch {
    const err = new Error('Malformed encrypted outbox envelope.');
    err.code = 'OUTBOX_PAYLOAD_CORRUPT';
    err.permanent = true;
    throw err;
  }

  if (
    !envelope ||
    envelope.v !== OUTBOX_CIPHER_VERSION ||
    envelope.alg !== OUTBOX_CIPHER_ALG ||
    !envelope.kVer ||
    !envelope.iv ||
    !envelope.tag ||
    !envelope.ciphertext
  ) {
    const err = new Error('Unsupported or incomplete outbox envelope.');
    err.code = 'OUTBOX_PAYLOAD_CORRUPT';
    err.permanent = true;
    throw err;
  }

  const { keyBytes } = resolveOutboxKey(envelope.kVer, securityConfig);
  try {
    const decipher = crypto.createDecipheriv(
      OUTBOX_CIPHER_ALG,
      keyBytes,
      Buffer.from(envelope.iv, 'base64url'),
    );
    decipher.setAAD(buildOutboxAad(emailType, recipientEmail));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64url'));

    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, 'base64url')),
      decipher.final(),
    ]);
    return JSON.parse(decrypted.toString('utf8'));
  } catch {
    const err = new Error('Outbox payload authentication or decryption failed.');
    err.code = 'OUTBOX_DECRYPT_FAILED';
    err.permanent = true;
    throw err;
  }
}

function sanitizeOutboxError(error) {
  const raw = String(error?.message || error?.code || 'Email delivery failed.');
  return sanitizeGmailErrorText(raw)
    .replace(/token=[^&\s]+/gi, 'token=[REDACTED]')
    .slice(0, 500);
}

function hasGoogleapisPackage(googleapisModule = null) {
  if (googleapisModule) {
    const google = googleapisModule.google || googleapisModule;
    return Boolean(google?.auth?.OAuth2 && typeof google?.gmail === 'function');
  }
  try {
    require.resolve('googleapis');
    return true;
  } catch {
    return false;
  }
}

function readSmtpEnvironmentConfig() {
  const host = String(process.env.SMTP_HOST || '').trim();
  const port = Number(process.env.SMTP_PORT || 587);
  const user = String(process.env.SMTP_USER || '').trim();
  const pass = String(process.env.SMTP_PASS || '').trim();
  const from = String(process.env.SMTP_FROM || '').trim();
  const secure = String(process.env.SMTP_SECURE || '').trim().toLowerCase() === 'true';

  const missingVars = [];
  if (!host) missingVars.push('SMTP_HOST');
  if (!from) missingVars.push('SMTP_FROM');
  if ((user && !pass) || (!user && pass)) {
    missingVars.push(user ? 'SMTP_PASS' : 'SMTP_USER');
  }

  return {
    host,
    port,
    user,
    pass,
    from,
    secure,
    missingVars,
    hasHalfAuth: Boolean((user && !pass) || (!user && pass)),
  };
}

const TEMPORARY_CONFIG_ERROR_CODES = new Set([
  'GMAIL_CREDENTIALS_MISSING',
  'DATABASE_UNAVAILABLE',
]);

function getMailConfigurationStatus(options = {}) {
  const securityConfig = options.securityConfig || env.security;
  const rawTransport =
    options.mailTransport !== undefined
      ? options.mailTransport
      : process.env.MAIL_TRANSPORT;
  const mode = resolveEffectiveMailTransport(rawTransport);

  if (mode === 'gmail') {
    const hasGoogleapis = hasGoogleapisPackage(options.googleapisModule || null);
    const clientStatus = readGmailOAuthClientConfig({
      credentialsPath: options.gmailClientPath || null,
      clientConfigJson: options.gmailClientJson ?? undefined,
      fsModule: options.fsModule || fs,
    });
    const keyring = securityConfig?.gmailTokenEncryptionKeys || {};
    const activeVer = securityConfig?.gmailTokenActiveKeyVersion;
    const hasTokenKeyring =
      Object.keys(keyring).length > 0 && (!activeVer || Boolean(keyring[activeVer]));

    const environmentConfigured = Boolean(hasGoogleapis && clientStatus.ok && hasTokenKeyring);

    let credentialState = null;
    if (typeof options.hasSenderCredentials === 'boolean') {
      credentialState = {
        ok: options.hasSenderCredentials,
        status:
          options.senderCredentialStatus ||
          (options.hasSenderCredentials ? 'configured' : 'missing'),
        code:
          options.senderCredentialErrorCode ||
          (options.hasSenderCredentials ? null : 'GMAIL_CREDENTIALS_MISSING'),
      };
    } else if (options.senderCredentialStatus === 'unavailable') {
      credentialState = {
        ok: false,
        status: 'unavailable',
        code: options.senderCredentialErrorCode || 'DATABASE_UNAVAILABLE',
      };
    } else if (
      !options.ignoreCachedCredentials &&
      !options.dbOverride &&
      !options.gmailClientPath &&
      options.gmailClientJson === undefined &&
      (!options.securityConfig || options.securityConfig === env.security)
    ) {
      credentialState = getCachedGmailCredentialReadiness({
        cacheTtlMs: options.cacheTtlMs,
        nowFn: options.nowFn,
      });
    }

    const missingRequirements = [];
    const missingEnvVars = [];
    if (!hasGoogleapis) missingRequirements.push('googleapis');
    if (!clientStatus.ok) {
      missingRequirements.push('gmail-oauth-client.json / GMAIL_OAUTH_CLIENT_JSON');
      missingEnvVars.push('GMAIL_OAUTH_CLIENT_JSON');
    }
    if (!hasTokenKeyring) {
      missingRequirements.push('GMAIL_TOKEN_ENCRYPTION_KEYS');
      missingEnvVars.push('GMAIL_TOKEN_ENCRYPTION_KEYS');
    }

    let reason = null;
    let message = null;
    if (!hasGoogleapis) {
      reason = 'GMAIL_PACKAGE_MISSING';
      message = 'Package "googleapis" is not installed.';
    } else if (!clientStatus.ok) {
      reason = clientStatus.code;
      message = clientStatus.message;
    } else if (!hasTokenKeyring) {
      reason = 'GMAIL_TOKEN_KEYRING_UNAVAILABLE';
      message = 'Gmail token encryption keyring is not configured.';
    } else if (credentialState && !credentialState.ok) {
      reason = credentialState.code || 'GMAIL_CREDENTIALS_MISSING';
      if (credentialState.status === 'unavailable' || reason === 'DATABASE_UNAVAILABLE') {
        message = 'Unable to verify Gmail sender credentials right now.';
      } else if (reason === 'GMAIL_CREDENTIALS_MISSING') {
        missingRequirements.push('Gmail sender credentials');
        message = 'Gmail sender credentials are not configured.';
      } else {
        missingRequirements.push('Gmail sender credentials');
        message = 'Gmail sender credentials are invalid or cannot be decrypted.';
      }
    }

    const hasSenderCredentials =
      !credentialState
        ? null
        : credentialState.status === 'unavailable'
          ? null
          : Boolean(credentialState.ok);
    const senderCredentialStatus = credentialState ? credentialState.status : 'unverified';
    const configured = Boolean(
      environmentConfigured && (!credentialState || credentialState.ok),
    );
    const ready = Boolean(environmentConfigured && credentialState && credentialState.ok);

    return {
      configured,
      ready,
      environmentConfigured,
      provider: 'gmail',
      hasGoogleapisPackage: hasGoogleapis,
      hasOAuthClientConfig: clientStatus.ok,
      hasGmailTokenKeyring: hasTokenKeyring,
      hasSenderCredentials,
      senderCredentialStatus,
      reason,
      message,
      missingRequirements,
      missingEnvVars,
    };
  }

  if (mode === 'smtp') {
    const smtp = readSmtpEnvironmentConfig();
    let nodemailerPkg = null;
    try {
      nodemailerPkg = require('nodemailer');
    } catch {
      nodemailerPkg = null;
    }

    const configured = Boolean(
      nodemailerPkg && smtp.host && smtp.from && !smtp.hasHalfAuth,
    );

    let reason = null;
    let message = null;
    if (!nodemailerPkg) {
      reason = 'MAIL_TRANSPORT_PACKAGE_MISSING';
      message = 'Package "nodemailer" is not installed.';
    } else if (!configured) {
      reason = 'MAIL_CREDENTIALS_MISSING';
      message = 'Explicit SMTP transport configuration is incomplete.';
    }

    return {
      configured,
      ready: configured,
      environmentConfigured: configured,
      provider: 'smtp',
      hasNodemailerPackage: Boolean(nodemailerPkg),
      hasSenderCredentials: null,
      senderCredentialStatus: configured ? 'configured' : 'missing',
      missingEnvVars: smtp.missingVars,
      missingRequirements: smtp.missingVars,
      reason,
      message,
      transportConfig: {
        host: smtp.host,
        port: smtp.port,
        user: smtp.user,
        from: smtp.from,
        secure: smtp.secure,
      },
    };
  }

  return {
    configured: false,
    ready: false,
    environmentConfigured: false,
    provider: mode,
    hasSenderCredentials: null,
    senderCredentialStatus: 'invalid',
    missingEnvVars: [],
    missingRequirements: ['MAIL_TRANSPORT'],
    reason: 'MAIL_TRANSPORT_INVALID',
    message: 'Configured mail transport is invalid.',
  };
}

async function verifyMailConfigurationStatus(options = {}) {
  const envStatus = getMailConfigurationStatus({
    ...options,
    ignoreCachedCredentials: true,
  });

  if (envStatus.provider !== 'gmail' || !envStatus.environmentConfigured) {
    return envStatus;
  }

  const credCheck = await checkGmailSenderCredentialsReadiness({
    dbOverride: options.dbOverride || null,
    securityConfig: options.securityConfig || env.security,
    cacheTtlMs: options.cacheTtlMs,
    forceRefresh: Boolean(options.forceRefresh),
    nowFn: options.nowFn || (() => Date.now()),
    getGmailSenderCredentialsFn:
      options.getGmailSenderCredentialsFn || getGmailSenderCredentials,
    readinessCache: options.readinessCache || null,
  });

  return getMailConfigurationStatus({
    ...options,
    hasSenderCredentials: credCheck.status === 'unavailable' ? undefined : credCheck.ok,
    senderCredentialStatus: credCheck.status,
    senderCredentialErrorCode: credCheck.code,
  });
}

function resolveMailTransport(transportOverride = null, options = {}) {
  if (transportOverride && typeof transportOverride.sendMail === 'function') {
    return { configured: true, provider: 'override', transport: transportOverride };
  }

  const status = getMailConfigurationStatus(options);
  if (!status.configured) {
    const isTemporaryConfigFailure = TEMPORARY_CONFIG_ERROR_CODES.has(status.reason);
    return {
      configured: false,
      provider: status.provider,
      transport: null,
      reason: status.reason || 'MAIL_TRANSPORT_NOT_CONFIGURED',
      message: status.message || 'Email delivery transport is not configured.',
      permanent: !isTemporaryConfigFailure,
      missingEnvVars: status.missingEnvVars,
      missingRequirements: status.missingRequirements,
    };
  }

  if (status.provider === 'gmail') {
    return {
      configured: true,
      provider: 'gmail',
      transport: createGmailTransport({
        dbOverride: options.dbOverride || null,
        securityConfig: options.securityConfig || env.security,
        gmailClientPath: options.gmailClientPath || null,
        gmailClientJson: options.gmailClientJson ?? undefined,
        fsModule: options.fsModule || fs,
        googleapisModule: options.googleapisModule || null,
        getGmailSenderCredentialsFn:
          options.getGmailSenderCredentialsFn || getGmailSenderCredentials,
      }),
    };
  }

  const nodemailer = require('nodemailer');
  const { host, port, user, pass, from, secure } = readSmtpEnvironmentConfig();
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    ...(user && pass ? { auth: { user, pass } } : {}),
  });

  return {
    configured: true,
    provider: 'smtp',
    transport: {
      sendMail(mailOptions) {
        return transporter.sendMail({
          from,
          ...mailOptions,
        });
      },
    },
  };
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildOutboxEmailContent({ emailType, recipientEmail, payload }) {
  if (emailType === 'email_verify') {
    const recipientLabel = payload.displayName ? `Hi ${payload.displayName},` : 'Hello,';
    const safeHtmlLabel = escapeHtml(recipientLabel);
    const safeHtmlUrl = escapeHtml(payload.verificationUrl);
    const ttlHours = payload.expiresInHours || 24;
    return {
      to: recipientEmail,
      subject: 'Verify your SmartTask email address',
      text: [
        recipientLabel,
        '',
        'Confirm your email address to activate your SmartTask account and private Solo Workspace:',
        payload.verificationUrl,
        '',
        `This link is single-use and expires in ${ttlHours} hours.`,
        'If you did not create a SmartTask account, you can ignore this message.',
      ].join('\n'),
      html: `<p>${safeHtmlLabel}</p><p>Confirm your email address to activate your SmartTask account and private Solo Workspace:</p><p><a href="${safeHtmlUrl}">Verify Email Address</a></p><p>This link is single-use and expires in ${ttlHours} hours.</p>`,
    };
  }

  if (emailType === 'team_invitation') {
    const invitationUrl =
      typeof payload?.invitationUrl === 'string' ? payload.invitationUrl.trim() : '';
    if (!invitationUrl) {
      const err = new Error('Team invitation outbox payload requires an invitation URL.');
      err.code = 'OUTBOX_PAYLOAD_CORRUPT';
      err.permanent = true;
      throw err;
    }

    const teamName =
      typeof payload?.teamName === 'string' && payload.teamName.trim() !== ''
        ? payload.teamName.trim()
        : 'a SmartTask team';
    const inviterName =
      typeof payload?.inviterName === 'string' && payload.inviterName.trim() !== ''
        ? payload.inviterName.trim()
        : 'A team leader';
    const roleLabel =
      payload?.proposedRole === 'team_leader' ? 'Team Leader' : 'Team Member';
    const ttlHours = payload?.expiresInHours || 168;

    const safeTeamName = escapeHtml(teamName);
    const safeInviterName = escapeHtml(inviterName);
    const safeRoleLabel = escapeHtml(roleLabel);
    const safeInvitationUrl = escapeHtml(invitationUrl);

    return {
      to: recipientEmail,
      subject: `SmartTask Team Invitation: ${teamName}`,
      text: [
        `Hello,`,
        '',
        `${inviterName} has invited you to join "${teamName}" on SmartTask as a ${roleLabel}.`,
        '',
        'Review and accept or decline this invitation using the link below (requires an authenticated SmartTask account with this email address):',
        invitationUrl,
        '',
        `This invitation expires in ${ttlHours} hours.`,
        'If you do not recognize this team, you can safely ignore this email.',
      ].join('\n'),
      html: `<p>Hello,</p><p><strong>${safeInviterName}</strong> has invited you to join <strong>${safeTeamName}</strong> on SmartTask as a <strong>${safeRoleLabel}</strong>.</p><p>Sign in with your verified SmartTask account for this email address to accept or decline:</p><p><a href="${safeInvitationUrl}">Respond to Team Invitation</a></p><p>This invitation expires in ${ttlHours} hours.</p><p>If you do not recognize this team, you can safely ignore this email.</p>`,
    };
  }

  const err = new Error(`Unsupported outbox email type "${emailType}".`);
  err.code = 'OUTBOX_UNSUPPORTED_TYPE';
  err.permanent = true;
  throw err;
}

async function claimOutboxBatch(
  { limit = 10, leaseTimeoutMs = DEFAULT_LEASE_TIMEOUT_MS } = {},
  dbOverride = null,
) {
  return withRepeatableReadTransaction(async (trx) => {
    const leaseCutoff = new Date(Date.now() - leaseTimeoutMs);
    const candidates = await trx('email_outbox')
      .select(
        'id',
        'email_type',
        'recipient_email',
        'encrypted_payload',
        'attempt_count',
        'claim_generation',
      )
      .where(function whereClaimable() {
        this.where(function pendingReady() {
          this.where('status', 'pending').andWhere('next_attempt_at', '<=', trx.fn.now(3));
        }).orWhere(function staleProcessing() {
          this.where('status', 'processing')
            .whereNotNull('locked_at')
            .andWhere('locked_at', '<=', leaseCutoff);
        });
      })
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc')
      .limit(limit)
      .forUpdate()
      .skipLocked();

    const claimed = [];
    for (const row of candidates) {
      const priorGeneration = Number(row.claim_generation || 0);
      const nextGeneration = priorGeneration + 1;

      const updated = await trx('email_outbox')
        .where({
          id: row.id,
          claim_generation: priorGeneration,
        })
        .update({
          status: 'processing',
          locked_at: trx.fn.now(3),
          claim_generation: nextGeneration,
        });

      if (Number(updated) > 0) {
        claimed.push({
          id: Number(row.id),
          emailType: row.email_type,
          recipientEmail: row.recipient_email,
          encryptedPayload: row.encrypted_payload,
          attemptCount: Number(row.attempt_count || 0),
          claimGeneration: nextGeneration,
        });
      }
    }

    return claimed;
  }, dbOverride);
}

async function recordOutboxSuccess(claimedRow, dbOverride = null) {
  return withRepeatableReadTransaction(async (trx) => {
    const updated = await trx('email_outbox')
      .where({
        id: claimedRow.id,
        status: 'processing',
        claim_generation: claimedRow.claimGeneration,
      })
      .update({
        status: 'sent',
        sent_at: trx.fn.now(3),
        locked_at: null,
        last_error: null,
        encrypted_payload: '[SCRUBBED]',
        scrubbed_at: trx.fn.now(3),
      });

    return { updated: Number(updated) > 0 };
  }, dbOverride);
}

async function recordOutboxFailure(
  claimedRow,
  error,
  {
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    baseBackoffMs = DEFAULT_BASE_BACKOFF_MS,
    dbOverride = null,
  } = {},
) {
  return withRepeatableReadTransaction(async (trx) => {
    const nextAttempt = Number(claimedRow.attemptCount || 0) + 1;
    const isPermanent = Boolean(error?.permanent) || nextAttempt >= maxAttempts;
    const safeError = sanitizeOutboxError(error);

    if (isPermanent) {
      const updated = await trx('email_outbox')
        .where({
          id: claimedRow.id,
          status: 'processing',
          claim_generation: claimedRow.claimGeneration,
        })
        .update({
          status: 'dead_letter',
          attempt_count: nextAttempt,
          locked_at: null,
          last_error: safeError,
          encrypted_payload: '[SCRUBBED]',
          scrubbed_at: trx.fn.now(3),
        });

      return { outcome: Number(updated) > 0 ? 'dead_lettered' : 'stale_ignored' };
    }

    const delayMs = Math.min(baseBackoffMs * 2 ** (nextAttempt - 1), MAX_BACKOFF_MS);
    const updated = await trx('email_outbox')
      .where({
        id: claimedRow.id,
        status: 'processing',
        claim_generation: claimedRow.claimGeneration,
      })
      .update({
        status: 'pending',
        attempt_count: nextAttempt,
        next_attempt_at: new Date(Date.now() + delayMs),
        locked_at: null,
        last_error: safeError,
      });

    return { outcome: Number(updated) > 0 ? 'retried' : 'stale_ignored', nextAttempt, delayMs };
  }, dbOverride);
}

const CONFIG_MISSING_ERROR_CODES = new Set([
  'GMAIL_CREDENTIALS_MISSING',
  'GMAIL_OAUTH_CLIENT_MISSING',
  'GMAIL_OAUTH_CLIENT_INVALID',
  'GMAIL_TOKEN_KEYRING_UNAVAILABLE',
  'GMAIL_TOKEN_UNAVAILABLE',
  'GMAIL_PACKAGE_MISSING',
  'MAIL_TRANSPORT_NOT_CONFIGURED',
  'MAIL_TRANSPORT_INVALID',
  'MAIL_CREDENTIALS_MISSING',
  'MAIL_TRANSPORT_PACKAGE_MISSING',
]);

async function processClaimedOutboxRow(
  claimedRow,
  {
    transportOverride = null,
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    baseBackoffMs = DEFAULT_BASE_BACKOFF_MS,
    dbOverride = null,
    securityConfig = env.security,
    mailTransport = undefined,
    gmailClientPath = null,
    gmailClientJson = undefined,
    fsModule = fs,
    googleapisModule = null,
    getGmailSenderCredentialsFn = getGmailSenderCredentials,
  } = {},
) {
  const resolvedTransport = resolveMailTransport(transportOverride, {
    dbOverride,
    securityConfig,
    mailTransport,
    gmailClientPath,
    gmailClientJson,
    fsModule,
    googleapisModule,
    getGmailSenderCredentialsFn,
  });
  if (!resolvedTransport.configured) {
    const err = new Error(
      resolvedTransport.message || 'Email delivery transport is not configured.',
    );
    err.code = resolvedTransport.reason || 'MAIL_TRANSPORT_NOT_CONFIGURED';
    err.permanent =
      resolvedTransport.permanent !== undefined
        ? Boolean(resolvedTransport.permanent)
        : true;
    const failRes = await recordOutboxFailure(claimedRow, err, {
      maxAttempts,
      baseBackoffMs,
      dbOverride,
    });
    return {
      outcome: failRes.outcome,
      transportMissing: true,
      errorCode: err.code,
    };
  }

  let message;
  try {
    const payload = decryptOutboxPayload(
      {
        emailType: claimedRow.emailType,
        recipientEmail: claimedRow.recipientEmail,
        storedPayload: claimedRow.encryptedPayload,
      },
      securityConfig,
    );
    message = buildOutboxEmailContent({
      emailType: claimedRow.emailType,
      recipientEmail: claimedRow.recipientEmail,
      payload,
    });
  } catch (err) {
    const failRes = await recordOutboxFailure(claimedRow, err, {
      maxAttempts,
      baseBackoffMs,
      dbOverride,
    });
    return { outcome: failRes.outcome };
  }

  try {
    await resolvedTransport.transport.sendMail(message);
    const successRes = await recordOutboxSuccess(claimedRow, dbOverride);
    return { outcome: successRes.updated ? 'sent' : 'stale_ignored' };
  } catch (err) {
    const failRes = await recordOutboxFailure(claimedRow, err, {
      maxAttempts,
      baseBackoffMs,
      dbOverride,
    });
    const transportMissing = Boolean(
      err?.code && CONFIG_MISSING_ERROR_CODES.has(err.code),
    );
    return {
      outcome: failRes.outcome,
      ...(transportMissing ? { transportMissing: true } : {}),
      ...(err?.code ? { errorCode: err.code } : {}),
    };
  }
}

async function runOutboxWorkerPass({
  limit = 10,
  leaseTimeoutMs = DEFAULT_LEASE_TIMEOUT_MS,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  baseBackoffMs = DEFAULT_BASE_BACKOFF_MS,
  transportOverride = null,
  dbOverride = null,
  securityConfig = env.security,
  mailTransport = undefined,
  gmailClientPath = null,
  gmailClientJson = undefined,
  fsModule = fs,
  googleapisModule = null,
  getGmailSenderCredentialsFn = getGmailSenderCredentials,
} = {}) {
  const claimed = await claimOutboxBatch({ limit, leaseTimeoutMs }, dbOverride);
  const summary = {
    claimed: claimed.length,
    sent: 0,
    retried: 0,
    deadLettered: 0,
    staleIgnored: 0,
    unconfigured: false,
  };

  for (const row of claimed) {
    const res = await processClaimedOutboxRow(row, {
      transportOverride,
      maxAttempts,
      baseBackoffMs,
      dbOverride,
      securityConfig,
      mailTransport,
      gmailClientPath,
      gmailClientJson,
      fsModule,
      googleapisModule,
      getGmailSenderCredentialsFn,
    });
    if (res.transportMissing) summary.unconfigured = true;
    if (res.outcome === 'sent') summary.sent += 1;
    else if (res.outcome === 'retried') summary.retried += 1;
    else if (res.outcome === 'dead_lettered') summary.deadLettered += 1;
    else if (res.outcome === 'stale_ignored') summary.staleIgnored += 1;
  }

  return summary;
}

module.exports = {
  encryptOutboxPayload,
  decryptOutboxPayload,
  getMailConfigurationStatus,
  verifyMailConfigurationStatus,
  invalidateMailReadinessCache: invalidateGmailCredentialReadinessCache,
  resolveMailTransport,
  buildOutboxEmailContent,
  claimOutboxBatch,
  processClaimedOutboxRow,
  runOutboxWorkerPass,
};
