const {
  TEAM_ROLES,
  authFail,
  findProjectById,
  normalizeActorContext,
  runLockedAuthorization,
  runReadAuthorization,
  verifyProjectAccess,
  verifyTeamAccess,
} = require('./authorizationService');
const {
  parseProjectId,
  parseTeamId,
  validateArchiveProjectPayload,
  validateCreateProjectPayload,
  validateUpdateProjectPayload,
} = require('../validators/projectValidators');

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

function serializeProject(projectRow, membershipRow = null) {
  return {
    id: Number(projectRow.id),
    teamId: Number(projectRow.team_id),
    name: projectRow.name,
    description: projectRow.description ?? null,
    timezone: projectRow.timezone ?? null,
    status: projectRow.status,
    createdBy: Number(projectRow.created_by),
    createdAt: serializeIsoTimestamp(projectRow.created_at),
    updatedAt: serializeIsoTimestamp(projectRow.updated_at),
    archivedAt: serializeIsoTimestamp(projectRow.archived_at),
    membership: membershipRow
      ? {
          id: Number(membershipRow.id),
          projectRole: membershipRow.project_role,
          status: membershipRow.status,
          joinedAt: serializeIsoTimestamp(membershipRow.joined_at),
        }
      : null,
  };
}

/**
 * Creates a project inside an active team.
 * - Requires active `team_leader` membership (`Team Owner` without `team_leader` is denied).
 * - Does not create or appoint project memberships in Phase 3A.
 */
async function createProject(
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

  const payloadCheck = validateCreateProjectPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }

  const input = payloadCheck.value;

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const auth = await verifyTeamAccess(trx, {
        actorUser,
        teamId: teamIdCheck.value,
        requireRole: TEAM_ROLES.LEADER,
        concealUnauthorized: false,
        lock: true,
        lockTracker,
      });

      if (!auth.ok) {
        return auth;
      }

      const [insertedId] = await trx('projects').insert({
        team_id: auth.authContext.teamId,
        name: input.name,
        description: input.description,
        timezone: input.timezone,
        status: 'active',
        created_by: auth.authContext.userId,
        archived_at: null,
      });

      // Canonical lock order readback: teams -> team_memberships -> projects
      const projectId = Number(insertedId);
      await findProjectById(trx, projectId, { lock: true, lockTracker });
      const createdRow = await trx('projects')
        .select(
          'id',
          'team_id',
          'name',
          'description',
          'timezone',
          'status',
          'created_by',
          'created_at',
          'updated_at',
          'archived_at',
        )
        .where({ id: projectId })
        .first();

      return {
        ok: true,
        status: 201,
        project: serializeProject(createdRow, null),
      };
    },
    { dbOverride },
  );
}

/**
 * Lists active projects in an active team for an active parent-team member.
 * - Team Leaders see all active projects in the team.
 * - Regular Team Members see only active projects where they hold active `project_memberships`.
 */
async function listTeamProjects(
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

      const { teamId: resolvedTeamId, userId, isTeamLeader } = auth.authContext;

      if (isTeamLeader) {
        const projectRows = await db('projects')
          .select(
            'id',
            'team_id',
            'name',
            'description',
            'timezone',
            'status',
            'created_by',
            'created_at',
            'updated_at',
            'archived_at',
          )
          .where({
            team_id: resolvedTeamId,
            status: 'active',
          })
          .orderBy('created_at', 'desc')
          .orderBy('id', 'desc');

        const membershipRows =
          projectRows.length > 0
            ? await db('project_memberships')
                .select('id', 'project_id', 'project_role', 'status', 'joined_at')
                .where({
                  team_id: resolvedTeamId,
                  user_id: userId,
                  status: 'active',
                })
                .whereIn(
                  'project_id',
                  projectRows.map((p) => Number(p.id)),
                )
            : [];

        const membershipByProjectId = new Map(
          membershipRows.map((m) => [Number(m.project_id), m]),
        );

        return {
          ok: true,
          status: 200,
          teamId: resolvedTeamId,
          projects: projectRows.map((row) =>
            serializeProject(row, membershipByProjectId.get(Number(row.id)) || null),
          ),
        };
      }

      const memberProjectRows = await db('project_memberships as pm')
        .innerJoin('projects as p', 'p.id', 'pm.project_id')
        .select(
          'p.id',
          'p.team_id',
          'p.name',
          'p.description',
          'p.timezone',
          'p.status',
          'p.created_by',
          'p.created_at',
          'p.updated_at',
          'p.archived_at',
          'pm.id as membership_id',
          'pm.project_role',
          'pm.status as membership_status',
          'pm.joined_at',
        )
        .where({
          'pm.team_id': resolvedTeamId,
          'pm.user_id': userId,
          'pm.status': 'active',
          'p.team_id': resolvedTeamId,
          'p.status': 'active',
        })
        .orderBy('p.created_at', 'desc')
        .orderBy('p.id', 'desc');

      return {
        ok: true,
        status: 200,
        teamId: resolvedTeamId,
        projects: memberProjectRows.map((row) =>
          serializeProject(row, {
            id: row.membership_id,
            project_role: row.project_role,
            status: row.membership_status,
            joined_at: row.joined_at,
          }),
        ),
      };
    },
    { dbOverride },
  );
}

/**
 * Retrieves details for a single active project in an active team.
 * - Requires active Project Member OR active parent-team Team Leader.
 * - Archived team/project returns 409 conflict matching Team API behavior.
 */
async function getProjectDetails(
  { actorUser, projectId },
  { dbOverride = null } = {},
) {
  return runReadAuthorization(
    async (db) => {
      const auth = await verifyProjectAccess(db, {
        actorUser,
        projectId,
        allowTeamLeader: true,
        concealUnauthorized: false,
        lock: false,
      });

      if (!auth.ok) {
        return auth;
      }

      const fullProjectRow = await db('projects')
        .select(
          'id',
          'team_id',
          'name',
          'description',
          'timezone',
          'status',
          'created_by',
          'created_at',
          'updated_at',
          'archived_at',
        )
        .where({ id: auth.authContext.projectId })
        .first();

      return {
        ok: true,
        status: 200,
        project: serializeProject(
          fullProjectRow || auth.authContext.project,
          auth.authContext.projectMembership,
        ),
      };
    },
    { dbOverride },
  );
}

/**
 * Updates project definition fields (`name`, `description`, `timezone`).
 * - Active Team Leader only (`Project Leader` and `Team Owner` without `team_leader` denied).
 */
async function updateProject(
  { actorUser, projectId, payload },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const projectIdCheck = parseProjectId(projectId);
  if (!projectIdCheck.ok) {
    return projectIdCheck;
  }

  const payloadCheck = validateUpdateProjectPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const auth = await verifyProjectAccess(trx, {
        actorUser,
        projectId: projectIdCheck.value,
        allowTeamLeader: true,
        concealUnauthorized: false,
        lock: true,
        lockTracker,
      });

      if (!auth.ok) {
        return auth;
      }

      if (!auth.authContext.isTeamLeader) {
        return authFail(
          403,
          'TEAM_LEADER_REQUIRED',
          'Active Team Leader membership is required to update project definitions.',
        );
      }

      await trx('projects')
        .where({
          id: auth.authContext.projectId,
          team_id: auth.authContext.teamId,
          status: 'active',
        })
        .update({
          ...payloadCheck.value,
          updated_at: trx.fn.now(3),
        });

      const updatedRow = await trx('projects')
        .select(
          'id',
          'team_id',
          'name',
          'description',
          'timezone',
          'status',
          'created_by',
          'created_at',
          'updated_at',
          'archived_at',
        )
        .where({ id: auth.authContext.projectId })
        .first();

      return {
        ok: true,
        status: 200,
        project: serializeProject(updatedRow, auth.authContext.projectMembership),
      };
    },
    { dbOverride },
  );
}

/**
 * Archives an active project (Approved Option 1).
 * - Active Team Leader only.
 * - Locks `task_requests` in canonical top-down order and blocks with
 *   `409 PROJECT_HAS_PENDING_REQUESTS` if any pending project request exists.
 * - Does not cancel requests, insert `approval_decisions`, or alter memberships.
 */
async function archiveProject(
  { actorUser, projectId, payload },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const projectIdCheck = parseProjectId(projectId);
  if (!projectIdCheck.ok) {
    return projectIdCheck;
  }

  const payloadCheck = validateArchiveProjectPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const auth = await verifyProjectAccess(trx, {
        actorUser,
        projectId: projectIdCheck.value,
        allowTeamLeader: true,
        concealUnauthorized: false,
        lock: true,
        lockTracker,
      });

      if (!auth.ok) {
        return auth;
      }

      if (!auth.authContext.isTeamLeader) {
        return authFail(
          403,
          'TEAM_LEADER_REQUIRED',
          'Active Team Leader membership is required to archive a project.',
        );
      }

      lockTracker.recordLock('task_requests');
      const pendingRequests = await trx('task_requests')
        .select('id')
        .where({
          team_id: auth.authContext.teamId,
          project_id: auth.authContext.projectId,
          status: 'pending',
        })
        .orderBy('id', 'asc')
        .forUpdate();

      if (pendingRequests.length > 0) {
        return authFail(
          409,
          'PROJECT_HAS_PENDING_REQUESTS',
          'Cannot archive a project while pending project task requests exist.',
        );
      }

      await trx('projects')
        .where({
          id: auth.authContext.projectId,
          team_id: auth.authContext.teamId,
          status: 'active',
        })
        .update({
          status: 'archived',
          archived_at: trx.fn.now(3),
          updated_at: trx.fn.now(3),
        });

      const archivedRow = await trx('projects')
        .select(
          'id',
          'team_id',
          'name',
          'description',
          'timezone',
          'status',
          'created_by',
          'created_at',
          'updated_at',
          'archived_at',
        )
        .where({ id: auth.authContext.projectId })
        .first();

      return {
        ok: true,
        status: 200,
        project: serializeProject(archivedRow, auth.authContext.projectMembership),
      };
    },
    { dbOverride },
  );
}

module.exports = {
  createProject,
  listTeamProjects,
  getProjectDetails,
  updateProject,
  archiveProject,
};
