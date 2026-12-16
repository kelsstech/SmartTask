const soloTaskService = require('../services/soloTaskService');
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
    `solo_task_${operation}_failed`,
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
      'Task service is temporarily unavailable.',
    );
  }

  return sendErrorResponse(
    res,
    500,
    'INTERNAL_SERVER_ERROR',
    'Unable to process solo task request.',
  );
}

function createSoloTaskController(service = soloTaskService) {
  async function listTasks(req, res) {
    try {
      const includeArchived =
        String(req.query?.includeArchived || '').trim().toLowerCase() === 'true';

      const result = await service.listSoloTasks({
        userId: req.authUser?.id,
        includeArchived,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        workspace: result.workspace,
        tasks: result.tasks,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'list', req, res);
    }
  }

  async function getTask(req, res) {
    try {
      const result = await service.getSoloTaskById({
        userId: req.authUser?.id,
        taskId: req.params?.taskId,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        task: result.task,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'get', req, res);
    }
  }

  async function createTask(req, res) {
    try {
      const result = await service.createSoloTask({
        userId: req.authUser?.id,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(201).json({
        ok: true,
        task: result.task,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'create', req, res);
    }
  }

  async function updateTask(req, res) {
    try {
      const result = await service.updateSoloTaskDetails({
        userId: req.authUser?.id,
        taskId: req.params?.taskId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        task: result.task,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'update', req, res);
    }
  }

  async function updateTaskProgress(req, res) {
    try {
      const result = await service.updateSoloTaskProgress({
        userId: req.authUser?.id,
        taskId: req.params?.taskId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        task: result.task,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'progress', req, res);
    }
  }

  async function completeTask(req, res) {
    try {
      const result = await service.completeSoloTask({
        userId: req.authUser?.id,
        taskId: req.params?.taskId,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        task: result.task,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'complete', req, res);
    }
  }

  async function reopenTask(req, res) {
    try {
      const result = await service.reopenSoloTask({
        userId: req.authUser?.id,
        taskId: req.params?.taskId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        task: result.task,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'reopen', req, res);
    }
  }

  async function archiveTask(req, res) {
    try {
      const result = await service.archiveSoloTask({
        userId: req.authUser?.id,
        taskId: req.params?.taskId,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        task: result.task,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'archive', req, res);
    }
  }

  return {
    listTasks,
    getTask,
    createTask,
    updateTask,
    updateTaskProgress,
    completeTask,
    reopenTask,
    archiveTask,
  };
}

const defaultController = createSoloTaskController();

module.exports = {
  ...defaultController,
  createSoloTaskController,
};
