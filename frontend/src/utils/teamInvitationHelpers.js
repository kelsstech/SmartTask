/*
 * Pure helpers for Team Invitation Response workflow.
 * Never log or expose raw invitation tokens in error text or metadata.
 */

export function extractInvitationTokenFromSearch(searchString) {
  if (typeof searchString !== 'string' || !searchString.trim()) {
    return '';
  }

  try {
    const query = searchString.startsWith('?')
      ? searchString.slice(1)
      : searchString;
    const params = new URLSearchParams(query);
    const raw = params.get('token');
    return typeof raw === 'string' ? raw.trim() : '';
  } catch {
    return '';
  }
}

export function resolveInvitationTokenInput({
  urlToken = '',
  manualToken = '',
  useManualEntry = false,
} = {}) {
  const cleanUrlToken = typeof urlToken === 'string' ? urlToken.trim() : '';
  const cleanManualToken =
    typeof manualToken === 'string' ? manualToken.trim() : '';
  const hasUrlToken = Boolean(cleanUrlToken);
  const isManualMode = !hasUrlToken || Boolean(useManualEntry);

  return {
    hasUrlToken,
    isManualMode,
    activeToken: isManualMode ? cleanManualToken : cleanUrlToken,
  };
}

export function formatProposedTeamRole(role) {
  if (role === 'team_leader') {
    return 'Team Leader';
  }
  return 'Team Member';
}

export function mapInvitationResponseError(res) {
  if (!res || res.unavailable || res.status >= 500 || res.status === 0) {
    return {
      variant: 'blue',
      title: 'Team Invitation Service Unavailable',
      message:
        res?.message ||
        'Unable to reach the Teams service right now. Please try again shortly.',
      requiresSessionRefresh: false,
    };
  }

  if (res.status === 401 || res.code === 'UNAUTHENTICATED') {
    return {
      variant: 'amber',
      title: 'Authentication Required',
      message:
        res.message ||
        'Your session has expired. Sign in again to respond to this invitation.',
      requiresSessionRefresh: true,
    };
  }

  if (res.code === 'EMAIL_VERIFICATION_REQUIRED') {
    return {
      variant: 'amber',
      title: 'Email Verification Required',
      message:
        res.message ||
        'Verify your email address before accepting or declining team invitations.',
      requiresSessionRefresh: false,
    };
  }

  if (res.status === 404 || res.code === 'INVITATION_NOT_FOUND') {
    return {
      variant: 'red',
      title: 'Invitation Not Found',
      message:
        res.message ||
        'This invitation was not found or belongs to a different email address. Confirm you are signed in with the invited SmartTask account.',
      requiresSessionRefresh: false,
    };
  }

  if (res.status === 410 || res.code === 'INVITATION_EXPIRED') {
    return {
      variant: 'amber',
      title: 'Invitation Expired',
      message:
        res.message ||
        'This team invitation has expired. Ask a Team Owner or Team Leader to issue a new invitation.',
      requiresSessionRefresh: false,
    };
  }

  if (res.code === 'ALREADY_TEAM_MEMBER') {
    return {
      variant: 'amber',
      title: 'Already a Team Member',
      message: res.message || 'You are already an active member of this team.',
      requiresSessionRefresh: false,
    };
  }

  if (res.code === 'TEAM_ARCHIVED') {
    return {
      variant: 'amber',
      title: 'Team Archived',
      message:
        res.message ||
        'This team is archived and can no longer accept new invitations.',
      requiresSessionRefresh: false,
    };
  }

  if (res.code === 'INVITATION_NOT_PENDING' || res.status === 409) {
    return {
      variant: 'amber',
      title: 'Invitation Already Handled',
      message:
        res.message ||
        'This invitation is no longer pending (it may have already been accepted, declined, or revoked).',
      requiresSessionRefresh: false,
    };
  }

  if (res.status === 400 || res.code === 'INVALID_INVITATION_TOKEN') {
    return {
      variant: 'red',
      title: 'Invalid Invitation Token',
      message:
        res.message ||
        'The invitation token format is invalid. Check the link from your email or paste the complete token.',
      requiresSessionRefresh: false,
    };
  }

  return {
    variant: 'red',
    title: 'Unable to Process Invitation',
    message: res.message || 'Unable to process this team invitation response.',
    requiresSessionRefresh: false,
  };
}

/**
 * Coordinates a single in-flight accept/decline action with duplicate-submission
 * locking and raw-token validation without ever logging token contents.
 */
export async function submitTeamInvitationAction({
  action,
  rawToken,
  inFlightLock,
  acceptFn,
  declineFn,
}) {
  if (inFlightLock?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  if (action !== 'accept' && action !== 'decline') {
    return {
      ok: false,
      validationError: 'Select either Accept or Decline to respond.',
    };
  }

  const trimmedToken = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (!trimmedToken) {
    return {
      ok: false,
      validationError: 'Enter the invitation token from your email to respond.',
    };
  }

  if (inFlightLock) {
    inFlightLock.current = true;
  }

  try {
    const apiCall = action === 'accept' ? acceptFn : declineFn;
    const res = await apiCall(trimmedToken);

    if (res?.ok) {
      return {
        ok: true,
        action,
        data: res.data,
      };
    }

    return {
      ok: false,
      res,
      feedback: mapInvitationResponseError(res),
    };
  } finally {
    if (inFlightLock) {
      inFlightLock.current = false;
    }
  }
}
