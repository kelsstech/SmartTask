const taskDependencyService = require('../services/taskDependencyService');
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
    `task_dependency_${operation}_failed`,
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
      'Task dependency service is temporarily unavailable.',
    );
  }

  return sendErrorResponse(
    res,
    500,
    'INTERNAL_SERVER_ERROR',
    'Unable to process task dependency request.',
  );
}

function createTaskDependencyController(service = taskDependencyService) {
  async function listCollaborativeDependencies(req, res) {
    try {
      const result = await service.listCollaborativeTaskDependencies({
        actorUser: req.authUser,
        taskId: req.params?.taskId,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        taskId: result.taskId,
        scopeType: result.scopeType,
        teamId: result.teamId,
        projectId: result.projectId,
        dependencies: result.dependencies,
        dependents: result.dependents,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'collab_list', req, res);
    }
  }

  async function addCollaborativeDependency(req, res) {
    try {
      const result = await service.addCollaborativeTaskDependency({
        actorUser: req.authUser,
        taskId: req.params?.taskId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(201).json({
        ok: true,
        dependency: result.dependency,
        dependencies: result.dependencies,
        dependents: result.dependents,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'collab_add', req, res);
    }
  }

  async function removeCollaborativeDependency(req, res) {
    try {
      const result = await service.removeCollaborativeTaskDependency({
        actorUser: req.authUser,
        taskId: req.params?.taskId,
        prerequisiteTaskId: req.params?.prerequisiteTaskId,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        removedPrerequisiteTaskId: result.removedPrerequisiteTaskId,
        dependencies: result.dependencies,
        dependents: result.dependents,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'collab_remove', req, res);
    }
  }

  async function listSoloDependencies(req, res) {
    try {
      const result = await service.listSoloTaskDependencies({
        actorUser: req.authUser,
        taskId: req.params?.taskId,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        taskId: result.taskId,
        scopeType: result.scopeType,
        dependencies: result.dependencies,
        dependents: result.dependents,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'solo_list', req, res);
    }
  }

  async function addSoloDependency(req, res) {
    try {
      const result = await service.addSoloTaskDependency({
        actorUser: req.authUser,
        taskId: req.params?.taskId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(201).json({
        ok: true,
        dependency: result.dependency,
        dependencies: result.dependencies,
        dependents: result.dependents,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'solo_add', req, res);
    }
  }

  async function removeSoloDependency(req, res) {
    try {
      const result = await service.removeSoloTaskDependency({
        actorUser: req.authUser,
        taskId: req.params?.taskId,
        prerequisiteTaskId: req.params?.prerequisiteTaskId,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        removedPrerequisiteTaskId: result.removedPrerequisiteTaskId,
        dependencies: result.dependencies,
        dependents: result.dependents,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'solo_remove', req, res);
    }
  }

  return {
    listCollaborativeDependencies,
    addCollaborativeDependency,
    removeCollaborativeDependency,
    listSoloDependencies,
    addSoloDependency,
    removeSoloDependency,
  };
}

const defaultController = createTaskDependencyController();

module.exports = {
  ...defaultController,
  createTaskDependencyController,
};
