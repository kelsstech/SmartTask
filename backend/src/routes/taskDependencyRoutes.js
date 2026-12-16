const express = require('express');
const taskDependencyController = require('../controllers/taskDependencyController');
const { createRequireAuth } = require('../middleware/authMiddleware');
const { createRequireCsrf } = require('../middleware/csrfMiddleware');

function createTaskDependencyRouter({
  controller = taskDependencyController,
  requireAuthFn = createRequireAuth,
  requireCsrfFn = createRequireCsrf,
} = {}) {
  const router = express.Router();
  const requireAuth = requireAuthFn();
  const requireSessionCsrf = requireCsrfFn('sess');

  router.get(
    '/collaborative-tasks/:taskId/dependencies',
    requireAuth,
    controller.listCollaborativeDependencies,
  );
  router.post(
    '/collaborative-tasks/:taskId/dependencies',
    requireAuth,
    requireSessionCsrf,
    controller.addCollaborativeDependency,
  );
  router.delete(
    '/collaborative-tasks/:taskId/dependencies/:prerequisiteTaskId',
    requireAuth,
    requireSessionCsrf,
    controller.removeCollaborativeDependency,
  );

  router.get(
    '/solo-tasks/:taskId/dependencies',
    requireAuth,
    controller.listSoloDependencies,
  );
  router.post(
    '/solo-tasks/:taskId/dependencies',
    requireAuth,
    requireSessionCsrf,
    controller.addSoloDependency,
  );
  router.delete(
    '/solo-tasks/:taskId/dependencies/:prerequisiteTaskId',
    requireAuth,
    requireSessionCsrf,
    controller.removeSoloDependency,
  );

  return router;
}

module.exports = {
  createTaskDependencyRouter,
};
