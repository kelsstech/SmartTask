const crypto = require('node:crypto');
const {
  TEAM_ROLES,
  authFail,
  findActiveTeamMembership,
  findTeamById,
  normalizeActorContext,
  runLockedAuthorization,
  runReadAuthorization,
  verifyTeamAccess,
} = require('./authorizationService');
const { createNotification } = require('./notificationService');
const { logSecurityEvent } = require('../utils/securityLogger');
const { resolveValidTimeZone } = require('../validators/taskValidators');
const {
  TEAM_SLUG_MAX,
  parseTeamId,
  validateArchiveTeamPayload,
  validateCreateTeamPayload,
  validateUpdateTeamPayload,
} = require('../validators/teamValidators');

const MAX_AUTO_SLUG_ATTEMPTS = 5;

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

function serializeTeam(teamRow, membershipRow = null, actorUserId = null) {
  const resolvedActorId =
    actorUserId !== null && actorUserId !== undefined
      ? Number(actorUserId)
      : membershipRow
        ? Number(membershipRow.user_id)
        : null;

  return {
    id: Number(teamRow.id),
    name: teamRow.name,
    slug: teamRow.slug,
    ownerUserId: Number(teamRow.owner_user_id),
    timezone: resolveValidTimeZone(teamRow.timezone),
    status: teamRow.status,
    createdBy: Number(teamRow.created_by),
    createdAt: serializeIsoTimestamp(teamRow.created_at),
    updatedAt: serializeIsoTimestamp(teamRow.updated_at),
    archivedAt: serializeIsoTimestamp(teamRow.archived_at),
    membership: membershipRow
      ? {
          id: Number(membershipRow.id),
          teamRole: membershipRow.team_role,
          status: membershipRow.status,
          isOwner:
            resolvedActorId !== null &&
            Number(teamRow.owner_user_id) === resolvedActorId,
          isTeamLeader:
            membershipRow.status === 'active' &&
            membershipRow.team_role === TEAM_ROLES.LEADER,
          joinedAt: serializeIsoTimestamp(membershipRow.joined_at),
        }
      : null,
  };
}

function serializeTeamMember(row, teamOwnerUserId) {
  return {
    membershipId: Number(row.id),
    teamId: Number(row.team_id),
    userId: Number(row.user_id),
    username: row.username,
    displayName: row.display_name,
    teamRole: row.team_role,
    status: row.status,
    isOwner: Number(row.user_id) === Number(teamOwnerUserId),
    isTeamLeader:
      row.status === 'active' && row.team_role === TEAM_ROLES.LEADER,
    joinedAt: serializeIsoTimestamp(row.joined_at),
  };
}

function isDuplicateSlugError(error) {
  if (!error) return false;
  const code = error.code || error?.cause?.code;
  const errno = error.errno || error?.cause?.errno;
  return code === 'ER_DUP_ENTRY' || errno === 1062;
}

function buildSuffixedSlug(baseSlug, suffix) {
  const cleanSuffix = `-${suffix}`;
  const maxBaseLength = Math.max(1, TEAM_SLUG_MAX - cleanSuffix.length);
  const trimmedBase = baseSlug.slice(0, maxBaseLength).replace(/-+$/g, '') || 'team';
  return `${trimmedBase}${cleanSuffix}`;
}

async function insertTeamWithUniqueSlug(trx, { baseSlug, slugProvided, name, timezone, actorUserId }) {
  if (slugProvided) {
    const existing = await trx('teams').select('id').where({ slug: baseSlug }).first();
    if (existing) {
      return {
        ok: false,
        status: 409,
        code: 'SLUG_TAKEN',
        message: 'A team with this slug already exists.',
      };
    }

    try {
      const [insertedId] = await trx('teams').insert({
        name,
        slug: baseSlug,
        owner_user_id: actorUserId,
        timezone,
        status: 'active',
        created_by: actorUserId,
        archived_at: null,
      });
      return { ok: true, teamId: Number(insertedId) };
    } catch (error) {
      if (isDuplicateSlugError(error)) {
        return {
          ok: false,
          status: 409,
          code: 'SLUG_TAKEN',
          message: 'A team with this slug already exists.',
        };
      }
      throw error;
    }
  }

  for (let attempt = 0; attempt < MAX_AUTO_SLUG_ATTEMPTS; attempt += 1) {
    let candidateSlug = baseSlug;
    if (attempt === 0) {
      const existing = await trx('teams').select('id').where({ slug: baseSlug }).first();
      if (existing) {
        candidateSlug = buildSuffixedSlug(baseSlug, crypto.randomBytes(3).toString('hex'));
      }
    } else {
      candidateSlug = buildSuffixedSlug(baseSlug, crypto.randomBytes(3).toString('hex'));
    }

    try {
      const [insertedId] = await trx('teams').insert({
        name,
        slug: candidateSlug,
        owner_user_id: actorUserId,
        timezone,
        status: 'active',
        created_by: actorUserId,
        archived_at: null,
      });
      return { ok: true, teamId: Number(insertedId) };
    } catch (error) {
      if (isDuplicateSlugError(error) && attempt < MAX_AUTO_SLUG_ATTEMPTS - 1) {
        continue;
      }
      if (isDuplicateSlugError(error)) {
        return {
          ok: false,
          status: 409,
          code: 'SLUG_TAKEN',
          message: 'Unable to allocate a unique slug for this team. Please supply a custom slug.',
        };
      }
      throw error;
    }
  }

  return {
    ok: false,
    status: 409,
    code: 'SLUG_TAKEN',
    message: 'Unable to allocate a unique slug for this team.',
  };
}

/**
 * Atomically creates a team, establishes the creator as `teams.owner_user_id`
 * and an active `team_memberships` record with `team_role = 'team_member'`
 * (never auto-assigning `team_leader`), and records the `team_membership_events`
 * audit entry.
 */
async function createTeam(
  { actorUser, payload },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const payloadCheck = validateCreateTeamPayload(payload, {
    defaultTimeZone: actorUser?.timezone || 'UTC',
  });
  if (!payloadCheck.ok) {
    return payloadCheck;
  }

  const input = payloadCheck.value;

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const teamInsert = await insertTeamWithUniqueSlug(trx, {
        baseSlug: input.slug,
        slugProvided: input.slugProvided,
        name: input.name,
        timezone: input.timezone,
        actorUserId: actorCheck.userId,
      });

      if (!teamInsert.ok) {
        return teamInsert;
      }

      const [membershipId] = await trx('team_memberships').insert({
        team_id: teamInsert.teamId,
        user_id: actorCheck.userId,
        team_role: TEAM_ROLES.MEMBER,
        status: 'active',
        added_by: actorCheck.userId,
        removed_at: null,
        removed_by: null,
        removal_reason: null,
      });

      await trx('team_membership_events').insert({
        team_membership_id: Number(membershipId),
        team_id: teamInsert.teamId,
        user_id: actorCheck.userId,
        event_type: 'added',
        previous_role: null,
        new_role: TEAM_ROLES.MEMBER,
        previous_status: null,
        new_status: 'active',
        actor_user_id: actorCheck.userId,
        reason: 'team_created',
      });

      // Canonical lock order readback: teams -> team_memberships
      await findTeamById(trx, teamInsert.teamId, { lock: true, lockTracker });
      const createdTeamRow = await trx('teams')
        .select('*')
        .where({ id: teamInsert.teamId })
        .first();
      const createdMembershipRow = await findActiveTeamMembership(
        trx,
        teamInsert.teamId,
        actorCheck.userId,
        { lock: true, lockTracker },
      );

      return {
        ok: true,
        status: 201,
        team: serializeTeam(createdTeamRow, createdMembershipRow, actorCheck.userId),
      };
    },
    { dbOverride },
  );
}

/**
 * Lists active teams where the authenticated user holds an active
 * `team_memberships` record. Lock-free read; does not grant System Admin bypass.
 */
async function listTeams({ actorUser }, { dbOverride = null } = {}) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  return runReadAuthorization(
    async (db) => {
      const rows = await db('team_memberships as tm')
        .innerJoin('teams as t', 't.id', 'tm.team_id')
        .select(
          't.id',
          't.name',
          't.slug',
          't.owner_user_id',
          't.timezone',
          't.status',
          't.created_by',
          't.created_at',
          't.updated_at',
          't.archived_at',
          'tm.id as membership_id',
          'tm.team_role',
          'tm.status as membership_status',
          'tm.joined_at',
        )
        .where({
          'tm.user_id': actorCheck.userId,
          'tm.status': 'active',
          't.status': 'active',
        })
        .orderBy('t.created_at', 'desc')
        .orderBy('t.id', 'desc');

      const teams = rows.map((row) =>
        serializeTeam(
          row,
          {
            id: row.membership_id,
            user_id: actorCheck.userId,
            team_role: row.team_role,
            status: row.membership_status,
            joined_at: row.joined_at,
          },
          actorCheck.userId,
        ),
      );

      return {
        ok: true,
        status: 200,
        teams,
      };
    },
    { dbOverride },
  );
}

/**
 * Retrieves details for a single active team where the authenticated user holds
 * active team membership. Lock-free read using shared `verifyTeamAccess`.
 */
async function getTeamDetails(
  { actorUser, teamId },
  { dbOverride = null } = {},
) {
  return runReadAuthorization(
    async (db) => {
      const auth = await verifyTeamAccess(db, {
        actorUser,
        teamId,
        concealUnauthorized: false,
        lock: false,
      });

      if (!auth.ok) {
        return auth;
      }

      const fullTeamRow = await db('teams')
        .select('*')
        .where({ id: auth.authContext.teamId })
        .first();

      return {
        ok: true,
        status: 200,
        team: serializeTeam(
          fullTeamRow || auth.authContext.team,
          auth.authContext.teamMembership,
          auth.authContext.userId,
        ),
      };
    },
    { dbOverride },
  );
}

/**
 * Lists active members of an authorized active team. Lock-free read using shared
 * `verifyTeamAccess`; exposes only safe member profile fields.
 */
async function listTeamMembers(
  { actorUser, teamId },
  { dbOverride = null } = {},
) {
  return runReadAuthorization(
    async (db) => {
      const auth = await verifyTeamAccess(db, {
        actorUser,
        teamId,
        concealUnauthorized: false,
        lock: false,
      });

      if (!auth.ok) {
        return auth;
      }

      const memberRows = await db('team_memberships as tm')
        .innerJoin('users as u', 'u.id', 'tm.user_id')
        .select(
          'tm.id',
          'tm.team_id',
          'tm.user_id',
          'tm.team_role',
          'tm.status',
          'tm.joined_at',
          'u.username',
          'u.display_name',
        )
        .where({
          'tm.team_id': auth.authContext.teamId,
          'tm.status': 'active',
        })
        .orderBy('tm.team_role', 'asc')
        .orderBy('tm.joined_at', 'asc')
        .orderBy('tm.id', 'asc');

      const members = memberRows.map((row) =>
        serializeTeamMember(row, auth.authContext.team.owner_user_id),
      );

      return {
        ok: true,
        status: 200,
        teamId: auth.authContext.teamId,
        members,
      };
    },
    { dbOverride },
  );
}

/**
 * Updates mutable team settings (`name`, `timezone`).
 * - Strictly requires Team Owner (`teams.owner_user_id`).
 * - `slug` and governance fields remain immutable after creation.
 * - Acquires `teams` -> `team_memberships` row locks via `verifyTeamAccess`.
 */
async function updateTeam(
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

  const payloadCheck = validateUpdateTeamPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }

  const updates = payloadCheck.value;

  const result = await runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const auth = await verifyTeamAccess(trx, {
        actorUser,
        teamId: teamIdCheck.value,
        requireOwner: true,
        concealUnauthorized: false,
        lock: true,
        lockTracker,
      });

      if (!auth.ok) {
        return auth;
      }

      await trx('teams')
        .where({
          id: auth.authContext.teamId,
          status: 'active',
        })
        .update({
          ...updates,
          updated_at: trx.fn.now(3),
        });

      const updatedRow = await trx('teams')
        .select('*')
        .where({ id: auth.authContext.teamId })
        .first();

      return {
        ok: true,
        status: 200,
        team: serializeTeam(
          updatedRow,
          auth.authContext.teamMembership,
          auth.authContext.userId,
        ),
      };
    },
    { dbOverride },
  );

  if (result.ok) {
    logSecurityEvent('info', 'team_settings_updated', {
      teamId: result.team.id,
      actorUserId: actorCheck.userId,
      updatedFields: Object.keys(updates),
    });
  }

  return result;
}

/**
 * Archives an active team (`status = 'archived'`, `archived_at = NOW(3)`).
 * - Strictly requires Team Owner (`teams.owner_user_id`).
 * - Locks `teams` -> `team_memberships` -> `task_requests` ->
 *   `team_ownership_transfers` -> `team_invitations` in `CANONICAL_LOCK_ORDER`.
 * - Rejects archival (`409`) while pending `task_requests` or pending
 *   `team_ownership_transfers` exist (any future creation services for those
 *   tables must lock `teams` first and verify `isActiveTeam` per canonical order).
 * - Revokes pending invitations and creates `team_archived` notifications for
 *   all active team members atomically inside the transaction.
 */
async function archiveTeam(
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

  const payloadCheck = validateArchiveTeamPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }

  const result = await runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const auth = await verifyTeamAccess(trx, {
        actorUser,
        teamId: teamIdCheck.value,
        requireOwner: true,
        concealUnauthorized: false,
        lock: true,
        lockTracker,
      });

      if (!auth.ok) {
        return auth;
      }

      const resolvedTeamId = auth.authContext.teamId;

      lockTracker.recordLock('team_memberships');
      const activeMemberships = await trx('team_memberships')
        .select('id', 'user_id')
        .where({
          team_id: resolvedTeamId,
          status: 'active',
        })
        .orderBy('id', 'asc')
        .forUpdate();

      lockTracker.recordLock('task_requests');
      const pendingRequests = await trx('task_requests')
        .select('id')
        .where({
          team_id: resolvedTeamId,
          status: 'pending',
        })
        .orderBy('id', 'asc')
        .forUpdate();

      if (pendingRequests.length > 0) {
        return authFail(
          409,
          'TEAM_HAS_PENDING_REQUESTS',
          'Cannot archive a team while pending task requests exist.',
        );
      }

      lockTracker.recordLock('team_ownership_transfers');
      const pendingTransfers = await trx('team_ownership_transfers')
        .select('id')
        .where({
          team_id: resolvedTeamId,
          status: 'pending',
        })
        .orderBy('id', 'asc')
        .forUpdate();

      if (pendingTransfers.length > 0) {
        return authFail(
          409,
          'TEAM_HAS_PENDING_OWNERSHIP_TRANSFER',
          'Cannot archive a team while a pending ownership transfer exists.',
        );
      }

      lockTracker.recordLock('team_invitations');
      const pendingInvitations = await trx('team_invitations')
        .select('id')
        .where({
          team_id: resolvedTeamId,
          status: 'pending',
        })
        .orderBy('id', 'asc')
        .forUpdate();

      const revokedInvitationIds = pendingInvitations.map((inv) => Number(inv.id));
      if (revokedInvitationIds.length > 0) {
        await trx('team_invitations')
          .whereIn('id', revokedInvitationIds)
          .where({
            team_id: resolvedTeamId,
            status: 'pending',
          })
          .update({
            status: 'revoked',
            responded_at: trx.fn.now(3),
          });
      }

      await trx('teams')
        .where({
          id: resolvedTeamId,
          status: 'active',
        })
        .update({
          status: 'archived',
          archived_at: trx.fn.now(3),
          updated_at: trx.fn.now(3),
        });

      const notifiedMemberIds = [];
      for (const membership of activeMemberships) {
        const recipientUserId = Number(membership.user_id);
        await createNotification(trx, {
          recipientUserId,
          actorUserId: auth.authContext.userId,
          notificationType: 'team_archived',
          entityType: 'team',
          entityId: resolvedTeamId,
          idempotencyKey: `team_archived:${resolvedTeamId}:${recipientUserId}`,
          title: `Team archived: ${auth.authContext.team.name}`,
          body: `The team "${auth.authContext.team.name}" has been archived by the Team Owner.`,
        });
        notifiedMemberIds.push(recipientUserId);
      }

      const archivedRow = await trx('teams')
        .select('*')
        .where({ id: resolvedTeamId })
        .first();

      return {
        ok: true,
        status: 200,
        team: serializeTeam(
          archivedRow,
          auth.authContext.teamMembership,
          auth.authContext.userId,
        ),
        revokedInvitationIds,
        notifiedMemberIds,
      };
    },
    { dbOverride },
  );

  if (result.ok) {
    logSecurityEvent('info', 'team_archived', {
      teamId: result.team.id,
      actorUserId: actorCheck.userId,
      revokedInvitationCount: result.revokedInvitationIds.length,
      notifiedMemberCount: result.notifiedMemberIds.length,
    });
  }

  return result;
}

module.exports = {
  createTeam,
  listTeams,
  getTeamDetails,
  listTeamMembers,
  updateTeam,
  archiveTeam,
  serializeTeam,
  serializeTeamMember,
};
