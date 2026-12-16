const express = require('express');
const teamController = require('../controllers/teamController');
const { createRequireAuth } = require('../middleware/authMiddleware');
const { createRequireCsrf } = require('../middleware/csrfMiddleware');

function createTeamRouter({
  controller = teamController,
  requireAuthFn = createRequireAuth,
  requireCsrfFn = createRequireCsrf,
} = {}) {
  const router = express.Router();
  const requireAuth = requireAuthFn();
  const requireSessionCsrf = requireCsrfFn('sess');

  router.post('/', requireAuth, requireSessionCsrf, controller.createTeam);
  router.get('/', requireAuth, controller.listTeams);
  router.get('/:teamId', requireAuth, controller.getTeamDetails);
  router.get('/:teamId/activity', requireAuth, controller.listTeamActivity);
  router.patch(
    '/:teamId',
    requireAuth,
    requireSessionCsrf,
    controller.updateTeam,
  );
  router.post(
    '/:teamId/archive',
    requireAuth,
    requireSessionCsrf,
    controller.archiveTeam,
  );
  router.get('/:teamId/members', requireAuth, controller.listTeamMembers);
  router.post(
    '/:teamId/leader',
    requireAuth,
    requireSessionCsrf,
    controller.appointInitialLeader,
  );
  router.post(
    '/:teamId/invitations',
    requireAuth,
    requireSessionCsrf,
    controller.issueInvitation,
  );
  router.get('/:teamId/invitations', requireAuth, controller.listInvitations);
  router.post(
    '/:teamId/invitations/:invitationId/revoke',
    requireAuth,
    requireSessionCsrf,
    controller.revokeInvitation,
  );
  router.patch(
    '/:teamId/members/:userId/role',
    requireAuth,
    requireSessionCsrf,
    controller.changeMemberRole,
  );
  router.post(
    '/:teamId/members/:userId/remove',
    requireAuth,
    requireSessionCsrf,
    controller.removeMember,
  );
  router.post(
    '/:teamId/leave',
    requireAuth,
    requireSessionCsrf,
    controller.leaveTeam,
  );
  router.get('/:teamId/delegations', requireAuth, controller.listDelegations);
  router.post(
    '/:teamId/members/:userId/delegations',
    requireAuth,
    requireSessionCsrf,
    controller.grantDelegation,
  );
  router.post(
    '/:teamId/members/:userId/delegations/revoke',
    requireAuth,
    requireSessionCsrf,
    controller.revokeDelegation,
  );
  router.post(
    '/:teamId/projects',
    requireAuth,
    requireSessionCsrf,
    controller.createTeamProject,
  );
  router.get(
    '/:teamId/projects',
    requireAuth,
    controller.listTeamProjects,
  );

  return router;
}

module.exports = {
  createTeamRouter,
};
