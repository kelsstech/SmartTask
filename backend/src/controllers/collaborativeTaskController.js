const collaborativeTaskService = require('../services/collaborativeTaskService');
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
    `collaborative_task_${operation}_failed`,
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
      'Collaborative task service is temporarily unavailable.',
    );
  }

  return sendErrorResponse(
    res,
    500,
    'INTERNAL_SERVER_ERROR',
    'Unable to process collaborative task request.',
  );
}

function createCollaborativeTaskController(
  service = collaborativeTaskService,
) {
  async function listTeamTasks(req, res) {
    try {
      const result = await service.listTeamTasks({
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
        tasks: result.tasks,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'list_team', req, res);
    }
  }

  async function createTeamTask(req, res) {
    try {
      const result = await service.createTeamTask({
        actorUser: req.authUser,
        teamId: req.params?.teamId,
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
      return handleUnexpectedControllerError(error, 'create_team', req, res);
    }
  }

  async function listProjectTasks(req, res) {
    try {
      const result = await service.listProjectTasks({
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
        tasks: result.tasks,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'list_project', req, res);
    }
  }

  async function createProjectTask(req, res) {
    try {
      const result = await service.createProjectTask({
        actorUser: req.authUser,
        projectId: req.params?.projectId,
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
      return handleUnexpectedControllerError(error, 'create_project', req, res);
    }
  }

  async function getTask(req, res) {
    try {
      const result = await service.getCollaborativeTaskById({
        actorUser: req.authUser,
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

  async function updateTaskDetails(req, res) {
    try {
      const result = await service.updateCollaborativeTaskDetails({
        actorUser: req.authUser,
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
      return handleUnexpectedControllerError(error, 'update_details', req, res);
    }
  }

  async function reassignTask(req, res) {
    try {
      const result = await service.reassignCollaborativeTask({
        actorUser: req.authUser,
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
      return handleUnexpectedControllerError(error, 'reassign', req, res);
    }
  }

  async function updateTaskProgress(req, res) {
    try {
      const result = await service.updateCollaborativeTaskProgress({
        actorUser: req.authUser,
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
      const result = await service.completeCollaborativeTask({
        actorUser: req.authUser,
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
      const result = await service.reopenCollaborativeTask({
        actorUser: req.authUser,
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
      const result = await service.archiveCollaborativeTask({
        actorUser: req.authUser,
        taskId: req.params?.taskId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        task: result.task,
        cancelledRequestIds: result.cancelledRequestIds || [],
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'archive', req, res);
    }
  }

  async function restoreTask(req, res) {
    try {
      const result = await service.restoreCollaborativeTask({
        actorUser: req.authUser,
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
      return handleUnexpectedControllerError(error, 'restore', req, res);
    }
  }

  return {
    listTeamTasks,
    createTeamTask,
    listProjectTasks,
    createProjectTask,
    getTask,
    updateTaskDetails,
    reassignTask,
    updateTaskProgress,
    completeTask,
    reopenTask,
    archiveTask,
    restoreTask,
  };
}

const defaultController = createCollaborativeTaskController();

module.exports = {
  ...defaultController,
  createCollaborativeTaskController,
};
