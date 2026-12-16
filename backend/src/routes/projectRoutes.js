const express = require('express');
const projectController = require('../controllers/projectController');
const { createRequireAuth } = require('../middleware/authMiddleware');
const { createRequireCsrf } = require('../middleware/csrfMiddleware');

function createProjectRouter({
  controller = projectController,
  requireAuthFn = createRequireAuth,
  requireCsrfFn = createRequireCsrf,
} = {}) {
  const router = express.Router();
  const requireAuth = requireAuthFn();
  const requireSessionCsrf = requireCsrfFn('sess');

  router.get('/:projectId', requireAuth, controller.getProjectDetails);
  router.patch(
    '/:projectId',
    requireAuth,
    requireSessionCsrf,
    controller.updateProject,
  );
  router.post(
    '/:projectId/archive',
    requireAuth,
    requireSessionCsrf,
    controller.archiveProject,
  );
  router.get('/:projectId/members', requireAuth, controller.listProjectMembers);
  router.post(
    '/:projectId/members',
    requireAuth,
    requireSessionCsrf,
    controller.addProjectMember,
  );
  router.patch(
    '/:projectId/members/:userId/role',
    requireAuth,
    requireSessionCsrf,
    controller.changeProjectMemberRole,
  );
  router.post(
    '/:projectId/members/:userId/remove',
    requireAuth,
    requireSessionCsrf,
    controller.removeProjectMember,
  );

  return router;
}

module.exports = {
  createProjectRouter,
};
