const express = require('express');
const soloTaskController = require('../controllers/soloTaskController');
const { createRequireAuth } = require('../middleware/authMiddleware');
const { createRequireCsrf } = require('../middleware/csrfMiddleware');

function createSoloTaskRouter({
  controller = soloTaskController,
  requireAuthFn = createRequireAuth,
  requireCsrfFn = createRequireCsrf,
} = {}) {
  const router = express.Router();
  const requireAuth = requireAuthFn();
  const requireSessionCsrf = requireCsrfFn('sess');

  router.get('/', requireAuth, controller.listTasks);
  router.get('/:taskId', requireAuth, controller.getTask);
  router.post('/', requireAuth, requireSessionCsrf, controller.createTask);
  router.patch('/:taskId', requireAuth, requireSessionCsrf, controller.updateTask);
  router.patch(
    '/:taskId/progress',
    requireAuth,
    requireSessionCsrf,
    controller.updateTaskProgress,
  );
  router.post(
    '/:taskId/complete',
    requireAuth,
    requireSessionCsrf,
    controller.completeTask,
  );
  router.post(
    '/:taskId/reopen',
    requireAuth,
    requireSessionCsrf,
    controller.reopenTask,
  );
  router.post(
    '/:taskId/archive',
    requireAuth,
    requireSessionCsrf,
    controller.archiveTask,
  );

  return router;
}

module.exports = {
  createSoloTaskRouter,
};
