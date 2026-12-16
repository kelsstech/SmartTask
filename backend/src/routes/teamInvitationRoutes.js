const express = require('express');
const teamInvitationController = require('../controllers/teamInvitationController');
const { createRequireAuth } = require('../middleware/authMiddleware');
const { createRequireCsrf } = require('../middleware/csrfMiddleware');

function createTeamInvitationRouter({
  controller = teamInvitationController,
  requireAuthFn = createRequireAuth,
  requireCsrfFn = createRequireCsrf,
} = {}) {
  const router = express.Router();
  const requireAuth = requireAuthFn();
  const requireSessionCsrf = requireCsrfFn('sess');

  router.get('/pending', requireAuth, controller.listPendingInvitations);
  router.post(
    '/accept',
    requireAuth,
    requireSessionCsrf,
    controller.acceptInvitation,
  );
  router.post(
    '/decline',
    requireAuth,
    requireSessionCsrf,
    controller.declineInvitation,
  );

  return router;
}

module.exports = {
  createTeamInvitationRouter,
};
