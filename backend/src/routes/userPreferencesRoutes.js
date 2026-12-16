const express = require('express');
const userPreferencesController = require('../controllers/userPreferencesController');
const { createRequireAuth } = require('../middleware/authMiddleware');
const { createRequireCsrf } = require('../middleware/csrfMiddleware');

function createUserPreferencesRouter({
  controller = userPreferencesController,
  requireAuthFn = createRequireAuth,
  requireCsrfFn = createRequireCsrf,
} = {}) {
  const router = express.Router();
  const requireAuth = requireAuthFn();
  const requireSessionCsrf = requireCsrfFn('sess');

  router.get('/preferences', requireAuth, controller.getPreferences);
  router.put(
    '/preferences',
    requireAuth,
    requireSessionCsrf,
    controller.updatePreferences,
  );

  return router;
}

module.exports = { createUserPreferencesRouter };
