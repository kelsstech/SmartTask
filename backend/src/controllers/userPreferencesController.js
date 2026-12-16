const userPreferencesService = require('../services/userPreferencesService');

function createUserPreferencesController(service = userPreferencesService) {
  async function getPreferences(req, res) {
    try {
      const result = await service.getPreferences({
        actorUser: req.authUser,
      });

      return res.status(result.status || 200).json(result);
    } catch (error) {
      const status = error.statusCode || 500;

      return res.status(status).json({
        ok: false,
        code: error.code || 'USER_PREFERENCES_READ_FAILED',
        message:
          status === 503
            ? 'Settings service is temporarily unavailable.'
            : 'Unable to load user preferences.',
      });
    }
  }

  async function updatePreferences(req, res) {
    try {
      const result = await service.updatePreferences({
        actorUser: req.authUser,
        preferences: req.body,
      });

      return res.status(result.status || 200).json(result);
    } catch (error) {
      const status = error.statusCode || 500;

      return res.status(status).json({
        ok: false,
        code: error.code || 'USER_PREFERENCES_UPDATE_FAILED',
        message:
          status === 503
            ? 'Settings service is temporarily unavailable.'
            : 'Unable to update user preferences.',
      });
    }
  }

  return {
    getPreferences,
    updatePreferences,
  };
}

module.exports = {
  createUserPreferencesController,
  ...createUserPreferencesController(),
};
