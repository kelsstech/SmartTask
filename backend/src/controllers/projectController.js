const projectService = require('../services/projectService');
const projectMembershipService = require('../services/projectMembershipService');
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
    `project_${operation}_failed`,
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
      'Project service is temporarily unavailable.',
    );
  }

  return sendErrorResponse(
    res,
    500,
    'INTERNAL_SERVER_ERROR',
    'Unable to process project request.',
  );
}

function createProjectController(
  service = projectService,
  membershipService = projectMembershipService,
) {
  async function createTeamProject(req, res) {
    try {
      const result = await service.createProject({
        actorUser: req.authUser,
        teamId: req.params?.teamId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(201).json({
        ok: true,
        project: result.project,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'create', req, res);
    }
  }

  async function listTeamProjects(req, res) {
    try {
      const result = await service.listTeamProjects({
        actorUser: req.authUser,
        teamId: req.params?.teamId,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        teamId: result.teamId,
        projects: result.projects,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'list', req, res);
    }
  }

  async function getProjectDetails(req, res) {
    try {
      const result = await service.getProjectDetails({
        actorUser: req.authUser,
        projectId: req.params?.projectId,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        project: result.project,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'details', req, res);
    }
  }

  async function updateProject(req, res) {
    try {
      const result = await service.updateProject({
        actorUser: req.authUser,
        projectId: req.params?.projectId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        project: result.project,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'update', req, res);
    }
  }

  async function archiveProject(req, res) {
    try {
      const result = await service.archiveProject({
        actorUser: req.authUser,
        projectId: req.params?.projectId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        project: result.project,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'archive', req, res);
    }
  }

  async function listProjectMembers(req, res) {
    try {
      const result = await membershipService.listProjectMembers({
        actorUser: req.authUser,
        projectId: req.params?.projectId,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        teamId: result.teamId,
        projectId: result.projectId,
        members: result.members,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'list_members', req, res);
    }
  }

  async function addProjectMember(req, res) {
    try {
      const result = await membershipService.addProjectMember({
        actorUser: req.authUser,
        projectId: req.params?.projectId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(201).json({
        ok: true,
        readded: result.readded,
        membership: result.membership,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'add_member', req, res);
    }
  }

  async function changeProjectMemberRole(req, res) {
    try {
      const result = await membershipService.changeProjectMemberRole({
        actorUser: req.authUser,
        projectId: req.params?.projectId,
        targetUserId: req.params?.userId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        projectId: result.projectId,
        changed: result.changed,
        replacedLeaderUserId: result.replacedLeaderUserId,
        membership: result.membership,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'change_member_role', req, res);
    }
  }

  async function removeProjectMember(req, res) {
    try {
      const result = await membershipService.removeProjectMember({
        actorUser: req.authUser,
        projectId: req.params?.projectId,
        targetUserId: req.params?.userId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        teamId: result.teamId,
        projectId: result.projectId,
        removedUserId: result.removedUserId,
        replacedLeaderUserId: result.replacedLeaderUserId,
        reassignedTaskIds: result.reassignedTaskIds,
        cancelledRequestIds: result.cancelledRequestIds,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'remove_member', req, res);
    }
  }

  return {
    createTeamProject,
    listTeamProjects,
    getProjectDetails,
    updateProject,
    archiveProject,
    listProjectMembers,
    addProjectMember,
    changeProjectMemberRole,
    removeProjectMember,
  };
}

const defaultController = createProjectController();

module.exports = {
  ...defaultController,
  createProjectController,
};
