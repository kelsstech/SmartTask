/*
 * Pure loading, validation, governance-action, and error-mapping helpers for TeamDetailPage.
 * Backend authorization remains authoritative; never invents fixture data or tokens.
 */

import {
  canManageTeamInvitations,
  INVITATION_STATUSES,
} from './teamPermissions.js';
import {
  isValidIanaTimezone,
  TEAM_NAME_MAX,
  TEAM_NAME_MIN,
} from './teamsPageHelpers.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const REASON_MAX_LENGTH = 500;

export const INVITATION_FILTER_OPTIONS = Object.freeze([
  { value: 'all', label: 'All' },
  ...INVITATION_STATUSES.map((status) => ({
    value: status,
    label: status.charAt(0).toUpperCase() + status.slice(1),
  })),
]);

export function parseRouteTeamId(rawTeamId) {
  if (typeof rawTeamId !== 'string' && typeof rawTeamId !== 'number') {
    return null;
  }
  const trimmed = String(rawTeamId).trim();
  if (!/^[1-9]\d{0,18}$/.test(trimmed)) {
    return null;
  }
  const num = Number(trimmed);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

export function formatTeamDetailError(res, fallbackMessage) {
  if (!res || res.unavailable || res.status >= 500 || res.status === 0) {
    return {
      variant: 'blue',
      status: res?.status ?? 0,
      code: res?.code || 'SERVICE_UNAVAILABLE',
      unavailable: true,
      requiresSessionRefresh: false,
      message:
        res?.message ||
        'Teams service is temporarily unavailable. Please try again.',
    };
  }

  if (res.status === 401 || res.code === 'UNAUTHENTICATED') {
    return {
      variant: 'amber',
      status: 401,
      code: res.code || 'UNAUTHENTICATED',
      unavailable: false,
      requiresSessionRefresh: true,
      message:
        res.message || 'Your session has expired. Please sign in again.',
    };
  }

  if (res.code === 'TEAM_ARCHIVED') {
    return {
      variant: 'amber',
      status: 409,
      code: 'TEAM_ARCHIVED',
      unavailable: false,
      requiresSessionRefresh: false,
      message:
        res.message ||
        'This team has been archived and is now read-only.',
    };
  }

  if (res.status === 403) {
    return {
      variant: 'red',
      status: 403,
      code: res.code || 'FORBIDDEN',
      unavailable: false,
      requiresSessionRefresh: false,
      message:
        res.message ||
        'You do not have permission to perform this action on this team.',
    };
  }

  if (res.status === 404) {
    return {
      variant: 'red',
      status: 404,
      code: res.code || 'TEAM_NOT_FOUND',
      unavailable: false,
      requiresSessionRefresh: false,
      message:
        res.message ||
        fallbackMessage ||
        'Requested team resource was not found.',
    };
  }

  if (res.status === 409) {
    return {
      variant: 'amber',
      status: 409,
      code: res.code || 'CONFLICT',
      unavailable: false,
      requiresSessionRefresh: false,
      message: res.message || fallbackMessage || 'Action blocked by team state.',
    };
  }

  return {
    variant: 'red',
    status: res.status ?? 400,
    code: res.code || 'REQUEST_ERROR',
    unavailable: false,
    requiresSessionRefresh: false,
    message: res.message || fallbackMessage || 'Unable to complete request.',
  };
}

export async function loadTeamDetailData({
  teamId,
  getTeamFn,
  listTeamMembersFn,
  listTeamInvitationsFn,
  invitationStatus = 'all',
  currentUserId = null,
}) {
  const parsedTeamId = parseRouteTeamId(teamId);
  if (!parsedTeamId) {
    return {
      ok: false,
      error: {
        variant: 'red',
        status: 404,
        code: 'TEAM_NOT_FOUND',
        unavailable: false,
        requiresSessionRefresh: false,
        message: 'Invalid team ID in route.',
      },
    };
  }

  const [teamRes, membersRes] = await Promise.all([
    getTeamFn(parsedTeamId),
    listTeamMembersFn(parsedTeamId),
  ]);

  if (!teamRes?.ok || !teamRes.data?.team) {
    return {
      ok: false,
      error: formatTeamDetailError(teamRes, 'Team was not found or access was denied.'),
    };
  }

  const team = teamRes.data.team;

  if (!membersRes?.ok) {
    return {
      ok: false,
      error: formatTeamDetailError(
        membersRes,
        'Unable to load active members for this team.',
      ),
    };
  }

  const members = Array.isArray(membersRes.data?.members)
    ? membersRes.data.members
    : [];

  let invitations = [];
  let invitationsError = null;

  if (canManageTeamInvitations(team, currentUserId)) {
    const invRes = await listTeamInvitationsFn(parsedTeamId, {
      status: invitationStatus,
    });
    if (invRes?.ok) {
      invitations = Array.isArray(invRes.data?.invitations)
        ? invRes.data.invitations
        : [];
    } else {
      invitationsError = formatTeamDetailError(
        invRes,
        'Unable to load team invitations.',
      );
    }
  }

  return {
    ok: true,
    team,
    members,
    invitations,
    invitationsError,
  };
}

export function validateTeamSettingsForm({ name = '', timezone = '' } = {}) {
  const errors = {};
  const trimmedName = typeof name === 'string' ? name.trim() : '';

  if (!trimmedName) {
    errors.name = 'Team name is required.';
  } else if (
    trimmedName.length < TEAM_NAME_MIN ||
    trimmedName.length > TEAM_NAME_MAX
  ) {
    errors.name = `Team name must be between ${TEAM_NAME_MIN} and ${TEAM_NAME_MAX} characters.`;
  }

  const trimmedTimezone = typeof timezone === 'string' ? timezone.trim() : '';
  if (!trimmedTimezone || !isValidIanaTimezone(trimmedTimezone)) {
    errors.timezone =
      'Enter a valid non-empty IANA timezone identifier (e.g., UTC or Asia/Manila).';
  }

  return errors;
}

export function validateIssueInvitationForm({
  email = '',
  proposedRole = 'team_member',
} = {}) {
  const errors = {};
  const trimmedEmail = typeof email === 'string' ? email.trim() : '';

  if (!trimmedEmail) {
    errors.email = 'Invitee email address is required.';
  } else if (trimmedEmail.length > 255 || !EMAIL_REGEX.test(trimmedEmail)) {
    errors.email = 'Enter a valid email address.';
  }

  if (proposedRole !== 'team_member' && proposedRole !== 'team_leader') {
    errors.proposedRole = 'Role must be Team Member or Team Leader.';
  }

  return errors;
}

export function validateOptionalActionReason(reason = '') {
  if (typeof reason !== 'string') {
    return '';
  }
  const trimmed = reason.trim();
  if (trimmed.length > REASON_MAX_LENGTH) {
    return `Reason must be ${REASON_MAX_LENGTH} characters or fewer.`;
  }
  return '';
}

export async function submitTeamSettingsUpdate({
  teamId,
  formValues,
  inFlightLock,
  updateTeamFn,
}) {
  if (inFlightLock?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  const fieldErrors = validateTeamSettingsForm(formValues);
  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  if (inFlightLock) {
    inFlightLock.current = true;
  }

  try {
    const res = await updateTeamFn(teamId, {
      name: formValues.name.trim(),
      timezone: formValues.timezone.trim(),
    });

    if (!res?.ok) {
      return {
        ok: false,
        fieldErrors: {},
        error: formatTeamDetailError(res, 'Unable to update team settings.'),
      };
    }

    return {
      ok: true,
      team: res.data?.team || null,
    };
  } finally {
    if (inFlightLock) {
      inFlightLock.current = false;
    }
  }
}

export async function submitArchiveTeamAction({
  teamId,
  inFlightLock,
  archiveTeamFn,
}) {
  if (inFlightLock?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  if (inFlightLock) {
    inFlightLock.current = true;
  }

  try {
    const res = await archiveTeamFn(teamId);
    if (!res?.ok) {
      const formatted = formatTeamDetailError(res, 'Unable to archive team.');
      let blockerGuidance = formatted.message;
      if (res?.code === 'TEAM_HAS_PENDING_REQUESTS') {
        blockerGuidance =
          'Pending task requests still exist for this team. Resolve or cancel all pending requests before archiving.';
      } else if (res?.code === 'TEAM_HAS_PENDING_OWNERSHIP_TRANSFER') {
        blockerGuidance =
          'A pending ownership transfer exists for this team. Complete or cancel the ownership transfer before archiving.';
      }
      return {
        ok: false,
        error: {
          ...formatted,
          message: blockerGuidance,
        },
      };
    }

    return {
      ok: true,
      team: res.data?.team || null,
      revokedInvitationIds: Array.isArray(res.data?.revokedInvitationIds)
        ? res.data.revokedInvitationIds
        : [],
    };
  } finally {
    if (inFlightLock) {
      inFlightLock.current = false;
    }
  }
}

export async function submitAppointInitialLeader({
  teamId,
  ownerUserId,
  targetUserId,
  inFlightLock,
  appointInitialTeamLeaderFn,
}) {
  if (inFlightLock?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  const parsedTarget = parseRouteTeamId(targetUserId);
  if (!parsedTarget) {
    return {
      ok: false,
      validationError: 'Select an active non-owner member to appoint.',
    };
  }

  if (ownerUserId && parsedTarget === Number(ownerUserId)) {
    return {
      ok: false,
      validationError:
        'The Team Owner cannot appoint themselves as the initial Team Leader.',
    };
  }

  if (inFlightLock) {
    inFlightLock.current = true;
  }

  try {
    const res = await appointInitialTeamLeaderFn(teamId, parsedTarget);
    if (!res?.ok) {
      return {
        ok: false,
        error: formatTeamDetailError(
          res,
          'Unable to appoint initial Team Leader.',
        ),
      };
    }

    return {
      ok: true,
      membership: res.data?.membership || null,
    };
  } finally {
    if (inFlightLock) {
      inFlightLock.current = false;
    }
  }
}

export async function submitChangeMemberRole({
  teamId,
  userId,
  teamRole,
  reason = '',
  inFlightLock,
  changeTeamMemberRoleFn,
}) {
  if (inFlightLock?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  const reasonErr = validateOptionalActionReason(reason);
  if (reasonErr) {
    return { ok: false, validationError: reasonErr };
  }

  if (inFlightLock) {
    inFlightLock.current = true;
  }

  try {
    const payload = { teamRole };
    if (typeof reason === 'string' && reason.trim()) {
      payload.reason = reason.trim();
    }

    const res = await changeTeamMemberRoleFn(teamId, userId, payload);
    if (!res?.ok) {
      return {
        ok: false,
        error: formatTeamDetailError(res, 'Unable to change member role.'),
      };
    }

    return {
      ok: true,
      changed: Boolean(res.data?.changed),
      membership: res.data?.membership || null,
    };
  } finally {
    if (inFlightLock) {
      inFlightLock.current = false;
    }
  }
}

export async function submitRemoveMember({
  teamId,
  userId,
  reason = '',
  inFlightLock,
  removeTeamMemberFn,
}) {
  if (inFlightLock?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  const reasonErr = validateOptionalActionReason(reason);
  if (reasonErr) {
    return { ok: false, validationError: reasonErr };
  }

  if (inFlightLock) {
    inFlightLock.current = true;
  }

  try {
    const payload = {};
    if (typeof reason === 'string' && reason.trim()) {
      payload.reason = reason.trim();
    }

    const res = await removeTeamMemberFn(teamId, userId, payload);
    if (!res?.ok) {
      const formatted = formatTeamDetailError(res, 'Unable to remove member.');
      const isHandoverBlocked =
        res?.code === 'PROJECT_LEADER_REPLACEMENT_REQUIRED' ||
        res?.code === 'TASK_HANDOVER_REQUIRED' ||
        res?.code === 'INELIGIBLE_PROJECT_LEADER_REPLACEMENT' ||
        res?.code === 'INELIGIBLE_TASK_REPLACEMENT';

      return {
        ok: false,
        handoverBlocked: isHandoverBlocked
          ? {
              code: res.code,
              backendMessage: formatted.message,
              explanation:
                res.code === 'PROJECT_LEADER_REPLACEMENT_REQUIRED'
                  ? 'This member currently leads one or more active projects. Reassign project leadership in Projects before removing this member (interactive handover assignment is not yet available in this screen).'
                  : 'This member has active incomplete task assignments that require handover to another eligible member before removal (interactive handover assignment is not yet available in this screen).',
            }
          : null,
        error: formatted,
      };
    }

    return {
      ok: true,
      data: res.data,
    };
  } finally {
    if (inFlightLock) {
      inFlightLock.current = false;
    }
  }
}

export async function submitLeaveTeamAction({
  teamId,
  reason = '',
  inFlightLock,
  leaveTeamFn,
}) {
  if (inFlightLock?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  const reasonErr = validateOptionalActionReason(reason);
  if (reasonErr) {
    return { ok: false, validationError: reasonErr };
  }

  if (inFlightLock) {
    inFlightLock.current = true;
  }

  try {
    const payload = {};
    if (typeof reason === 'string' && reason.trim()) {
      payload.reason = reason.trim();
    }

    const res = await leaveTeamFn(teamId, payload);
    if (!res?.ok) {
      return {
        ok: false,
        error: formatTeamDetailError(res, 'Unable to leave this team.'),
      };
    }

    return {
      ok: true,
      data: res.data,
    };
  } finally {
    if (inFlightLock) {
      inFlightLock.current = false;
    }
  }
}

export async function submitIssueInvitationAction({
  teamId,
  formValues,
  inFlightLock,
  issueTeamInvitationFn,
}) {
  if (inFlightLock?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  const fieldErrors = validateIssueInvitationForm(formValues);
  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  if (inFlightLock) {
    inFlightLock.current = true;
  }

  try {
    const res = await issueTeamInvitationFn(teamId, {
      email: formValues.email.trim(),
      proposedRole: formValues.proposedRole || 'team_member',
    });

    if (!res?.ok) {
      return {
        ok: false,
        fieldErrors: {},
        error: formatTeamDetailError(res, 'Unable to issue invitation.'),
      };
    }

    return {
      ok: true,
      invitation: res.data?.invitation || null,
    };
  } finally {
    if (inFlightLock) {
      inFlightLock.current = false;
    }
  }
}

export async function submitRevokeInvitationAction({
  teamId,
  invitationId,
  inFlightLock,
  revokeTeamInvitationFn,
}) {
  if (inFlightLock?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  if (inFlightLock) {
    inFlightLock.current = true;
  }

  try {
    const res = await revokeTeamInvitationFn(teamId, invitationId);
    if (!res?.ok) {
      return {
        ok: false,
        error: formatTeamDetailError(res, 'Unable to revoke invitation.'),
      };
    }

    return {
      ok: true,
      invitation: res.data?.invitation || null,
    };
  } finally {
    if (inFlightLock) {
      inFlightLock.current = false;
    }
  }
}
