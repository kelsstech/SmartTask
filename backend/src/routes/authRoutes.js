const express = require('express');
const authController = require('../controllers/authController');
const { createRequireCsrf } = require('../middleware/csrfMiddleware');
const { createAuthRateLimiter } = require('../middleware/rateLimitMiddleware');

function createAuthRouter({
  controller = authController,
  requireCsrfFn = createRequireCsrf,
  rateLimiterFactory = createAuthRateLimiter,
} = {}) {
  const router = express.Router();

  const loginLimiter = rateLimiterFactory({
    windowMs: 15 * 60 * 1000,
    max: 20,
    code: 'RATE_LIMIT_EXCEEDED',
    message: 'Too many sign-in attempts. Please wait a few minutes and try again.',
  });

  const oauthLimiter = rateLimiterFactory({
    windowMs: 10 * 60 * 1000,
    max: 30,
    code: 'RATE_LIMIT_EXCEEDED',
    message: 'Too many Google OAuth attempts. Please wait before trying again.',
  });

  const pendingLimiter = rateLimiterFactory({
    windowMs: 10 * 60 * 1000,
    max: 30,
    code: 'RATE_LIMIT_EXCEEDED',
    message: 'Too many sign-up completion attempts. Please try again shortly.',
  });

  const registerLimiter = rateLimiterFactory({
    windowMs: 15 * 60 * 1000,
    max: 15,
    code: 'RATE_LIMIT_EXCEEDED',
    message: 'Too many account creation attempts. Please wait a few minutes before trying again.',
  });

  const verifyLimiter = rateLimiterFactory({
    windowMs: 15 * 60 * 1000,
    max: 30,
    code: 'RATE_LIMIT_EXCEEDED',
    message: 'Too many email verification attempts. Please wait before trying again.',
  });

  const resendLimiter = rateLimiterFactory({
    windowMs: 15 * 60 * 1000,
    max: 10,
    code: 'RATE_LIMIT_EXCEEDED',
    message: 'Too many verification email requests. Please wait before requesting another link.',
  });

  router.get('/csrf', controller.getCsrfToken);
  router.get('/me', controller.getCurrentSession);

  router.post('/register', registerLimiter, requireCsrfFn('anon'), controller.postRegister);
  router.post('/verify-email', verifyLimiter, requireCsrfFn('anon'), controller.postVerifyEmail);
  router.post(
    '/resend-verification',
    resendLimiter,
    requireCsrfFn('anon'),
    controller.postResendVerification,
  );
  router.post('/login', loginLimiter, requireCsrfFn('anon'), controller.postLogin);
  router.post('/logout', requireCsrfFn('sess'), controller.postLogout);

  router.get('/google', oauthLimiter, controller.startGoogleOAuth);
  router.get('/google/callback', oauthLimiter, controller.handleGoogleCallback);
  router.get('/google/pending-signup', controller.getPendingSignupDetails);
  router.post(
    '/google/complete-signup',
    pendingLimiter,
    requireCsrfFn('pend'),
    controller.postCompletePendingSignup,
  );
  router.post(
    '/google/pending-signup/recover',
    pendingLimiter,
    requireCsrfFn('pend'),
    controller.postRecoverPendingSignup,
  );

  return router;
}

module.exports = {
  createAuthRouter,
};
