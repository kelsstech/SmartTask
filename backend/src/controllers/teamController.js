const teamService = require('../services/teamService');
const teamInvitationService = require('../services/teamInvitationService');
const teamMembershipService = require('../services/teamMembershipService');
const projectService = require('../services/projectService');
const teamActivityService = require('../services/teamActivityService');
const coLeaderDelegationService = require('../services/coLeaderDelegationService');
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
    `team_${operation}_failed`,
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
    error?.code === 'SERVICE_UNAVAILABLE' ||
    error?.code === 'OUTBOX_KEYRING_UNAVAILABLE'
  ) {
    return sendErrorResponse(
      res,
      error.statusCode || 503,
      error.code,
      'Team service is temporarily unavailable.',
    );
  }

  return sendErrorResponse(
    res,
    500,
    'INTERNAL_SERVER_ERROR',
    'Unable to process team request.',
  );
}

function createTeamController(
  service = teamService,
  invitationService = teamInvitationService,
  membershipService = teamMembershipService,
  projectSvc = projectService,
  activitySvc = teamActivityService,
  delegationSvc = coLeaderDelegationService,
) {
  async function createTeam(req, res) {
    try {
      const result = await service.createTeam({
        actorUser: req.authUser,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(201).json({
        ok: true,
        team: result.team,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'create', req, res);
    }
  }

  async function listTeams(req, res) {
    try {
      const result = await service.listTeams({
        actorUser: req.authUser,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        teams: result.teams,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'list', req, res);
    }
  }

  async function getTeamDetails(req, res) {
    try {
      const result = await service.getTeamDetails({
        actorUser: req.authUser,
        teamId: req.params?.teamId,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        team: result.team,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'details', req, res);
    }
  }

  async function updateTeam(req, res) {
    try {
      const result = await service.updateTeam({
        actorUser: req.authUser,
        teamId: req.params?.teamId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        team: result.team,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'update', req, res);
    }
  }

  async function archiveTeam(req, res) {
    try {
      const result = await service.archiveTeam({
        actorUser: req.authUser,
        teamId: req.params?.teamId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        team: result.team,
        revokedInvitationIds: result.revokedInvitationIds,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'archive', req, res);
    }
  }

  async function listTeamMembers(req, res) {
    try {
      const result = await service.listTeamMembers({
        actorUser: req.authUser,
        teamId: req.params?.teamId,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        teamId: result.teamId,
        members: result.members,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'members_list', req, res);
    }
  }

  async function appointInitialLeader(req, res) {
    try {
      const result = await invitationService.appointInitialTeamLeader({
        actorUser: req.authUser,
        teamId: req.params?.teamId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        teamId: result.teamId,
        membership: result.membership,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'appoint_leader', req, res);
    }
  }

  async function issueInvitation(req, res) {
    try {
      const result = await invitationService.issueTeamInvitation({
        actorUser: req.authUser,
        teamId: req.params?.teamId,
        payload: req.body,
        frontendOrigin: req.get('origin') || undefined,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(201).json({
        ok: true,
        invitation: result.invitation,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'issue_invitation', req, res);
    }
  }

  async function listInvitations(req, res) {
    try {
      const result = await invitationService.listTeamInvitations({
        actorUser: req.authUser,
        teamId: req.params?.teamId,
        status: req.query?.status,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        teamId: result.teamId,
        invitations: result.invitations,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'list_invitations', req, res);
    }
  }

  async function revokeInvitation(req, res) {
    try {
      const result = await invitationService.revokeTeamInvitation({
        actorUser: req.authUser,
        teamId: req.params?.teamId,
        invitationId: req.params?.invitationId,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        invitation: result.invitation,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'revoke_invitation', req, res);
    }
  }

  async function changeMemberRole(req, res) {
    try {
      const result = await membershipService.changeTeamMemberRole({
        actorUser: req.authUser,
        teamId: req.params?.teamId,
        targetUserId: req.params?.userId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        teamId: result.teamId,
        changed: result.changed,
        revokedDelegationIds: result.revokedDelegationIds,
        membership: result.membership,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'change_member_role', req, res);
    }
  }

  async function removeMember(req, res) {
    try {
      const result = await membershipService.removeTeamMember({
        actorUser: req.authUser,
        teamId: req.params?.teamId,
        targetUserId: req.params?.userId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        teamId: result.teamId,
        removedUserId: result.removedUserId,
        reassignedTaskIds: result.reassignedTaskIds,
        replacedProjectLeaderProjectIds: result.replacedProjectLeaderProjectIds,
        revokedDelegationIds: result.revokedDelegationIds,
        removedProjectMembershipIds: result.removedProjectMembershipIds,
        cancelledRequestIds: result.cancelledRequestIds,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'remove_member', req, res);
    }
  }

  async function leaveTeam(req, res) {
    try {
      const result = await membershipService.leaveTeam({
        actorUser: req.authUser,
        teamId: req.params?.teamId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        teamId: result.teamId,
        userId: result.userId,
        membershipStatus: result.membershipStatus,
        reassignedTaskIds: result.reassignedTaskIds,
        replacedProjectLeaderProjectIds: result.replacedProjectLeaderProjectIds,
        revokedDelegationIds: result.revokedDelegationIds,
        removedProjectMembershipIds: result.removedProjectMembershipIds,
        cancelledRequestIds: result.cancelledRequestIds,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'leave_team', req, res);
    }
  }

  async function createTeamProject(req, res) {
    try {
      const result = await projectSvc.createProject({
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
      return handleUnexpectedControllerError(error, 'create_project', req, res);
    }
  }

  async function listTeamProjects(req, res) {
    try {
      const result = await projectSvc.listTeamProjects({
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
      return handleUnexpectedControllerError(error, 'list_projects', req, res);
    }
  }

  async function listTeamActivity(req, res) {
    try {
      const result = await activitySvc.listTeamActivity({
        actorUser: req.authUser,
        teamId: req.params?.teamId,
        query: req.query,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        teamId: result.teamId,
        activities: result.activities,
        pagination: result.pagination,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'activity_list', req, res);
    }
  }

  async function listDelegations(req, res) {
    try {
      const result = await delegationSvc.listTeamDelegations({
        actorUser: req.authUser,
        teamId: req.params?.teamId,
        query: req.query,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        teamId: result.teamId,
        delegations: result.delegations,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'list_delegations', req, res);
    }
  }

  async function grantDelegation(req, res) {
    try {
      const result = await delegationSvc.grantCoLeaderDelegation({
        actorUser: req.authUser,
        teamId: req.params?.teamId,
        targetUserId: req.params?.userId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(201).json({
        ok: true,
        teamId: result.teamId,
        delegation: result.delegation,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'grant_delegation', req, res);
    }
  }

  async function revokeDelegation(req, res) {
    try {
      const result = await delegationSvc.revokeCoLeaderDelegation({
        actorUser: req.authUser,
        teamId: req.params?.teamId,
        targetUserId: req.params?.userId,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        teamId: result.teamId,
        delegation: result.delegation,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'revoke_delegation', req, res);
    }
  }

  return {
    createTeam,
    listTeams,
    getTeamDetails,
    updateTeam,
    archiveTeam,
    listTeamMembers,
    listTeamActivity,
    listDelegations,
    grantDelegation,
    revokeDelegation,
    appointInitialLeader,
    issueInvitation,
    listInvitations,
    revokeInvitation,
    changeMemberRole,
    removeMember,
    leaveTeam,
    createTeamProject,
    listTeamProjects,
  };
}

const defaultController = createTeamController();

module.exports = {
  ...defaultController,
  createTeamController,
};
