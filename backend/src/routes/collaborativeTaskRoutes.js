const express = require('express');
const collaborativeTaskController = require('../controllers/collaborativeTaskController');
const { createRequireAuth } = require('../middleware/authMiddleware');
const { createRequireCsrf } = require('../middleware/csrfMiddleware');

function createCollaborativeTaskRouter({
  controller = collaborativeTaskController,
  requireAuthFn = createRequireAuth,
  requireCsrfFn = createRequireCsrf,
} = {}) {
  const router = express.Router();
  const requireAuth = requireAuthFn();
  const requireSessionCsrf = requireCsrfFn('sess');

  router.get('/teams/:teamId/tasks', requireAuth, controller.listTeamTasks);
  router.post(
    '/teams/:teamId/tasks',
    requireAuth,
    requireSessionCsrf,
    controller.createTeamTask,
  );

  router.get(
    '/projects/:projectId/tasks',
    requireAuth,
    controller.listProjectTasks,
  );
  router.post(
    '/projects/:projectId/tasks',
    requireAuth,
    requireSessionCsrf,
    controller.createProjectTask,
  );

  router.get('/collaborative-tasks/:taskId', requireAuth, controller.getTask);
  router.patch(
    '/collaborative-tasks/:taskId',
    requireAuth,
    requireSessionCsrf,
    controller.updateTaskDetails,
  );
  router.patch(
    '/collaborative-tasks/:taskId/assignee',
    requireAuth,
    requireSessionCsrf,
    controller.reassignTask,
  );
  router.patch(
    '/collaborative-tasks/:taskId/progress',
    requireAuth,
    requireSessionCsrf,
    controller.updateTaskProgress,
  );
  router.post(
    '/collaborative-tasks/:taskId/complete',
    requireAuth,
    requireSessionCsrf,
    controller.completeTask,
  );
  router.post(
    '/collaborative-tasks/:taskId/reopen',
    requireAuth,
    requireSessionCsrf,
    controller.reopenTask,
  );
  router.post(
    '/collaborative-tasks/:taskId/archive',
    requireAuth,
    requireSessionCsrf,
    controller.archiveTask,
  );
  router.post(
    '/collaborative-tasks/:taskId/restore',
    requireAuth,
    requireSessionCsrf,
    controller.restoreTask,
  );

  return router;
}

module.exports = {
  createCollaborativeTaskRouter,
};
