/*
 * Pure validation, data-loading, and presentation helpers for TeamsPage.
 * Never invents fixture data or exposes raw invitation tokens.
 */

export const TEAM_NAME_MIN = 2;
export const TEAM_NAME_MAX = 150;
export const TEAM_SLUG_MIN = 2;
export const TEAM_SLUG_MAX = 160;
export const TEAM_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const TEAM_TIMEZONE_MAX = 64;

export function isValidIanaTimezone(rawTimezone) {
  if (typeof rawTimezone !== 'string') {
    return false;
  }
  const trimmed = rawTimezone.trim();
  if (!trimmed || trimmed.length > TEAM_TIMEZONE_MAX) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

export function validateCreateTeamForm({
  name = '',
  slug = '',
  timezone = '',
} = {}) {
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

  const trimmedSlug = typeof slug === 'string' ? slug.trim().toLowerCase() : '';
  if (trimmedSlug) {
    if (
      trimmedSlug.length < TEAM_SLUG_MIN ||
      trimmedSlug.length > TEAM_SLUG_MAX ||
      !TEAM_SLUG_REGEX.test(trimmedSlug)
    ) {
      errors.slug =
        'Slug must be 2–160 characters using lowercase letters, numbers, and single hyphens.';
    }
  }

  const trimmedTimezone = typeof timezone === 'string' ? timezone.trim() : '';
  if (trimmedTimezone && !isValidIanaTimezone(trimmedTimezone)) {
    errors.timezone = 'Enter a valid IANA timezone identifier (e.g., UTC or Asia/Manila).';
  }

  return errors;
}

export function buildCreateTeamPayload({
  name = '',
  slug = '',
  timezone = '',
} = {}) {
  const payload = {
    name: typeof name === 'string' ? name.trim() : '',
  };

  const trimmedSlug = typeof slug === 'string' ? slug.trim().toLowerCase() : '';
  if (trimmedSlug) {
    payload.slug = trimmedSlug;
  }

  const trimmedTimezone = typeof timezone === 'string' ? timezone.trim() : '';
  if (trimmedTimezone) {
    payload.timezone = trimmedTimezone;
  }

  return payload;
}

export function formatTeamTimestamp(isoString) {
  if (!isoString) {
    return null;
  }
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: '2-digit',
    year: 'numeric',
  });
}

export function formatInvitationProposedRole(proposedRole) {
  return proposedRole === 'team_leader' ? 'Team Leader' : 'Team Member';
}

export function resolvePendingInvitationPresentation(invitation) {
  const rawToken =
    typeof invitation?.rawToken === 'string' && invitation.rawToken.trim()
      ? invitation.rawToken.trim()
      : '';

  return {
    hasAuthorizedToken: Boolean(rawToken),
    respondPath: rawToken
      ? `/team-invitations/respond?token=${encodeURIComponent(rawToken)}`
      : null,
    instruction: rawToken
      ? 'Open the invitation response page to accept or decline this invitation.'
      : 'Use the invitation link sent to your email address to accept or decline this invitation.',
  };
}

export async function loadTeamsOverview({
  listTeamsFn,
  listPendingInvitationsFn,
}) {
  const [teamsRes, invitationsRes] = await Promise.all([
    listTeamsFn(),
    listPendingInvitationsFn(),
  ]);

  const teams =
    teamsRes?.ok && Array.isArray(teamsRes.data?.teams)
      ? teamsRes.data.teams
      : [];
  const invitations =
    invitationsRes?.ok && Array.isArray(invitationsRes.data?.invitations)
      ? invitationsRes.data.invitations
      : [];

  return {
    teamsOk: Boolean(teamsRes?.ok),
    teams,
    teamsError: teamsRes?.ok
      ? null
      : {
          status: teamsRes?.status ?? 0,
          code: teamsRes?.code || null,
          unavailable: Boolean(teamsRes?.unavailable),
          message:
            teamsRes?.message || 'Unable to load your teams right now.',
        },
    invitationsOk: Boolean(invitationsRes?.ok),
    invitations,
    invitationsError: invitationsRes?.ok
      ? null
      : {
          status: invitationsRes?.status ?? 0,
          code: invitationsRes?.code || null,
          unavailable: Boolean(invitationsRes?.unavailable),
          message:
            invitationsRes?.message ||
            'Unable to check pending team invitations right now.',
        },
  };
}

export async function submitCreateTeam({
  formValues,
  inFlightLock,
  createTeamFn,
  listTeamsFn,
}) {
  if (inFlightLock?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  const fieldErrors = validateCreateTeamForm(formValues);
  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  if (inFlightLock) {
    inFlightLock.current = true;
  }

  try {
    const payload = buildCreateTeamPayload(formValues);
    const createRes = await createTeamFn(payload);

    if (!createRes?.ok) {
      const nextFieldErrors = {};
      if (createRes?.code === 'SLUG_TAKEN') {
        nextFieldErrors.slug =
          createRes.message || 'That team slug is already in use.';
      }
      return {
        ok: false,
        fieldErrors: nextFieldErrors,
        error: {
          status: createRes?.status ?? 0,
          code: createRes?.code || null,
          unavailable: Boolean(createRes?.unavailable),
          message:
            createRes?.message || 'Unable to create the team right now.',
        },
      };
    }

    const createdTeam = createRes.data?.team || null;
    const refreshRes = await listTeamsFn();
    const refreshedTeams =
      refreshRes?.ok && Array.isArray(refreshRes.data?.teams)
        ? refreshRes.data.teams
        : null;

    return {
      ok: true,
      createdTeam,
      refreshedTeams,
      refreshFailed: !refreshRes?.ok,
    };
  } finally {
    if (inFlightLock) {
      inFlightLock.current = false;
    }
  }
}
