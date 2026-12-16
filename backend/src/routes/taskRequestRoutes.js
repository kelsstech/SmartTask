const express = require('express');
const taskRequestController = require('../controllers/taskRequestController');
const { createRequireAuth } = require('../middleware/authMiddleware');
const { createRequireCsrf } = require('../middleware/csrfMiddleware');

function createTaskRequestRouter({
  controller = taskRequestController,
  requireAuthFn = createRequireAuth,
  requireCsrfFn = createRequireCsrf,
} = {}) {
  const router = express.Router();
  const requireAuth = requireAuthFn();
  const requireSessionCsrf = requireCsrfFn('sess');

  router.get(
    '/teams/:teamId/task-requests',
    requireAuth,
    controller.listTeamTaskRequests,
  );
  router.post(
    '/teams/:teamId/task-requests',
    requireAuth,
    requireSessionCsrf,
    controller.submitTeamTaskRequest,
  );

  router.get(
    '/projects/:projectId/task-requests',
    requireAuth,
    controller.listProjectTaskRequests,
  );
  router.post(
    '/projects/:projectId/task-requests',
    requireAuth,
    requireSessionCsrf,
    controller.submitProjectTaskRequest,
  );

  router.get('/task-requests/:requestId', requireAuth, controller.getTaskRequest);
  router.post(
    '/task-requests/:requestId/approve',
    requireAuth,
    requireSessionCsrf,
    controller.approveTaskRequest,
  );
  router.post(
    '/task-requests/:requestId/reject',
    requireAuth,
    requireSessionCsrf,
    controller.rejectTaskRequest,
  );
  router.post(
    '/task-requests/:requestId/cancel',
    requireAuth,
    requireSessionCsrf,
    controller.cancelTaskRequest,
  );

  return router;
}

module.exports = {
  createTaskRequestRouter,
};
