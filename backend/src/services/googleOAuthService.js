const crypto = require('node:crypto');
const { env } = require('../config/env');

let googleAuthLibrary = null;

function isGoogleOAuthConfigured() {
  return Boolean(
    env.google.clientId &&
      env.google.clientSecret &&
      env.google.redirectUri,
  );
}

function getOAuth2Client() {
  if (!isGoogleOAuthConfigured()) {
    const error = new Error('Google OAuth configuration is incomplete.');
    error.statusCode = 503;
    error.code = 'GOOGLE_OAUTH_UNAVAILABLE';
    throw error;
  }

  if (!googleAuthLibrary) {
    try {
      googleAuthLibrary = require('google-auth-library');
    } catch {
      const depErr = new Error('Package "google-auth-library" is not installed.');
      depErr.statusCode = 503;
      depErr.code = 'AUTH_DEPENDENCY_MISSING';
      throw depErr;
    }
  }

  const { OAuth2Client } = googleAuthLibrary;
  return new OAuth2Client(
    env.google.clientId,
    env.google.clientSecret,
    env.google.redirectUri,
  );
}

function createPkcePair() {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto
    .createHash('sha256')
    .update(codeVerifier, 'ascii')
    .digest('base64url');
  return { codeVerifier, codeChallenge };
}

function buildGoogleAuthorizationUrl({ state, nonce, codeChallenge, loginHint = null }) {
  const client = getOAuth2Client();
  const options = {
    access_type: 'online',
    scope: ['openid', 'email', 'profile'],
    prompt: 'select_account',
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  };
  if (loginHint) {
    options.login_hint = loginHint;
  }
  return client.generateAuthUrl(options);
}

/**
 * Single-attempt authorization code exchange (OAuth-B: 0 automatic retries on uncertain timeout).
 */
async function exchangeAndVerifyGoogleCode({ code, codeVerifier, expectedNonce }) {
  const client = getOAuth2Client();

  const { tokens } = await client.getToken({
    code,
    codeVerifier,
    redirect_uri: env.google.redirectUri,
  });

  if (!tokens?.id_token) {
    const err = new Error('Google token response did not include an ID token.');
    err.statusCode = 400;
    err.code = 'OAUTH_MISSING_ID_TOKEN';
    throw err;
  }

  const ticket = await client.verifyIdToken({
    idToken: tokens.id_token,
    audience: env.google.clientId,
  });

  const payload = ticket.getPayload();
  if (
    !payload ||
    (payload.iss !== 'https://accounts.google.com' && payload.iss !== 'accounts.google.com') ||
    payload.nonce !== expectedNonce ||
    payload.email_verified !== true ||
    !payload.sub ||
    !payload.email
  ) {
    const err = new Error('Google ID token claims failed validation.');
    err.statusCode = 401;
    err.code = 'OAUTH_INVALID_CLAIMS';
    throw err;
  }

  return {
    sub: String(payload.sub),
    email: String(payload.email).trim().toLowerCase(),
    name: payload.name ? String(payload.name).trim() : '',
    authTime: typeof payload.auth_time === 'number' ? payload.auth_time : null,
  };
}

module.exports = {
  isGoogleOAuthConfigured,
  createPkcePair,
  buildGoogleAuthorizationUrl,
  exchangeAndVerifyGoogleCode,
};
