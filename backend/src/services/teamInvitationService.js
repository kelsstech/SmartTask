const { env } = require('../config/env');
const {
  TEAM_ROLES,
  authFail,
  evaluateTeamAccess,
  findTeamById,
  isActiveTeam,
  isTeamOwner,
  normalizeActorContext,
  parsePositiveIntId,
  runLockedAuthorization,
  runReadAuthorization,
  verifyTeamAccess,
} = require('./authorizationService');
const { generateOpaqueSecret } = require('./authService');
const { sha256Hex } = require('./csrfService');
const { createNotification } = require('./notificationService');
const { encryptOutboxPayload } = require('./outboxService');
const { normalizeEmail, validateEmail } = require('../validators/authValidators');
const {
  parseInvitationId,
  parseTeamId,
  validateAppointInitialLeaderPayload,
  validateCreateInvitationPayload,
  validateInvitationStatusFilter,
  validateInvitationTokenPayload,
} = require('../validators/teamValidators');

const DEFAULT_TEAM_INVITATION_TTL_HOURS = 168;

function resolveInvitationTtlHours(overrideTtlHours) {
  if (
    Number.isInteger(overrideTtlHours) &&
    overrideTtlHours >= 1 &&
    overrideTtlHours <= 720
  ) {
    return overrideTtlHours;
  }

  const rawEnv = process.env.TEAM_INVITATION_TTL_HOURS;
  if (rawEnv !== undefined && String(rawEnv).trim() !== '') {
    const parsed = Number(String(rawEnv).trim());
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 720) {
      return parsed;
    }
  }

  return DEFAULT_TEAM_INVITATION_TTL_HOURS;
}

function serializeIsoTimestamp(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function isMysqlDupEntry(error, keyFragment = null) {
  if (!error) return false;
  const code = error.code || error?.cause?.code;
  const errno = error.errno || error?.cause?.errno;
  if (code !== 'ER_DUP_ENTRY' && errno !== 1062) {
    return false;
  }
  if (!keyFragment) return true;
  const msg = String(error.sqlMessage || error.message || '');
  return msg === '' || msg.includes(keyFragment) || msg === 'ER_DUP_ENTRY';
}

function serializeInvitation(row) {
  const result = {
    id: Number(row.id),
    teamId: Number(row.team_id),
    inviteeEmail: row.invitee_email,
    inviteeUserId:
      row.invitee_user_id === null || row.invitee_user_id === undefined
        ? null
        : Number(row.invitee_user_id),
    invitedBy: Number(row.invited_by),
    proposedRole: row.proposed_team_role,
    status: row.status,
    expiresAt: serializeIsoTimestamp(row.expires_at),
    respondedAt: serializeIsoTimestamp(row.responded_at),
    createdAt: serializeIsoTimestamp(row.created_at),
  };

  if (row.team_name !== undefined) {
    result.teamName = row.team_name;
  }
  if (row.team_slug !== undefined) {
    result.teamSlug = row.team_slug;
  }

  return result;
}

function serializeAppointedMembership(row, ownerUserId) {
  return {
    id: Number(row.id),
    teamId: Number(row.team_id),
    userId: Number(row.user_id),
    teamRole: row.team_role,
    status: row.status,
    isOwner: Number(row.user_id) === Number(ownerUserId),
    isTeamLeader:
      row.status === 'active' && row.team_role === TEAM_ROLES.LEADER,
    joinedAt: serializeIsoTimestamp(row.joined_at),
    updatedAt: serializeIsoTimestamp(row.updated_at),
  };
}

function validateVerifiedEmailActor(actorUser) {
  if (!actorUser || typeof actorUser !== 'object') {
    return authFail(401, 'UNAUTHENTICATED', 'Authentication required.');
  }

  const idCheck = parsePositiveIntId(actorUser.id, 'User ID');
  if (!idCheck.ok) {
    return authFail(401, 'UNAUTHENTICATED', 'Authentication required.');
  }

  if (
    actorUser.accountStatus !== undefined &&
    actorUser.accountStatus !== 'active'
  ) {
    return authFail(401, 'UNAUTHENTICATED', 'Authentication required.');
  }

  if (actorUser.emailVerified !== true) {
    return authFail(
      403,
      'EMAIL_VERIFICATION_REQUIRED',
      'A verified email address is required for team invitations.',
    );
  }

  const emailCheck = validateEmail(actorUser.email);
  if (!emailCheck.ok) {
    return authFail(
      403,
      'EMAIL_VERIFICATION_REQUIRED',
      'A verified email address is required for team invitations.',
    );
  }

  return {
    ok: true,
    userId: idCheck.value,
    email: emailCheck.value,
  };
}

/**
 * Appoints the initial Team Leader for an active team that currently has zero
 * active `team_leader` memberships. Only `teams.owner_user_id` may invoke
 * this, and the owner cannot appoint themselves.
 */
async function appointInitialTeamLeader(
  { actorUser, teamId, payload },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const teamIdCheck = parseTeamId(teamId);
  if (!teamIdCheck.ok) {
    return teamIdCheck;
  }

  const payloadCheck = validateAppointInitialLeaderPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }

  const targetUserId = payloadCheck.value.userId;

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const team = await findTeamById(trx, teamIdCheck.value, {
        lock: true,
        lockTracker,
      });
      if (!team) {
        return authFail(404, 'TEAM_NOT_FOUND', 'Team was not found.');
      }

      lockTracker.recordLock('team_memberships');
      const activeMemberships = await trx('team_memberships')
        .select('*')
        .where({
          team_id: team.id,
          status: 'active',
        })
        .orderBy('id', 'asc')
        .forUpdate();

      if (!isTeamOwner(team, actorCheck.userId)) {
        return authFail(
          403,
          'TEAM_OWNER_REQUIRED',
          'Only the Team Owner may appoint the initial Team Leader.',
        );
      }

      if (!isActiveTeam(team)) {
        return authFail(409, 'TEAM_ARCHIVED', 'This team is archived and read-only.');
      }

      const activeLeaders = activeMemberships.filter(
        (m) => m.team_role === TEAM_ROLES.LEADER,
      );
      if (activeLeaders.length > 0) {
        return authFail(
          409,
          'INITIAL_LEADER_ALREADY_EXISTS',
          'Initial Team Leader has already been appointed for this team.',
        );
      }

      if (targetUserId === actorCheck.userId) {
        return authFail(
          409,
          'SELF_APPOINTMENT_FORBIDDEN',
          'The Team Owner cannot appoint themselves as the initial Team Leader.',
        );
      }

      const targetMembership = activeMemberships.find(
        (m) => Number(m.user_id) === targetUserId,
      );
      if (!targetMembership) {
        return authFail(
          404,
          'TARGET_MEMBER_NOT_FOUND',
          'Target user must already hold an active membership in this team.',
        );
      }

      await trx('team_memberships')
        .where({
          id: targetMembership.id,
          team_id: team.id,
          status: 'active',
        })
        .update({
          team_role: TEAM_ROLES.LEADER,
          updated_at: trx.fn.now(3),
        });

      await trx('team_membership_events').insert({
        team_membership_id: targetMembership.id,
        team_id: team.id,
        user_id: targetUserId,
        event_type: 'role_changed',
        previous_role: targetMembership.team_role,
        new_role: TEAM_ROLES.LEADER,
        previous_status: 'active',
        new_status: 'active',
        actor_user_id: actorCheck.userId,
        reason: 'initial_team_leader_appointed',
      });

      await createNotification(trx, {
        recipientUserId: targetUserId,
        actorUserId: actorCheck.userId,
        notificationType: 'team_role_changed',
        entityType: 'team',
        entityId: team.id,
        idempotencyKey: `team_initial_leader:${team.id}:${targetMembership.id}`,
        title: `Appointed Team Leader in ${team.name}`,
        body: `You have been appointed as the initial Team Leader for ${team.name}.`,
      });

      const updatedMembership = await trx('team_memberships')
        .select('*')
        .where({ id: targetMembership.id })
        .first();

      return {
        ok: true,
        status: 200,
        teamId: Number(team.id),
        membership: serializeAppointedMembership(
          updatedMembership,
          team.owner_user_id,
        ),
      };
    },
    { dbOverride },
  );
}

/**
 * Issues a team invitation email (via encrypted `email_outbox`) and inserts a
 * hashed token row into `team_invitations` atomically.
 * Requires the Team Owner (`teams.owner_user_id`) or an active `team_leader` of
 * an active team.
 */
async function issueTeamInvitation(
  {
    actorUser,
    teamId,
    payload,
    frontendOrigin = env.frontendOrigins[0] || 'http://localhost:5173',
  },
  {
    dbOverride = null,
    securityConfig = env.security,
    outboxEncryptFn = encryptOutboxPayload,
    ttlHours = null,
    now = new Date(),
  } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const teamIdCheck = parseTeamId(teamId);
  if (!teamIdCheck.ok) {
    return teamIdCheck;
  }

  const payloadCheck = validateCreateInvitationPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }

  const { email: normalizedInviteeEmail, proposedRole } = payloadCheck.value;
  const effectiveTtlHours = resolveInvitationTtlHours(ttlHours);
  const rawToken = generateOpaqueSecret(32);
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(now.getTime() + effectiveTtlHours * 3600 * 1000);
  const cleanOrigin = String(frontendOrigin || 'http://localhost:5173').replace(
    /\/+$/,
    '',
  );
  const invitationUrl = `${cleanOrigin}/team-invitations/respond?token=${encodeURIComponent(rawToken)}`;

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const team = await findTeamById(trx, teamIdCheck.value, {
        lock: true,
        lockTracker,
      });
      if (!team) {
        return authFail(404, 'TEAM_NOT_FOUND', 'Team was not found.');
      }

      lockTracker.recordLock('team_memberships');
      const actorMembership = await trx('team_memberships')
        .select('*')
        .where({
          team_id: team.id,
          user_id: actorCheck.userId,
          status: 'active',
        })
        .orderBy('id', 'asc')
        .forUpdate()
        .first();

      const authEval = evaluateTeamAccess({
        actorUser,
        team,
        teamMembership: actorMembership || null,
        requireRole: TEAM_ROLES.LEADER,
        allowOwner: true,
      });
      if (!authEval.ok) {
        return authEval;
      }

      const inviteeUser = await trx('users')
        .select('id', 'email', 'display_name', 'account_status', 'email_verified')
        .where({ email: normalizedInviteeEmail })
        .first();

      if (inviteeUser) {
        lockTracker.recordLock('team_memberships');
        const existingMember = await trx('team_memberships')
          .select('id')
          .where({
            team_id: team.id,
            user_id: inviteeUser.id,
            status: 'active',
          })
          .orderBy('id', 'asc')
          .forUpdate()
          .first();

        if (existingMember) {
          return authFail(
            409,
            'ALREADY_TEAM_MEMBER',
            'This user is already an active member of the team.',
          );
        }
      }

      const pendingRow = await trx('team_invitations')
        .select('*')
        .where({
          team_id: team.id,
          invitee_email: normalizedInviteeEmail,
          status: 'pending',
        })
        .forUpdate()
        .first();

      if (pendingRow) {
        const pendingExpiresMs = new Date(pendingRow.expires_at).getTime();
        if (Number.isFinite(pendingExpiresMs) && now.getTime() < pendingExpiresMs) {
          return authFail(
            409,
            'PENDING_INVITATION_EXISTS',
            'A pending invitation already exists for this email address in this team.',
          );
        }

        // Expire stale pending invitation before inserting fresh invitation
        await trx('team_invitations')
          .where({ id: pendingRow.id, status: 'pending' })
          .update({
            status: 'expired',
            responded_at: trx.fn.now(3),
          });
      }

      const encryptedPayload = outboxEncryptFn(
        {
          emailType: 'team_invitation',
          recipientEmail: normalizedInviteeEmail,
          payload: {
            invitationUrl,
            teamName: team.name,
            inviterName:
              actorUser?.displayName ||
              (authEval.authContext.isTeamLeader ? 'A Team Leader' : 'Team Owner'),
            proposedRole,
            expiresInHours: effectiveTtlHours,
          },
        },
        securityConfig,
      );

      let invitationId;
      try {
        const [insertedId] = await trx('team_invitations').insert({
          team_id: team.id,
          invitee_email: normalizedInviteeEmail,
          invitee_user_id: inviteeUser ? inviteeUser.id : null,
          invited_by: actorCheck.userId,
          proposed_team_role: proposedRole,
          token_hash: tokenHash,
          status: 'pending',
          expires_at: expiresAt,
          responded_at: null,
        });
        invitationId = Number(insertedId);
      } catch (error) {
        if (isMysqlDupEntry(error, 'uq_team_invitations_active')) {
          return authFail(
            409,
            'PENDING_INVITATION_EXISTS',
            'A pending invitation already exists for this email address in this team.',
          );
        }
        throw error;
      }

      await trx('email_outbox').insert({
        recipient_user_id: inviteeUser ? inviteeUser.id : null,
        team_invitation_id: invitationId,
        email_type: 'team_invitation',
        recipient_email: normalizedInviteeEmail,
        encrypted_payload: encryptedPayload,
        status: 'pending',
        attempt_count: 0,
        claim_generation: 0,
      });

      if (
        inviteeUser &&
        inviteeUser.account_status === 'active' &&
        inviteeUser.email_verified
      ) {
        await createNotification(trx, {
          recipientUserId: inviteeUser.id,
          actorUserId: actorCheck.userId,
          notificationType: 'team_invitation_received',
          entityType: 'team_invitation',
          entityId: invitationId,
          idempotencyKey: `team_invite_created:${invitationId}`,
          title: `Team invitation: ${team.name}`,
          body: `You have been invited to join ${team.name} as ${proposedRole === TEAM_ROLES.LEADER ? 'Team Leader' : 'Team Member'}.`,
        });
      }

      const createdRow = await trx('team_invitations')
        .select('*')
        .where({ id: invitationId })
        .first();

      return {
        ok: true,
        status: 201,
        invitation: serializeInvitation(createdRow),
      };
    },
    { dbOverride },
  );
}

/**
 * Lists invitations for a team. Team Owner (`teams.owner_user_id`) or active
 * `team_leader` only, lock-free read.
 */
async function listTeamInvitations(
  { actorUser, teamId, status },
  { dbOverride = null } = {},
) {
  const statusCheck = validateInvitationStatusFilter(status);
  if (!statusCheck.ok) {
    return statusCheck;
  }

  return runReadAuthorization(
    async (db) => {
      const auth = await verifyTeamAccess(db, {
        actorUser,
        teamId,
        requireRole: TEAM_ROLES.LEADER,
        allowOwner: true,
        lock: false,
      });

      if (!auth.ok) {
        return auth;
      }

      let query = db('team_invitations')
        .select(
          'id',
          'team_id',
          'invitee_email',
          'invitee_user_id',
          'invited_by',
          'proposed_team_role',
          'status',
          'expires_at',
          'responded_at',
          'created_at',
        )
        .where({ team_id: auth.authContext.teamId });

      if (statusCheck.value) {
        query = query.where({ status: statusCheck.value });
      }

      const rows = await query.orderBy('created_at', 'desc').orderBy('id', 'desc');
      return {
        ok: true,
        status: 200,
        teamId: auth.authContext.teamId,
        invitations: rows.map(serializeInvitation),
      };
    },
    { dbOverride },
  );
}

/**
 * Revokes a pending invitation belonging to `:teamId`. Team Owner
 * (`teams.owner_user_id`) or active `team_leader` only.
 */
async function revokeTeamInvitation(
  { actorUser, teamId, invitationId },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const teamIdCheck = parseTeamId(teamId);
  if (!teamIdCheck.ok) {
    return teamIdCheck;
  }

  const invitationIdCheck = parseInvitationId(invitationId);
  if (!invitationIdCheck.ok) {
    return invitationIdCheck;
  }

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const teamAuth = await verifyTeamAccess(trx, {
        actorUser,
        teamId: teamIdCheck.value,
        requireRole: TEAM_ROLES.LEADER,
        allowOwner: true,
        lock: true,
        lockTracker,
      });

      if (!teamAuth.ok) {
        return teamAuth;
      }

      const invitation = await trx('team_invitations')
        .select('*')
        .where({ id: invitationIdCheck.value })
        .forUpdate()
        .first();

      if (
        !invitation ||
        Number(invitation.team_id) !== Number(teamAuth.authContext.teamId)
      ) {
        return authFail(404, 'INVITATION_NOT_FOUND', 'Team invitation was not found.');
      }

      if (invitation.status !== 'pending') {
        return authFail(
          409,
          'INVITATION_NOT_PENDING',
          'Only pending invitations can be revoked.',
        );
      }

      await trx('team_invitations')
        .where({ id: invitation.id, status: 'pending' })
        .update({
          status: 'revoked',
          responded_at: trx.fn.now(3),
        });

      if (invitation.invitee_user_id) {
        await createNotification(trx, {
          recipientUserId: invitation.invitee_user_id,
          actorUserId: actorCheck.userId,
          notificationType: 'team_invitation_revoked',
          entityType: 'team_invitation',
          entityId: invitation.id,
          idempotencyKey: `team_invite_revoked:${invitation.id}`,
          title: `Invitation revoked: ${teamAuth.authContext.team.name}`,
          body: `Your pending invitation to ${teamAuth.authContext.team.name} was revoked.`,
        });
      }

      const updatedRow = await trx('team_invitations')
        .select('*')
        .where({ id: invitation.id })
        .first();

      return {
        ok: true,
        status: 200,
        invitation: serializeInvitation(updatedRow),
      };
    },
    { dbOverride },
  );
}

/**
 * Lists unexpired pending team invitations matching the authenticated
 * verified user's normalized email address. Lock-free read.
 */
async function listMyPendingInvitations(
  { actorUser },
  { dbOverride = null, now = new Date() } = {},
) {
  const actorCheck = validateVerifiedEmailActor(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  return runReadAuthorization(
    async (db) => {
      const rows = await db('team_invitations as ti')
        .innerJoin('teams as t', 't.id', 'ti.team_id')
        .select(
          'ti.id',
          'ti.team_id',
          't.name as team_name',
          't.slug as team_slug',
          'ti.invitee_email',
          'ti.invitee_user_id',
          'ti.invited_by',
          'ti.proposed_team_role',
          'ti.status',
          'ti.expires_at',
          'ti.responded_at',
          'ti.created_at',
        )
        .where({
          'ti.invitee_email': actorCheck.email,
          'ti.status': 'pending',
          't.status': 'active',
        })
        .orderBy('ti.created_at', 'desc')
        .orderBy('ti.id', 'desc');

      const nowMs = now.getTime();
      const activeInvitations = rows
        .filter((row) => {
          const expiresMs = new Date(row.expires_at).getTime();
          return Number.isFinite(expiresMs) && expiresMs > nowMs;
        })
        .map(serializeInvitation);

      return {
        ok: true,
        status: 200,
        invitations: activeInvitations,
      };
    },
    { dbOverride },
  );
}

async function resolveLockedTokenInvitation(
  trx,
  lockTracker,
  { tokenHash, actorEmail, actorUserId, now },
) {
  const prelim = await trx('team_invitations')
    .select('id', 'team_id', 'invitee_email')
    .where({ token_hash: tokenHash })
    .first();

  if (!prelim || normalizeEmail(prelim.invitee_email) !== actorEmail) {
    return authFail(
      404,
      'INVITATION_NOT_FOUND',
      'Invitation was not found or cannot be accessed by this account.',
    );
  }

  const team = await findTeamById(trx, prelim.team_id, {
    lock: true,
    lockTracker,
  });

  lockTracker.recordLock('team_memberships');
  const userMemberships = await trx('team_memberships')
    .select('*')
    .where({
      team_id: prelim.team_id,
      user_id: actorUserId,
    })
    .orderBy('id', 'asc')
    .forUpdate();

  const invitation = await trx('team_invitations')
    .select('*')
    .where({ id: prelim.id })
    .forUpdate()
    .first();

  if (
    !invitation ||
    !team ||
    Number(invitation.team_id) !== Number(team.id) ||
    normalizeEmail(invitation.invitee_email) !== actorEmail
  ) {
    return authFail(
      404,
      'INVITATION_NOT_FOUND',
      'Invitation was not found or cannot be accessed by this account.',
    );
  }

  if (invitation.status !== 'pending') {
    if (invitation.status === 'expired') {
      return authFail(
        410,
        'INVITATION_EXPIRED',
        'This team invitation has expired.',
      );
    }
    return authFail(
      409,
      'INVITATION_NOT_PENDING',
      'This team invitation has already been resolved.',
    );
  }

  const expiresMs = new Date(invitation.expires_at).getTime();
  if (!Number.isFinite(expiresMs) || now.getTime() >= expiresMs) {
    await trx('team_invitations')
      .where({ id: invitation.id, status: 'pending' })
      .update({
        status: 'expired',
        responded_at: trx.fn.now(3),
      });

    return authFail(
      410,
      'INVITATION_EXPIRED',
      'This team invitation has expired.',
    );
  }

  return {
    ok: true,
    team,
    invitation,
    userMemberships,
  };
}

/**
 * Accepts a team invitation strictly using the raw `{ token }` and an
 * authenticated email-verified user whose verified email matches `invitee_email`.
 */
async function acceptTeamInvitation(
  { actorUser, payload },
  { dbOverride = null, now = new Date() } = {},
) {
  const actorCheck = validateVerifiedEmailActor(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const tokenCheck = validateInvitationTokenPayload(payload);
  if (!tokenCheck.ok) {
    return tokenCheck;
  }

  const tokenHash = sha256Hex(tokenCheck.value.token);

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const locked = await resolveLockedTokenInvitation(trx, lockTracker, {
        tokenHash,
        actorEmail: actorCheck.email,
        actorUserId: actorCheck.userId,
        now,
      });
      if (!locked.ok) {
        return locked;
      }

      const { team, invitation, userMemberships } = locked;

      if (!isActiveTeam(team)) {
        return authFail(
          409,
          'TEAM_ARCHIVED',
          'Cannot join an archived team.',
        );
      }

      const activeExisting = userMemberships.find((m) => m.status === 'active');
      if (activeExisting) {
        return authFail(
          409,
          'ALREADY_TEAM_MEMBER',
          'You are already an active member of this team.',
        );
      }

      const eventType = userMemberships.length > 0 ? 'rejoined' : 'added';

      let membershipId;
      try {
        const [insertedMembershipId] = await trx('team_memberships').insert({
          team_id: team.id,
          user_id: actorCheck.userId,
          team_role: invitation.proposed_team_role,
          status: 'active',
          added_by: invitation.invited_by,
          removed_at: null,
          removed_by: null,
          removal_reason: null,
        });
        membershipId = Number(insertedMembershipId);
      } catch (error) {
        if (isMysqlDupEntry(error, 'uq_tm_active_key')) {
          return authFail(
            409,
            'ALREADY_TEAM_MEMBER',
            'You are already an active member of this team.',
          );
        }
        throw error;
      }

      await trx('team_membership_events').insert({
        team_membership_id: membershipId,
        team_id: team.id,
        user_id: actorCheck.userId,
        event_type: eventType,
        previous_role: null,
        new_role: invitation.proposed_team_role,
        previous_status: null,
        new_status: 'active',
        actor_user_id: actorCheck.userId,
        reason: 'invitation_accepted',
      });

      await trx('team_invitations')
        .where({ id: invitation.id, status: 'pending' })
        .update({
          status: 'accepted',
          invitee_user_id: invitation.invitee_user_id ?? actorCheck.userId,
          responded_at: trx.fn.now(3),
        });

      await createNotification(trx, {
        recipientUserId: invitation.invited_by,
        actorUserId: actorCheck.userId,
        notificationType: 'team_invitation_accepted',
        entityType: 'team_invitation',
        entityId: invitation.id,
        idempotencyKey: `team_invite_accepted:${invitation.id}`,
        title: `Invitation accepted for ${team.name}`,
        body: `Your team invitation to ${team.name} was accepted.`,
      });

      const updatedInvitation = await trx('team_invitations')
        .select('*')
        .where({ id: invitation.id })
        .first();
      const createdMembership = await trx('team_memberships')
        .select('*')
        .where({ id: membershipId })
        .first();

      return {
        ok: true,
        status: 200,
        invitation: serializeInvitation({
          ...updatedInvitation,
          team_name: team.name,
          team_slug: team.slug,
        }),
        membership: serializeAppointedMembership(
          createdMembership,
          team.owner_user_id,
        ),
        membershipEventType: eventType,
      };
    },
    { dbOverride },
  );
}

/**
 * Declines a team invitation strictly using the raw `{ token }` and an
 * authenticated email-verified user whose verified email matches `invitee_email`.
 */
async function declineTeamInvitation(
  { actorUser, payload },
  { dbOverride = null, now = new Date() } = {},
) {
  const actorCheck = validateVerifiedEmailActor(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const tokenCheck = validateInvitationTokenPayload(payload);
  if (!tokenCheck.ok) {
    return tokenCheck;
  }

  const tokenHash = sha256Hex(tokenCheck.value.token);

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const locked = await resolveLockedTokenInvitation(trx, lockTracker, {
        tokenHash,
        actorEmail: actorCheck.email,
        actorUserId: actorCheck.userId,
        now,
      });
      if (!locked.ok) {
        return locked;
      }

      const { team, invitation } = locked;

      await trx('team_invitations')
        .where({ id: invitation.id, status: 'pending' })
        .update({
          status: 'declined',
          invitee_user_id: invitation.invitee_user_id ?? actorCheck.userId,
          responded_at: trx.fn.now(3),
        });

      await createNotification(trx, {
        recipientUserId: invitation.invited_by,
        actorUserId: actorCheck.userId,
        notificationType: 'team_invitation_declined',
        entityType: 'team_invitation',
        entityId: invitation.id,
        idempotencyKey: `team_invite_declined:${invitation.id}`,
        title: `Invitation declined for ${team.name}`,
        body: `A team invitation to ${team.name} was declined.`,
      });

      const updatedInvitation = await trx('team_invitations')
        .select('*')
        .where({ id: invitation.id })
        .first();

      return {
        ok: true,
        status: 200,
        invitation: serializeInvitation({
          ...updatedInvitation,
          team_name: team.name,
          team_slug: team.slug,
        }),
      };
    },
    { dbOverride },
  );
}

module.exports = {
  DEFAULT_TEAM_INVITATION_TTL_HOURS,
  resolveInvitationTtlHours,
  appointInitialTeamLeader,
  issueTeamInvitation,
  listTeamInvitations,
  revokeTeamInvitation,
  listMyPendingInvitations,
  acceptTeamInvitation,
  declineTeamInvitation,
  serializeInvitation,
};
