const notificationService = require('../services/notificationService');
const { logSecurityEvent } = require('../utils/securityLogger');

function sendErrorResponse(res, status, code, message) {
  return res.status(status).json({
    ok: false,
    code,
    message,
  });
}

function handleUnexpectedControllerError(error, operation, req, res) {
  logSecurityEvent(
    'error',
    `notification_${operation}_failed`,
    { code: error?.code || 'UNEXPECTED_ERROR' },
    req,
  );

  if (error?.code === 'UNAUTHENTICATED') {
    return sendErrorResponse(res, 401, 'UNAUTHENTICATED', 'Authentication required.');
  }

  if (
    error?.code === 'DATABASE_UNAVAILABLE' ||
    error?.code === 'SERVICE_UNAVAILABLE'
  ) {
    return sendErrorResponse(
      res,
      error.statusCode || 503,
      error.code,
      'Notification service is temporarily unavailable.',
    );
  }

  return sendErrorResponse(
    res,
    500,
    'INTERNAL_SERVER_ERROR',
    'Unable to process notification request.',
  );
}

function createNotificationController(service = notificationService) {
  async function listNotifications(req, res) {
    try {
      const result = await service.listUserNotifications({
        actorUser: req.authUser,
        query: req.query,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        notifications: result.notifications,
        unreadCount: result.unreadCount,
        pagination: result.pagination,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'list', req, res);
    }
  }

  async function getUnreadCount(req, res) {
    try {
      const result = await service.getUnreadNotificationCount({
        actorUser: req.authUser,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        unreadCount: result.unreadCount,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'unread_count', req, res);
    }
  }

  async function markRead(req, res) {
    try {
      const result = await service.markNotificationAsRead({
        actorUser: req.authUser,
        notificationId: req.params?.notificationId,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        changed: result.changed,
        notification: result.notification,
        unreadCount: result.unreadCount,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'mark_read', req, res);
    }
  }

  async function markAllRead(req, res) {
    try {
      const result = await service.markAllNotificationsAsRead({
        actorUser: req.authUser,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        updatedCount: result.updatedCount,
        unreadCount: result.unreadCount,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'mark_all_read', req, res);
    }
  }

  return {
    listNotifications,
    getUnreadCount,
    markRead,
    markAllRead,
  };
}

const defaultController = createNotificationController();

module.exports = {
  ...defaultController,
  createNotificationController,
};
