const taskRequestService = require('../services/taskRequestService');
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
    `task_request_${operation}_failed`,
    { code: error?.code || 'UNEXPECTED_ERROR' },
    req,
  );

  if (error?.code === 'UNAUTHENTICATED') {
    return sendErrorResponse(
      res,
      401,
      'UNAUTHENTICATED',
      'Authentication required.',
    );
  }

  if (
    error?.code === 'DATABASE_UNAVAILABLE' ||
    error?.code === 'SERVICE_UNAVAILABLE'
  ) {
    return sendErrorResponse(
      res,
      error.statusCode || 503,
      error.code,
      'Task request service is temporarily unavailable.',
    );
  }

  return sendErrorResponse(
    res,
    500,
    'INTERNAL_SERVER_ERROR',
    'Unable to process task request operation.',
  );
}

function createTaskRequestController(service = taskRequestService) {
  async function listTeamTaskRequests(req, res) {
    try {
      const result = await service.listTeamTaskRequests({
        actorUser: req.authUser,
        teamId: req.params?.teamId,
        query: req.query,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        scope: result.scope,
        requests: result.requests,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'list_team', req, res);
    }
  }

  async function submitTeamTaskRequest(req, res) {
    try {
      const result = await service.submitTeamTaskRequest({
        actorUser: req.authUser,
        teamId: req.params?.teamId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(201).json({
        ok: true,
        request: result.request,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'submit_team', req, res);
    }
  }

  async function listProjectTaskRequests(req, res) {
    try {
      const result = await service.listProjectTaskRequests({
        actorUser: req.authUser,
        projectId: req.params?.projectId,
        query: req.query,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        scope: result.scope,
        requests: result.requests,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'list_project', req, res);
    }
  }

  async function submitProjectTaskRequest(req, res) {
    try {
      const result = await service.submitProjectTaskRequest({
        actorUser: req.authUser,
        projectId: req.params?.projectId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(201).json({
        ok: true,
        request: result.request,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'submit_project', req, res);
    }
  }

  async function getTaskRequest(req, res) {
    try {
      const result = await service.getTaskRequestById({
        actorUser: req.authUser,
        requestId: req.params?.requestId,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        request: result.request,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'get', req, res);
    }
  }

  async function approveTaskRequest(req, res) {
    try {
      const result = await service.approveTaskRequest({
        actorUser: req.authUser,
        requestId: req.params?.requestId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        request: result.request,
        task: result.task || null,
        cancelledRequestIds: result.cancelledRequestIds || [],
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'approve', req, res);
    }
  }

  async function rejectTaskRequest(req, res) {
    try {
      const result = await service.rejectTaskRequest({
        actorUser: req.authUser,
        requestId: req.params?.requestId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        request: result.request,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'reject', req, res);
    }
  }

  async function cancelTaskRequest(req, res) {
    try {
      const result = await service.cancelTaskRequest({
        actorUser: req.authUser,
        requestId: req.params?.requestId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        request: result.request,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'cancel', req, res);
    }
  }

  return {
    listTeamTaskRequests,
    submitTeamTaskRequest,
    listProjectTaskRequests,
    submitProjectTaskRequest,
    getTaskRequest,
    approveTaskRequest,
    rejectTaskRequest,
    cancelTaskRequest,
  };
}

const defaultController = createTaskRequestController();

module.exports = {
  ...defaultController,
  createTaskRequestController,
};
