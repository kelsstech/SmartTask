const {
  TEAM_ROLES,
  authFail,
  findTeamById,
  isActiveTeam,
  isActiveTeamLeader,
  normalizeActorContext,
  runLockedAuthorization,
  runReadAuthorization,
  verifyTeamAccess,
} = require('./authorizationService');
const { createNotification } = require('./notificationService');
const {
  parseTeamId,
  parseUserId,
  validateGrantDelegationPayload,
  validateListTeamDelegationsQuery,
  validateRevokeDelegationPayload,
} = require('../validators/teamValidators');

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

function isDuplicateActiveDelegationError(error) {
  if (!error) {
    return false;
  }
  const code = error.code || error?.cause?.code;
  const errno = error.errno || error?.cause?.errno;
  if (code !== 'ER_DUP_ENTRY' && errno !== 1062) {
    return false;
  }
  const msg = String(error.sqlMessage || error.message || '');
  return !msg || msg.includes('uq_co_leader_active_delegation') || msg.includes('ER_DUP_ENTRY');
}

function serializeDelegationEvent(row, userMap) {
  const actor = userMap.get(Number(row.actor_user_id)) || null;
  return {
    id: Number(row.id),
    coLeaderDelegationId: Number(row.co_leader_delegation_id),
    teamMembershipId: Number(row.team_membership_id),
    teamId: Number(row.team_id),
    userId: Number(row.user_id),
    category: row.category,
    eventType: row.event_type,
    actorUserId: Number(row.actor_user_id),
    actorUsername: actor?.username || null,
    actorDisplayName: actor?.display_name || null,
    reason: row.reason ?? null,
    createdAt: serializeIsoTimestamp(row.created_at),
  };
}

function serializeDelegationRow(row, { membership, userMap, events = [] }) {
  const targetUser = userMap.get(Number(membership.user_id)) || null;
  const grantedByUser = userMap.get(Number(row.granted_by)) || null;
  const revokedByUser =
    row.revoked_by !== null && row.revoked_by !== undefined
      ? userMap.get(Number(row.revoked_by)) || null
      : null;

  return {
    id: Number(row.id),
    teamId: Number(membership.team_id),
    teamMembershipId: Number(row.team_membership_id),
    userId: Number(membership.user_id),
    username: targetUser?.username || null,
    displayName: targetUser?.display_name || null,
    teamRole: membership.team_role,
    membershipStatus: membership.status,
    category: row.category,
    status: row.status,
    grantedBy: Number(row.granted_by),
    grantedByName: grantedByUser?.display_name || grantedByUser?.username || null,
    grantedAt: serializeIsoTimestamp(row.granted_at),
    revokedBy:
      row.revoked_by === null || row.revoked_by === undefined
        ? null
        : Number(row.revoked_by),
    revokedByName: revokedByUser?.display_name || revokedByUser?.username || null,
    revokedAt: serializeIsoTimestamp(row.revoked_at),
    revokeReason: row.revoke_reason ?? null,
    events,
  };
}

async function hydrateDelegations(dbOrTrx, delegationRows, membershipMap) {
  if (!Array.isArray(delegationRows) || delegationRows.length === 0) {
    return [];
  }

  const delegationIds = delegationRows.map((d) => Number(d.id));
  const eventRows = await dbOrTrx('co_leader_delegation_events')
    .select('*')
    .whereIn('co_leader_delegation_id', delegationIds)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc');

  const userIdSet = new Set();
  for (const row of delegationRows) {
    const membership = membershipMap.get(Number(row.team_membership_id));
    if (membership?.user_id) userIdSet.add(Number(membership.user_id));
    if (row.granted_by) userIdSet.add(Number(row.granted_by));
    if (row.revoked_by) userIdSet.add(Number(row.revoked_by));
  }
  for (const ev of eventRows) {
    if (ev.actor_user_id) userIdSet.add(Number(ev.actor_user_id));
    if (ev.user_id) userIdSet.add(Number(ev.user_id));
  }

  const userRows =
    userIdSet.size > 0
      ? await dbOrTrx('users')
          .select('id', 'username', 'display_name')
          .whereIn('id', [...userIdSet])
      : [];
  const userMap = new Map(userRows.map((u) => [Number(u.id), u]));

  const eventsByDelegationId = new Map();
  for (const ev of eventRows) {
    const key = Number(ev.co_leader_delegation_id);
    if (!eventsByDelegationId.has(key)) {
      eventsByDelegationId.set(key, []);
    }
    eventsByDelegationId.get(key).push(serializeDelegationEvent(ev, userMap));
  }

  return delegationRows.map((row) => {
    const membership = membershipMap.get(Number(row.team_membership_id));
    return serializeDelegationRow(row, {
      membership,
      userMap,
      events: eventsByDelegationId.get(Number(row.id)) || [],
    });
  });
}

/**
 * Lists Co-Leader delegations for an active team.
 * - Active Team Leader sees team delegations (and revoked history if `includeRevoked=true`).
 * - Active non-leader team members may only read their own active delegation status.
 */
async function listTeamDelegations(
  { actorUser, teamId, query = {} },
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

  const queryCheck = validateListTeamDelegationsQuery(query);
  if (!queryCheck.ok) {
    return queryCheck;
  }
  const filters = queryCheck.value;

  return runReadAuthorization(
    async (db) => {
      const auth = await verifyTeamAccess(db, {
        actorUser,
        teamId: teamIdCheck.value,
        concealUnauthorized: false,
        lock: false,
      });
      if (!auth.ok) {
        return auth;
      }

      const { teamId: resolvedTeamId, isTeamLeader } = auth.authContext;

      if (!isTeamLeader) {
        if (filters.userId !== null && filters.userId !== actorCheck.userId) {
          return authFail(
            403,
            'FORBIDDEN',
            'You may only view your own Co-Leader delegation status.',
          );
        }
        if (filters.includeRevoked) {
          return authFail(
            403,
            'TEAM_LEADER_REQUIRED',
            'Active Team Leader membership is required to view revoked delegation history.',
          );
        }
      }

      let membershipsQuery = db('team_memberships')
        .select('id', 'team_id', 'user_id', 'team_role', 'status')
        .where({ team_id: resolvedTeamId });

      if (!isTeamLeader) {
        membershipsQuery = membershipsQuery.where({
          user_id: actorCheck.userId,
          status: 'active',
        });
      } else if (filters.userId !== null) {
        membershipsQuery = membershipsQuery.where({ user_id: filters.userId });
      }

      const membershipRows = await membershipsQuery.orderBy('id', 'asc');
      if (membershipRows.length === 0) {
        return {
          ok: true,
          status: 200,
          teamId: resolvedTeamId,
          delegations: [],
        };
      }

      const membershipMap = new Map(
        membershipRows.map((m) => [Number(m.id), m]),
      );

      let delegationQuery = db('co_leader_delegations')
        .select('*')
        .whereIn('team_membership_id', [...membershipMap.keys()]);

      if (!isTeamLeader || !filters.includeRevoked) {
        delegationQuery = delegationQuery.where({ status: 'active' });
      }

      if (filters.category) {
        delegationQuery = delegationQuery.where({ category: filters.category });
      }

      const delegationRows = await delegationQuery
        .orderBy('status', 'asc')
        .orderBy('granted_at', 'desc')
        .orderBy('id', 'desc');

      const delegations = await hydrateDelegations(
        db,
        delegationRows,
        membershipMap,
      );

      return {
        ok: true,
        status: 200,
        teamId: resolvedTeamId,
        delegations,
      };
    },
    { dbOverride },
  );
}

/**
 * Grants an active `workload_redistribution` Co-Leader delegation to an active
 * `team_member`. Strictly requires an active `team_leader` in an active team.
 */
async function grantCoLeaderDelegation(
  { actorUser, teamId, targetUserId, payload },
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

  const targetIdCheck = parseUserId(targetUserId);
  if (!targetIdCheck.ok) {
    return targetIdCheck;
  }

  const payloadCheck = validateGrantDelegationPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }
  const { category, reason } = payloadCheck.value;
  const resolvedTargetUserId = targetIdCheck.value;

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
        .where({ team_id: team.id, status: 'active' })
        .orderBy('id', 'asc')
        .forUpdate();

      const actorMembership = activeMemberships.find(
        (m) => Number(m.user_id) === actorCheck.userId,
      );
      if (!actorMembership) {
        return authFail(403, 'FORBIDDEN', 'Active team membership is required.');
      }

      if (!isActiveTeamLeader(actorMembership, team.id)) {
        return authFail(
          403,
          'TEAM_LEADER_REQUIRED',
          'Active Team Leader membership is required to grant Co-Leader delegations.',
        );
      }

      if (!isActiveTeam(team)) {
        return authFail(409, 'TEAM_ARCHIVED', 'This team is archived and read-only.');
      }

      const targetMembership = activeMemberships.find(
        (m) => Number(m.user_id) === resolvedTargetUserId,
      );
      if (!targetMembership) {
        return authFail(
          404,
          'TARGET_MEMBER_NOT_FOUND',
          'Target user is not an active member of this team.',
        );
      }

      if (targetMembership.team_role === TEAM_ROLES.LEADER) {
        return authFail(
          409,
          'TARGET_ALREADY_TEAM_LEADER',
          'Active Team Leaders already hold full leader authority and cannot be granted a Co-Leader delegation.',
        );
      }

      lockTracker.recordLock('co_leader_delegations');
      const existingActive = await trx('co_leader_delegations')
        .select('id')
        .where({
          team_membership_id: targetMembership.id,
          category,
          status: 'active',
        })
        .orderBy('id', 'asc')
        .forUpdate()
        .first();

      if (existingActive) {
        return authFail(
          409,
          'DELEGATION_ALREADY_ACTIVE',
          'Target member already holds an active workload_redistribution delegation.',
        );
      }

      let delegationId;
      try {
        const [insertedId] = await trx('co_leader_delegations').insert({
          team_membership_id: targetMembership.id,
          category,
          status: 'active',
          granted_by: actorCheck.userId,
          revoked_by: null,
          revoked_at: null,
          revoke_reason: null,
        });
        delegationId = Number(insertedId);
      } catch (error) {
        if (isDuplicateActiveDelegationError(error)) {
          return authFail(
            409,
            'DELEGATION_ALREADY_ACTIVE',
            'Target member already holds an active workload_redistribution delegation.',
          );
        }
        throw error;
      }

      await trx('co_leader_delegation_events').insert({
        co_leader_delegation_id: delegationId,
        team_membership_id: targetMembership.id,
        team_id: team.id,
        user_id: resolvedTargetUserId,
        category,
        event_type: 'granted',
        actor_user_id: actorCheck.userId,
        reason,
      });

      await createNotification(trx, {
        recipientUserId: resolvedTargetUserId,
        actorUserId: actorCheck.userId,
        notificationType: 'co_leader_delegation_granted',
        entityType: 'co_leader_delegation',
        entityId: delegationId,
        idempotencyKey: `co_leader_delegation_granted:${delegationId}:${resolvedTargetUserId}`,
        title: `Co-Leader delegation granted in ${team.name}`,
        body: `You were granted "${category}" Co-Leader delegation authority in ${team.name}.`,
      });

      const createdRow = await trx('co_leader_delegations')
        .select('*')
        .where({ id: delegationId })
        .first();

      const [delegation] = await hydrateDelegations(
        trx,
        [createdRow],
        new Map([[Number(targetMembership.id), targetMembership]]),
      );

      return {
        ok: true,
        status: 201,
        teamId: Number(team.id),
        delegation,
      };
    },
    { dbOverride },
  );
}

/**
 * Revokes an active `workload_redistribution` Co-Leader delegation on an active team.
 * Strictly requires an active `team_leader`. Preserves episode and append-only event history.
 */
async function revokeCoLeaderDelegation(
  { actorUser, teamId, targetUserId, payload },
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

  const targetIdCheck = parseUserId(targetUserId);
  if (!targetIdCheck.ok) {
    return targetIdCheck;
  }

  const payloadCheck = validateRevokeDelegationPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }
  const { category, reason } = payloadCheck.value;
  const resolvedTargetUserId = targetIdCheck.value;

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
        .where({ team_id: team.id, status: 'active' })
        .orderBy('id', 'asc')
        .forUpdate();

      const actorMembership = activeMemberships.find(
        (m) => Number(m.user_id) === actorCheck.userId,
      );
      if (!actorMembership) {
        return authFail(403, 'FORBIDDEN', 'Active team membership is required.');
      }

      if (!isActiveTeamLeader(actorMembership, team.id)) {
        return authFail(
          403,
          'TEAM_LEADER_REQUIRED',
          'Active Team Leader membership is required to revoke Co-Leader delegations.',
        );
      }

      if (!isActiveTeam(team)) {
        return authFail(409, 'TEAM_ARCHIVED', 'This team is archived and read-only.');
      }

      const targetMembership = activeMemberships.find(
        (m) => Number(m.user_id) === resolvedTargetUserId,
      );
      if (!targetMembership) {
        return authFail(
          404,
          'TARGET_MEMBER_NOT_FOUND',
          'Target user is not an active member of this team.',
        );
      }

      lockTracker.recordLock('co_leader_delegations');
      const memberDelegations = await trx('co_leader_delegations')
        .select('*')
        .where({
          team_membership_id: targetMembership.id,
          category,
        })
        .orderBy('id', 'asc')
        .forUpdate();

      const activeDelegation = memberDelegations.find(
        (d) => d.status === 'active',
      );
      if (!activeDelegation) {
        if (memberDelegations.length > 0) {
          return authFail(
            409,
            'DELEGATION_ALREADY_REVOKED',
            'Target member does not have an active workload_redistribution delegation to revoke.',
          );
        }
        return authFail(
          404,
          'DELEGATION_NOT_FOUND',
          'No workload_redistribution delegation was found for this member.',
        );
      }

      await trx('co_leader_delegations')
        .where({
          id: activeDelegation.id,
          status: 'active',
        })
        .update({
          status: 'revoked',
          revoked_by: actorCheck.userId,
          revoked_at: trx.fn.now(3),
          revoke_reason: reason,
        });

      await trx('co_leader_delegation_events').insert({
        co_leader_delegation_id: activeDelegation.id,
        team_membership_id: targetMembership.id,
        team_id: team.id,
        user_id: resolvedTargetUserId,
        category,
        event_type: 'revoked',
        actor_user_id: actorCheck.userId,
        reason,
      });

      await createNotification(trx, {
        recipientUserId: resolvedTargetUserId,
        actorUserId: actorCheck.userId,
        notificationType: 'co_leader_delegation_revoked',
        entityType: 'co_leader_delegation',
        entityId: activeDelegation.id,
        idempotencyKey: `co_leader_delegation_revoked:${activeDelegation.id}:${resolvedTargetUserId}`,
        title: `Co-Leader delegation revoked in ${team.name}`,
        body: `Your "${category}" Co-Leader delegation authority in ${team.name} was revoked.`,
      });

      const updatedRow = await trx('co_leader_delegations')
        .select('*')
        .where({ id: activeDelegation.id })
        .first();

      const [delegation] = await hydrateDelegations(
        trx,
        [updatedRow],
        new Map([[Number(targetMembership.id), targetMembership]]),
      );

      return {
        ok: true,
        status: 200,
        teamId: Number(team.id),
        delegation,
      };
    },
    { dbOverride },
  );
}

module.exports = {
  listTeamDelegations,
  grantCoLeaderDelegation,
  revokeCoLeaderDelegation,
};
