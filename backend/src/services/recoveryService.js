const crypto = require('node:crypto');
const { env } = require('../config/env');

/**
 * Approved REC-3 session secret derivation:
 * Uses dedicated SERVER_RECOVERY_KEYS strictly separate from CSRF_HMAC_KEYS
 * and BROWSER_QUOTA_HMAC_KEYS. Zero session secrets are ever stored in Redis.
 */
function deriveRecoverySessionSecret(
  { signupId, pendingTokenHash, verifiedSub, recoveryKeyVersion },
  securityConfig = env.security,
) {
  const keyring = securityConfig.serverRecoveryKeys || {};
  const secretKey = recoveryKeyVersion ? keyring[String(recoveryKeyVersion)] : null;

  if (!secretKey) {
    const error = new Error('Recovery signing key version is unavailable.');
    error.statusCode = 503;
    error.code = 'RECOVERY_KEY_UNAVAILABLE';
    throw error;
  }

  const input = `st_rec:v1:${signupId}:${pendingTokenHash}:${verifiedSub}`;
  return crypto.createHmac('sha256', secretKey).update(input, 'utf8').digest('base64url');
}

module.exports = {
  deriveRecoverySessionSecret,
};
