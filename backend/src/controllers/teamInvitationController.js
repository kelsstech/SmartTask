const teamInvitationService = require('../services/teamInvitationService');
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
    `team_invitation_${operation}_failed`,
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
      'Team invitation service is temporarily unavailable.',
    );
  }

  return sendErrorResponse(
    res,
    500,
    'INTERNAL_SERVER_ERROR',
    'Unable to process team invitation request.',
  );
}

function createTeamInvitationController(service = teamInvitationService) {
  async function listPendingInvitations(req, res) {
    try {
      const result = await service.listMyPendingInvitations({
        actorUser: req.authUser,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        invitations: result.invitations,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'pending_list', req, res);
    }
  }

  async function acceptInvitation(req, res) {
    try {
      const result = await service.acceptTeamInvitation({
        actorUser: req.authUser,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        invitation: result.invitation,
        membership: result.membership,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'accept', req, res);
    }
  }

  async function declineInvitation(req, res) {
    try {
      const result = await service.declineTeamInvitation({
        actorUser: req.authUser,
        payload: req.body,
      });

      if (!result.ok) {
        return sendErrorResponse(res, result.status, result.code, result.message);
      }

      return res.status(200).json({
        ok: true,
        invitation: result.invitation,
      });
    } catch (error) {
      return handleUnexpectedControllerError(error, 'decline', req, res);
    }
  }

  return {
    listPendingInvitations,
    acceptInvitation,
    declineInvitation,
  };
}

const defaultController = createTeamInvitationController();

module.exports = {
  ...defaultController,
  createTeamInvitationController,
};
