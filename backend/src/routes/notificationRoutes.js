const express = require('express');
const notificationController = require('../controllers/notificationController');
const { createRequireAuth } = require('../middleware/authMiddleware');
const { createRequireCsrf } = require('../middleware/csrfMiddleware');

function createNotificationRouter({
  controller = notificationController,
  requireAuthFn = createRequireAuth,
  requireCsrfFn = createRequireCsrf,
} = {}) {
  const router = express.Router();
  const requireAuth = requireAuthFn();
  const requireSessionCsrf = requireCsrfFn('sess');

  router.get('/', requireAuth, controller.listNotifications);
  router.get('/unread-count', requireAuth, controller.getUnreadCount);
  router.post('/read-all', requireAuth, requireSessionCsrf, controller.markAllRead);
  router.post(
    '/:notificationId/read',
    requireAuth,
    requireSessionCsrf,
    controller.markRead,
  );

  return router;
}

module.exports = {
  createNotificationRouter,
};
