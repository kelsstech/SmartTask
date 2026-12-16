const {
  CANONICAL_REQUEST_TYPES,
  PROJECT_ROLES,
  TEAM_ROLES,
  authFail,
  evaluateProjectAccess,
  evaluateRequestApprovalAuthority,
  evaluateTeamAccess,
  findActiveCoLeaderDelegation,
  findActiveProjectMembership,
  findActiveTeamMembership,
  findProjectById,
  findTeamById,
  isActiveProject,
  isActiveTeam,
  isActiveTeamLeader,
  isActiveTeamMembership,
  normalizeActorContext,
  runLockedAuthorization,
  runReadAuthorization,
  verifyProjectAccess,
  verifyTeamAccess,
} = require('./authorizationService');
const { getCollaborativeTaskById } = require('./collaborativeTaskService');
const { createNotification } = require('./notificationService');
const {
  parseProjectId,
  parseRequestId,
  parseTeamId,
  validateApproveTaskRequestPayload,
  validateCancelTaskRequestPayload,
  validateListTaskRequestsQuery,
  validateRejectTaskRequestPayload,
  validateSubmitTaskRequestPayload,
} = require('../validators/taskRequestValidators');
const { normalizeDueDateOutput } = require('../validators/taskValidators');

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

function parseJsonSafe(value, fallback = {}) {
  if (value === null || value === undefined) {
    return fallback;
  }
  if (typeof value === 'object') {
    return value;
  }
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function validateScopeAssignee({
  scopeType,
  candidateUserId,
  activeTeamMemberships,
  activeProjectMemberships = [],
}) {
  const teamMembership = activeTeamMemberships.find(
    (m) =>
      Number(m.user_id) === Number(candidateUserId) && m.status === 'active',
  );
  if (!teamMembership) {
    return authFail(
      409,
      'INELIGIBLE_ASSIGNEE',
      'Target assignee must hold an active membership in the parent team.',
    );
  }

  if (scopeType === 'project') {
    const projectMembership = activeProjectMemberships.find(
      (m) =>
        Number(m.user_id) === Number(candidateUserId) &&
        m.status === 'active' &&
        (m.team_membership_id === undefined ||
          Number(m.team_membership_id) === Number(teamMembership.id)),
    );
    if (!projectMembership) {
      return authFail(
        409,
        'INELIGIBLE_ASSIGNEE',
        'Target assignee must hold an active membership in both the parent team and this project.',
      );
    }
  }

  return { ok: true, teamMembership };
}

function serializeApprovalDecision(row) {
  if (!row) {
    return null;
  }
  return {
    id: Number(row.id),
    taskRequestId: Number(row.task_request_id),
    decidedBy: Number(row.decided_by),
    decidedByName: row.decided_by_name || null,
    authoritySource: row.authority_source,
    decision: row.decision,
    decisionNotes: row.decision_notes ?? null,
    decidedAt: serializeIsoTimestamp(row.decided_at),
  };
}

function serializeRequestAuditLog(row) {
  return {
    id: Number(row.id),
    taskId:
      row.task_id === null || row.task_id === undefined
        ? null
        : Number(row.task_id),
    taskRequestId:
      row.task_request_id === null || row.task_request_id === undefined
        ? null
        : Number(row.task_request_id),
    actorUserId: Number(row.actor_user_id),
    actorName: row.actor_name || null,
    actionType: row.action_type,
    before: parseJsonSafe(row.before_json, null),
    after: parseJsonSafe(row.after_json, null),
    createdAt: serializeIsoTimestamp(row.created_at),
  };
}

function serializeTaskRequest(
  row,
  {
    requester = null,
    targetTask = null,
    approvalDecision = null,
    auditHistory = [],
  } = {},
) {
  return {
    id: Number(row.id),
    requestType: row.request_type,
    scopeType: row.scope_type,
    teamId: Number(row.team_id),
    projectId:
      row.project_id === null || row.project_id === undefined
        ? null
        : Number(row.project_id),
    taskId:
      row.task_id === null || row.task_id === undefined
        ? null
        : Number(row.task_id),
    resultingTaskId:
      row.resulting_task_id === null || row.resulting_task_id === undefined
        ? null
        : Number(row.resulting_task_id),
    requesterId: Number(row.requester_id),
    requester,
    status: row.status,
    payload: parseJsonSafe(row.payload_json, {}),
    requesterReason: row.requester_reason,
    createdAt: serializeIsoTimestamp(row.created_at),
    resolvedAt: serializeIsoTimestamp(row.resolved_at),
    targetTask,
    approvalDecision,
    auditHistory,
  };
}

async function hydrateTaskRequests(dbOrTrx, requestRows) {
  if (!Array.isArray(requestRows) || requestRows.length === 0) {
    return [];
  }

  const requestIds = requestRows.map((r) => Number(r.id));
  const userIdSet = new Set();
  const taskIdSet = new Set();

  for (const row of requestRows) {
    if (row.requester_id) {
      userIdSet.add(Number(row.requester_id));
    }
    if (row.task_id) {
      taskIdSet.add(Number(row.task_id));
    }
    if (row.resulting_task_id) {
      taskIdSet.add(Number(row.resulting_task_id));
    }
  }

  const decisionRows = await dbOrTrx('approval_decisions as ad')
    .leftJoin('users as u', 'u.id', 'ad.decided_by')
    .select(
      'ad.id',
      'ad.task_request_id',
      'ad.decided_by',
      'ad.authority_source',
      'ad.decision',
      'ad.decision_notes',
      'ad.decided_at',
      'u.display_name as decided_by_name',
    )
    .whereIn('ad.task_request_id', requestIds)
    .orderBy('ad.id', 'asc');

  const decisionByRequestId = new Map();
  for (const row of decisionRows) {
    decisionByRequestId.set(
      Number(row.task_request_id),
      serializeApprovalDecision(row),
    );
  }

  const auditRows = await dbOrTrx('task_audit_logs as tal')
    .leftJoin('users as u', 'u.id', 'tal.actor_user_id')
    .select(
      'tal.id',
      'tal.task_id',
      'tal.task_request_id',
      'tal.actor_user_id',
      'tal.action_type',
      'tal.before_json',
      'tal.after_json',
      'tal.created_at',
      'u.display_name as actor_name',
    )
    .whereIn('tal.task_request_id', requestIds)
    .orderBy('tal.created_at', 'asc')
    .orderBy('tal.id', 'asc');

  const auditByRequestId = new Map();
  for (const row of auditRows) {
    const reqKey = Number(row.task_request_id);
    if (!auditByRequestId.has(reqKey)) {
      auditByRequestId.set(reqKey, []);
    }
    auditByRequestId.get(reqKey).push(serializeRequestAuditLog(row));
  }

  const requesterRows =
    userIdSet.size > 0
      ? await dbOrTrx('users')
          .select('id', 'username', 'display_name')
          .whereIn('id', [...userIdSet])
      : [];
  const requesterMap = new Map(
    requesterRows.map((u) => [
      Number(u.id),
      {
        userId: Number(u.id),
        username: u.username || null,
        displayName: u.display_name || null,
      },
    ]),
  );

  const taskRows =
    taskIdSet.size > 0
      ? await dbOrTrx('tasks')
          .select(
            'id',
            'title',
            'workflow_status',
            'priority',
            'due_date',
            'is_archived',
          )
          .whereIn('id', [...taskIdSet])
      : [];
  const taskMap = new Map(
    taskRows.map((t) => [
      Number(t.id),
      {
        id: Number(t.id),
        title: t.title,
        status: t.workflow_status,
        priority: t.priority,
        dueDate: normalizeDueDateOutput(t.due_date),
        isArchived: Boolean(t.is_archived),
      },
    ]),
  );

  return requestRows.map((row) => {
    const id = Number(row.id);
    const linkedTaskId = row.task_id ? Number(row.task_id) : null;
    return serializeTaskRequest(row, {
      requester: requesterMap.get(Number(row.requester_id)) || null,
      targetTask: linkedTaskId ? taskMap.get(linkedTaskId) || null : null,
      approvalDecision: decisionByRequestId.get(id) || null,
      auditHistory: auditByRequestId.get(id) || [],
    });
  });
}

function canActorViewRequest({
  actorUserId,
  request,
  isTeamLeader,
  hasWorkloadDelegation,
  activeProjectRoleByProjectId,
}) {
  if (isTeamLeader) {
    return true;
  }

  if (request.scope_type === 'project') {
    const projectRole = activeProjectRoleByProjectId.get(
      Number(request.project_id),
    );
    if (!projectRole) {
      return false;
    }
    if (Number(request.requester_id) === actorUserId) {
      return true;
    }
    if (projectRole === PROJECT_ROLES.LEADER) {
      return true;
    }
    if (
      hasWorkloadDelegation &&
      request.request_type === CANONICAL_REQUEST_TYPES.TASK_REASSIGNMENT
    ) {
      return true;
    }
    return false;
  }

  if (Number(request.requester_id) === actorUserId) {
    return true;
  }

  if (
    request.scope_type === 'team' &&
    hasWorkloadDelegation &&
    request.request_type === CANONICAL_REQUEST_TYPES.TASK_REASSIGNMENT
  ) {
    return true;
  }

  return false;
}

function resolveSubmitApproverRecipientIds({
  scopeType,
  requestType,
  requesterUserId,
  projectId,
  activeTeamMemberships,
  activeProjectMemberships,
  activeWorkloadDelegationTmIds,
}) {
  const recipientIds = new Set();
  const activeProjectMemberUserIds = new Set(
    activeProjectMemberships.map((pm) => Number(pm.user_id)),
  );

  for (const tm of activeTeamMemberships) {
    const userId = Number(tm.user_id);
    if (userId === requesterUserId || tm.status !== 'active') {
      continue;
    }
    if (tm.team_role === TEAM_ROLES.LEADER) {
      recipientIds.add(userId);
      continue;
    }
    if (
      requestType === CANONICAL_REQUEST_TYPES.TASK_REASSIGNMENT &&
      activeWorkloadDelegationTmIds.has(Number(tm.id))
    ) {
      if (scopeType === 'team' || activeProjectMemberUserIds.has(userId)) {
        recipientIds.add(userId);
      }
    }
  }

  if (scopeType === 'project' && projectId !== null) {
    for (const pm of activeProjectMemberships) {
      const userId = Number(pm.user_id);
      if (
        userId !== requesterUserId &&
        pm.status === 'active' &&
        pm.project_role === PROJECT_ROLES.LEADER
      ) {
        recipientIds.add(userId);
      }
    }
  }

  return [...recipientIds];
}

async function submitScopedTaskRequest(
  { actorUser, scopeType, teamId = null, projectId = null, payload },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  let parsedTeamId = null;
  let parsedProjectId = null;

  if (scopeType === 'team') {
    const teamCheck = parseTeamId(teamId);
    if (!teamCheck.ok) {
      return teamCheck;
    }
    parsedTeamId = teamCheck.value;
  } else if (scopeType === 'project') {
    const projectCheck = parseProjectId(projectId);
    if (!projectCheck.ok) {
      return projectCheck;
    }
    parsedProjectId = projectCheck.value;
  } else {
    return authFail(422, 'VALIDATION_ERROR', 'Unsupported task request scope.');
  }

  const payloadCheck = validateSubmitTaskRequestPayload(payload, scopeType);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }
  const input = payloadCheck.value;

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      let resolvedTeamId = parsedTeamId;
      if (scopeType === 'project') {
        const prelimProject = await trx('projects')
          .select('id', 'team_id')
          .where({ id: parsedProjectId })
          .first();
        if (!prelimProject) {
          return authFail(404, 'PROJECT_NOT_FOUND', 'Project was not found.');
        }
        resolvedTeamId = Number(prelimProject.team_id);
      }

      const team = await findTeamById(trx, resolvedTeamId, {
        lock: true,
        lockTracker,
      });
      if (!team) {
        return authFail(
          404,
          scopeType === 'project' ? 'PROJECT_NOT_FOUND' : 'TEAM_NOT_FOUND',
          scopeType === 'project'
            ? 'Project was not found.'
            : 'Team was not found.',
        );
      }

      lockTracker.recordLock('team_memberships');
      const activeTeamMemberships = await trx('team_memberships')
        .select('*')
        .where({ team_id: team.id, status: 'active' })
        .orderBy('id', 'asc')
        .forUpdate();

      const actorTeamMembership =
        activeTeamMemberships.find(
          (m) => Number(m.user_id) === actorCheck.userId,
        ) || null;

      let activeWorkloadDelegationTmIds = new Set();
      if (
        input.requestType === CANONICAL_REQUEST_TYPES.TASK_REASSIGNMENT &&
        activeTeamMemberships.length > 0
      ) {
        lockTracker.recordLock('co_leader_delegations');
        const activeDelegations = await trx('co_leader_delegations')
          .select('team_membership_id')
          .whereIn(
            'team_membership_id',
            activeTeamMemberships.map((m) => Number(m.id)),
          )
          .where({
            category: 'workload_redistribution',
            status: 'active',
          })
          .orderBy('id', 'asc')
          .forUpdate();
        activeWorkloadDelegationTmIds = new Set(
          activeDelegations.map((d) => Number(d.team_membership_id)),
        );
      }

      let project = null;
      let activeProjectMemberships = [];
      let actorProjectMembership = null;

      if (scopeType === 'project') {
        project = await findProjectById(trx, parsedProjectId, {
          lock: true,
          lockTracker,
        });
        if (!project || Number(project.team_id) !== Number(team.id)) {
          return authFail(404, 'PROJECT_NOT_FOUND', 'Project was not found.');
        }

        lockTracker.recordLock('project_memberships');
        activeProjectMemberships = await trx('project_memberships')
          .select('*')
          .where({
            project_id: project.id,
            team_id: team.id,
            status: 'active',
          })
          .orderBy('id', 'asc')
          .forUpdate();

        actorProjectMembership =
          activeProjectMemberships.find(
            (m) => Number(m.user_id) === actorCheck.userId,
          ) || null;

        const projectAuth = evaluateProjectAccess({
          actorUser,
          team,
          project,
          teamMembership: actorTeamMembership,
          projectMembership: actorProjectMembership,
          allowTeamLeader: true,
          concealUnauthorized: false,
        });
        if (!projectAuth.ok) {
          return projectAuth;
        }
      } else {
        const teamAuth = evaluateTeamAccess({
          actorUser,
          team,
          teamMembership: actorTeamMembership,
          concealUnauthorized: false,
        });
        if (!teamAuth.ok) {
          return teamAuth;
        }
      }

      if (
        input.requestType === CANONICAL_REQUEST_TYPES.TASK_CREATION &&
        input.payload.assigneeUserId !== null
      ) {
        const assigneeCheck = validateScopeAssignee({
          scopeType,
          candidateUserId: input.payload.assigneeUserId,
          activeTeamMemberships,
          activeProjectMemberships,
        });
        if (!assigneeCheck.ok) {
          return assigneeCheck;
        }
      }

      if (input.requestType === CANONICAL_REQUEST_TYPES.TASK_REASSIGNMENT) {
        const assigneeCheck = validateScopeAssignee({
          scopeType,
          candidateUserId: input.payload.assigneeUserId,
          activeTeamMemberships,
          activeProjectMemberships,
        });
        if (!assigneeCheck.ok) {
          return assigneeCheck;
        }
      }

      let targetTask = null;
      if (input.taskId !== null) {
        lockTracker.recordLock('tasks');
        targetTask = await trx('tasks')
          .select('*')
          .where({ id: input.taskId })
          .forUpdate()
          .first();

        if (
          !targetTask ||
          targetTask.scope_type !== scopeType ||
          Number(targetTask.team_id) !== Number(team.id) ||
          (scopeType === 'project'
            ? Number(targetTask.project_id) !== Number(project.id)
            : targetTask.project_id !== null)
        ) {
          return authFail(
            404,
            'TASK_NOT_FOUND',
            'Target collaborative task was not found in this scope.',
          );
        }

        if (targetTask.is_archived) {
          return authFail(
            409,
            'TASK_ARCHIVED',
            'Cannot submit a task request for an archived task.',
          );
        }

        if (input.requestType === CANONICAL_REQUEST_TYPES.TASK_REASSIGNMENT) {
          lockTracker.recordLock('task_assignments');
          const currentAssignment = await trx('task_assignments')
            .select('*')
            .where({ task_id: targetTask.id, is_current: 1 })
            .orderBy('id', 'asc')
            .forUpdate()
            .first();

          if (
            currentAssignment &&
            Number(currentAssignment.assignee_user_id) ===
              input.payload.assigneeUserId
          ) {
            return authFail(
              409,
              'ASSIGNEE_UNCHANGED',
              'Task is already assigned to the selected member.',
            );
          }
        }

        lockTracker.recordLock('task_requests');
        const existingPending = await trx('task_requests')
          .select('id')
          .where({
            task_id: targetTask.id,
            request_type: input.requestType,
            status: 'pending',
          })
          .orderBy('id', 'asc')
          .forUpdate()
          .first();

        if (existingPending) {
          return authFail(
            409,
            'PENDING_REQUEST_EXISTS',
            `A pending ${input.requestType} request already exists for this task.`,
          );
        }
      }

      const [insertedRequestId] = await trx('task_requests').insert({
        request_type: input.requestType,
        scope_type: scopeType,
        team_id: team.id,
        project_id: project ? project.id : null,
        task_id: targetTask ? targetTask.id : null,
        resulting_task_id: null,
        requester_id: actorCheck.userId,
        status: 'pending',
        payload_json: JSON.stringify(input.payload),
        requester_reason: input.requesterReason,
        resolved_at: null,
      });
      const requestId = Number(insertedRequestId);

      await trx('task_audit_logs').insert({
        task_id: targetTask ? targetTask.id : null,
        task_request_id: requestId,
        actor_user_id: actorCheck.userId,
        action_type: 'request_submitted',
        before_json: null,
        after_json: JSON.stringify({
          request_type: input.requestType,
          scope_type: scopeType,
          team_id: Number(team.id),
          project_id: project ? Number(project.id) : null,
          task_id: targetTask ? Number(targetTask.id) : null,
          status: 'pending',
          requester_id: actorCheck.userId,
          ...(input.requestType === CANONICAL_REQUEST_TYPES.TASK_CREATION
            ? { title: input.payload.title }
            : {}),
        }),
      });

      const recipientIds = resolveSubmitApproverRecipientIds({
        scopeType,
        requestType: input.requestType,
        requesterUserId: actorCheck.userId,
        projectId: project ? Number(project.id) : null,
        activeTeamMemberships,
        activeProjectMemberships,
        activeWorkloadDelegationTmIds,
      });

      const entityTitle =
        targetTask?.title ||
        input.payload?.title ||
        `Request #${requestId}`;

      for (const recipientUserId of recipientIds) {
        await createNotification(trx, {
          recipientUserId,
          actorUserId: actorCheck.userId,
          notificationType: 'task_request_submitted',
          entityType: 'task_request',
          entityId: requestId,
          idempotencyKey: `task_request_submitted:${requestId}:${recipientUserId}`,
          title: `New ${input.requestType} request`,
          body: `A ${input.requestType} request was submitted for "${entityTitle}".`,
        });
      }

      const createdRow = await trx('task_requests')
        .select('*')
        .where({ id: requestId })
        .first();
      const [hydrated] = await hydrateTaskRequests(trx, [createdRow]);

      return {
        ok: true,
        status: 201,
        request: hydrated,
      };
    },
    { dbOverride },
  );
}

async function submitTeamTaskRequest(
  { actorUser, teamId, payload },
  options = {},
) {
  return submitScopedTaskRequest(
    { actorUser, scopeType: 'team', teamId, payload },
    options,
  );
}

async function submitProjectTaskRequest(
  { actorUser, projectId, payload },
  options = {},
) {
  return submitScopedTaskRequest(
    { actorUser, scopeType: 'project', projectId, payload },
    options,
  );
}

async function listTeamTaskRequests(
  { actorUser, teamId, query },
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

  const queryCheck = validateListTaskRequestsQuery(query);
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

      const { teamId: resolvedTeamId, teamMembership, isTeamLeader } =
        auth.authContext;

      const delegation = await findActiveCoLeaderDelegation(
        db,
        teamMembership.id,
        'workload_redistribution',
        { lock: false },
      );
      const hasWorkloadDelegation = Boolean(delegation);

      const actorProjectMemberships = await db('project_memberships')
        .select('project_id', 'project_role')
        .where({
          team_id: resolvedTeamId,
          user_id: actorCheck.userId,
          status: 'active',
        });
      const activeProjectRoleByProjectId = new Map(
        actorProjectMemberships.map((pm) => [
          Number(pm.project_id),
          pm.project_role,
        ]),
      );

      let dbQuery = db('task_requests')
        .select('*')
        .where({ team_id: resolvedTeamId })
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc');

      if (filters.status) {
        dbQuery = dbQuery.where({ status: filters.status });
      }
      if (filters.requestType) {
        dbQuery = dbQuery.where({ request_type: filters.requestType });
      }
      if (filters.taskId !== null) {
        dbQuery = dbQuery.where({ task_id: filters.taskId });
      }
      if (filters.mineOnly) {
        dbQuery = dbQuery.where({ requester_id: actorCheck.userId });
      }

      const rows = await dbQuery;
      const visibleRows = rows.filter((request) =>
        canActorViewRequest({
          actorUserId: actorCheck.userId,
          request,
          isTeamLeader,
          hasWorkloadDelegation,
          activeProjectRoleByProjectId,
        }),
      );

      const requests = await hydrateTaskRequests(db, visibleRows);

      return {
        ok: true,
        status: 200,
        scope: {
          scopeType: 'team',
          teamId: resolvedTeamId,
          projectId: null,
        },
        requests,
      };
    },
    { dbOverride },
  );
}

async function listProjectTaskRequests(
  { actorUser, projectId, query },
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

  const queryCheck = validateListTaskRequestsQuery(query);
  if (!queryCheck.ok) {
    return queryCheck;
  }
  const filters = queryCheck.value;

  return runReadAuthorization(
    async (db) => {
      const auth = await verifyProjectAccess(db, {
        actorUser,
        projectId: projectIdCheck.value,
        allowTeamLeader: true,
        concealUnauthorized: false,
        lock: false,
      });
      if (!auth.ok) {
        return auth;
      }

      const {
        teamId,
        projectId: resolvedProjectId,
        teamMembership,
        projectMembership,
        isTeamLeader,
      } = auth.authContext;

      const delegation = await findActiveCoLeaderDelegation(
        db,
        teamMembership.id,
        'workload_redistribution',
        { lock: false },
      );
      const hasWorkloadDelegation = Boolean(delegation);

      const activeProjectRoleByProjectId = new Map();
      if (projectMembership && projectMembership.status === 'active') {
        activeProjectRoleByProjectId.set(
          resolvedProjectId,
          projectMembership.project_role,
        );
      }

      let dbQuery = db('task_requests')
        .select('*')
        .where({
          scope_type: 'project',
          team_id: teamId,
          project_id: resolvedProjectId,
        })
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc');

      if (filters.status) {
        dbQuery = dbQuery.where({ status: filters.status });
      }
      if (filters.requestType) {
        dbQuery = dbQuery.where({ request_type: filters.requestType });
      }
      if (filters.taskId !== null) {
        dbQuery = dbQuery.where({ task_id: filters.taskId });
      }
      if (filters.mineOnly) {
        dbQuery = dbQuery.where({ requester_id: actorCheck.userId });
      }

      const rows = await dbQuery;
      const visibleRows = rows.filter((request) =>
        canActorViewRequest({
          actorUserId: actorCheck.userId,
          request,
          isTeamLeader,
          hasWorkloadDelegation,
          activeProjectRoleByProjectId,
        }),
      );

      const requests = await hydrateTaskRequests(db, visibleRows);

      return {
        ok: true,
        status: 200,
        scope: {
          scopeType: 'project',
          teamId,
          projectId: resolvedProjectId,
        },
        requests,
      };
    },
    { dbOverride },
  );
}

async function getTaskRequestById(
  { actorUser, requestId },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const requestIdCheck = parseRequestId(requestId);
  if (!requestIdCheck.ok) {
    return requestIdCheck;
  }

  return runReadAuthorization(
    async (db) => {
      const request = await db('task_requests')
        .select('*')
        .where({ id: requestIdCheck.value })
        .first();

      if (!request) {
        return authFail(404, 'REQUEST_NOT_FOUND', 'Task request was not found.');
      }

      let teamMembership = null;
      let isTeamLeader = false;
      const activeProjectRoleByProjectId = new Map();

      if (request.scope_type === 'project') {
        const auth = await verifyProjectAccess(db, {
          actorUser,
          projectId: request.project_id,
          teamId: request.team_id,
          allowTeamLeader: true,
          concealUnauthorized: false,
          lock: false,
        });
        if (!auth.ok) {
          return auth;
        }
        teamMembership = auth.authContext.teamMembership;
        isTeamLeader = auth.authContext.isTeamLeader;
        if (
          auth.authContext.projectMembership &&
          auth.authContext.projectMembership.status === 'active'
        ) {
          activeProjectRoleByProjectId.set(
            Number(request.project_id),
            auth.authContext.projectMembership.project_role,
          );
        }
      } else {
        const auth = await verifyTeamAccess(db, {
          actorUser,
          teamId: request.team_id,
          concealUnauthorized: false,
          lock: false,
        });
        if (!auth.ok) {
          return auth;
        }
        teamMembership = auth.authContext.teamMembership;
        isTeamLeader = auth.authContext.isTeamLeader;
      }

      const delegation = await findActiveCoLeaderDelegation(
        db,
        teamMembership.id,
        'workload_redistribution',
        { lock: false },
      );

      if (
        !canActorViewRequest({
          actorUserId: actorCheck.userId,
          request,
          isTeamLeader,
          hasWorkloadDelegation: Boolean(delegation),
          activeProjectRoleByProjectId,
        })
      ) {
        return authFail(
          403,
          'FORBIDDEN',
          'You do not have permission to view this task request.',
        );
      }

      const [hydrated] = await hydrateTaskRequests(db, [request]);
      return {
        ok: true,
        status: 200,
        request: hydrated,
      };
    },
    { dbOverride },
  );
}

/**
 * Loads and locks all rows required for approving, rejecting, or cancelling
 * a task request strictly following CANONICAL_LOCK_ORDER.
 */
async function loadAndLockTaskRequestContext(
  trx,
  lockTracker,
  requestId,
  actorUserId,
  {
    lockAllScopeMemberships = false,
    lockCoLeaderDelegation = false,
    lockCurrentAssignment = false,
    lockSiblingPendingTaskRequests = false,
  } = {},
) {
  const prelimRequest = await trx('task_requests')
    .select('id', 'request_type', 'scope_type', 'team_id', 'project_id', 'task_id')
    .where({ id: requestId })
    .first();

  if (!prelimRequest) {
    return authFail(404, 'REQUEST_NOT_FOUND', 'Task request was not found.');
  }

  const team = await findTeamById(trx, Number(prelimRequest.team_id), {
    lock: true,
    lockTracker,
  });
  if (!team) {
    return authFail(404, 'REQUEST_NOT_FOUND', 'Task request was not found.');
  }

  let activeTeamMemberships = [];
  let actorTeamMembership = null;
  if (lockAllScopeMemberships) {
    lockTracker.recordLock('team_memberships');
    activeTeamMemberships = await trx('team_memberships')
      .select('*')
      .where({ team_id: team.id, status: 'active' })
      .orderBy('id', 'asc')
      .forUpdate();
    actorTeamMembership =
      activeTeamMemberships.find((m) => Number(m.user_id) === actorUserId) ||
      null;
  } else {
    actorTeamMembership = await findActiveTeamMembership(
      trx,
      team.id,
      actorUserId,
      { lock: true, lockTracker },
    );
    if (actorTeamMembership) {
      activeTeamMemberships = [actorTeamMembership];
    }
  }

  let coLeaderDelegation = null;
  if (lockCoLeaderDelegation && actorTeamMembership) {
    coLeaderDelegation = await findActiveCoLeaderDelegation(
      trx,
      actorTeamMembership.id,
      'workload_redistribution',
      { lock: true, lockTracker },
    );
  }

  let project = null;
  let activeProjectMemberships = [];
  let actorProjectMembership = null;

  if (prelimRequest.scope_type === 'project') {
    if (
      prelimRequest.project_id === null ||
      prelimRequest.project_id === undefined
    ) {
      return authFail(
        404,
        'REQUEST_NOT_FOUND',
        'Task request project was not found.',
      );
    }

    project = await findProjectById(trx, Number(prelimRequest.project_id), {
      lock: true,
      lockTracker,
    });
    if (!project || Number(project.team_id) !== Number(team.id)) {
      return authFail(
        404,
        'REQUEST_NOT_FOUND',
        'Task request project was not found.',
      );
    }

    if (lockAllScopeMemberships) {
      lockTracker.recordLock('project_memberships');
      activeProjectMemberships = await trx('project_memberships')
        .select('*')
        .where({ project_id: project.id, team_id: team.id, status: 'active' })
        .orderBy('id', 'asc')
        .forUpdate();
      actorProjectMembership =
        activeProjectMemberships.find((m) => Number(m.user_id) === actorUserId) ||
        null;
    } else {
      actorProjectMembership = await findActiveProjectMembership(
        trx,
        project.id,
        actorUserId,
        { lock: true, lockTracker },
      );
      if (actorProjectMembership) {
        activeProjectMemberships = [actorProjectMembership];
      }
    }
  }

  let targetTask = null;
  let currentAssignment = null;

  if (prelimRequest.task_id !== null && prelimRequest.task_id !== undefined) {
    lockTracker.recordLock('tasks');
    targetTask = await trx('tasks')
      .select('*')
      .where({ id: Number(prelimRequest.task_id) })
      .forUpdate()
      .first();

    if (!targetTask) {
      return authFail(404, 'TASK_NOT_FOUND', 'Target task was not found.');
    }

    if (lockCurrentAssignment) {
      lockTracker.recordLock('task_assignments');
      currentAssignment = await trx('task_assignments')
        .select('*')
        .where({ task_id: targetTask.id, is_current: 1 })
        .orderBy('id', 'asc')
        .forUpdate()
        .first();
    }
  }

  lockTracker.recordLock('task_requests');
  let lockedRequests;
  if (
    lockSiblingPendingTaskRequests &&
    targetTask &&
    prelimRequest.request_type === CANONICAL_REQUEST_TYPES.TASK_DELETION
  ) {
    lockedRequests = await trx('task_requests')
      .select('*')
      .where({ team_id: team.id })
      .where(function matchTargetOrSiblingPending() {
        this.where({ id: prelimRequest.id }).orWhere({
          task_id: targetTask.id,
          status: 'pending',
        });
      })
      .orderBy('id', 'asc')
      .forUpdate();
  } else {
    const single = await trx('task_requests')
      .select('*')
      .where({ id: prelimRequest.id })
      .forUpdate()
      .first();
    lockedRequests = single ? [single] : [];
  }

  const request = lockedRequests.find(
    (r) => Number(r.id) === Number(prelimRequest.id),
  );
  if (!request) {
    return authFail(404, 'REQUEST_NOT_FOUND', 'Task request was not found.');
  }

  if (
    request.request_type !== prelimRequest.request_type ||
    request.scope_type !== prelimRequest.scope_type ||
    Number(request.team_id) !== Number(team.id) ||
    (request.project_id === null || request.project_id === undefined
      ? null
      : Number(request.project_id)) !==
      (project ? Number(project.id) : null)
  ) {
    return authFail(404, 'REQUEST_NOT_FOUND', 'Task request was not found.');
  }

  const siblingPendingRequests = lockedRequests.filter(
    (r) =>
      Number(r.id) !== Number(request.id) &&
      r.status === 'pending' &&
      targetTask &&
      Number(r.task_id) === Number(targetTask.id),
  );

  return {
    ok: true,
    team,
    project,
    request,
    siblingPendingRequests,
    targetTask,
    currentAssignment: currentAssignment || null,
    activeTeamMemberships,
    actorTeamMembership,
    activeProjectMemberships,
    actorProjectMembership,
    coLeaderDelegation,
  };
}

async function approveTaskRequest(
  { actorUser, requestId, payload },
  { dbOverride = null, now = new Date() } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const requestIdCheck = parseRequestId(requestId);
  if (!requestIdCheck.ok) {
    return requestIdCheck;
  }

  const payloadCheck = validateApproveTaskRequestPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }
  const input = payloadCheck.value;

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const ctx = await loadAndLockTaskRequestContext(
        trx,
        lockTracker,
        requestIdCheck.value,
        actorCheck.userId,
        {
          lockAllScopeMemberships: true,
          lockCoLeaderDelegation: true,
          lockCurrentAssignment: true,
          lockSiblingPendingTaskRequests: true,
        },
      );
      if (!ctx.ok) {
        return ctx;
      }

      const {
        team,
        project,
        request,
        siblingPendingRequests,
        targetTask,
        currentAssignment,
        activeTeamMemberships,
        actorTeamMembership,
        activeProjectMemberships,
        actorProjectMembership,
        coLeaderDelegation,
      } = ctx;

      if (
        input.assigneeUserId !== undefined &&
        request.request_type !== CANONICAL_REQUEST_TYPES.TASK_CREATION
      ) {
        return authFail(
          422,
          'VALIDATION_ERROR',
          'assigneeUserId may only be supplied when approving a task_creation request.',
        );
      }

      const auth = evaluateRequestApprovalAuthority({
        actorUser,
        request,
        team,
        project,
        teamMembership: actorTeamMembership,
        projectMembership: actorProjectMembership,
        coLeaderDelegation,
        targetTask,
      });
      if (!auth.ok) {
        return auth;
      }

      const authoritySource = auth.authoritySource;
      const reqPayload = parseJsonSafe(request.payload_json, {});
      let resultingTaskId = null;
      let affectedTaskId = targetTask ? Number(targetTask.id) : null;
      const cancelledSiblingRequestIds = [];

      if (request.request_type === CANONICAL_REQUEST_TYPES.TASK_CREATION) {
        const finalAssigneeUserId =
          input.assigneeUserId !== undefined
            ? input.assigneeUserId
            : reqPayload.assigneeUserId !== undefined &&
                reqPayload.assigneeUserId !== null
              ? Number(reqPayload.assigneeUserId)
              : Number(request.requester_id);

        const assigneeCheck = validateScopeAssignee({
          scopeType: request.scope_type,
          candidateUserId: finalAssigneeUserId,
          activeTeamMemberships,
          activeProjectMemberships,
        });
        if (!assigneeCheck.ok) {
          return assigneeCheck;
        }

        const [createdTaskIdRaw] = await trx('tasks').insert({
          scope_type: request.scope_type,
          solo_workspace_id: null,
          team_id: team.id,
          project_id: project ? project.id : null,
          title: reqPayload.title,
          description: reqPayload.description ?? null,
          priority: reqPayload.priority || 'medium',
          workflow_status: 'pending',
          progress_percent: 0,
          due_date: reqPayload.dueDate ?? null,
          created_by: Number(request.requester_id),
          source_request_id: request.id,
          is_archived: 0,
          archived_at: null,
          archived_by: null,
          completed_at: null,
          completed_by: null,
        });
        resultingTaskId = Number(createdTaskIdRaw);
        affectedTaskId = resultingTaskId;

        await trx('task_requests')
          .where({ id: request.id, status: 'pending' })
          .update({
            status: 'approved',
            resulting_task_id: resultingTaskId,
            resolved_at: trx.fn.now(3),
          });

        await trx('task_assignments').insert({
          task_id: resultingTaskId,
          task_scope_type: request.scope_type,
          assignee_user_id: finalAssigneeUserId,
          assigned_by: actorCheck.userId,
          is_current: 1,
          assignment_reason: 'approved_task_creation',
          unassigned_at: null,
          unassigned_by: null,
        });

        await trx('approval_decisions').insert({
          task_request_id: request.id,
          decided_by: actorCheck.userId,
          authority_source: authoritySource,
          decision: 'approved',
          decision_notes: input.decisionNotes,
        });

        await trx('task_audit_logs').insert({
          task_id: resultingTaskId,
          task_request_id: request.id,
          actor_user_id: actorCheck.userId,
          action_type: 'created',
          before_json: null,
          after_json: JSON.stringify({
            scope_type: request.scope_type,
            team_id: Number(team.id),
            project_id: project ? Number(project.id) : null,
            title: reqPayload.title,
            priority: reqPayload.priority || 'medium',
            due_date: reqPayload.dueDate ?? null,
            assignee_user_id: finalAssigneeUserId,
            source_request_id: Number(request.id),
            authority_source: authoritySource,
          }),
        });

        if (
          finalAssigneeUserId !== actorCheck.userId &&
          finalAssigneeUserId !== Number(request.requester_id)
        ) {
          await createNotification(trx, {
            recipientUserId: finalAssigneeUserId,
            actorUserId: actorCheck.userId,
            notificationType: 'task_assigned',
            entityType: 'task',
            entityId: resultingTaskId,
            idempotencyKey: `task_assigned_via_request:${request.id}:${finalAssigneeUserId}`,
            title: `Task assigned: ${reqPayload.title}`,
            body: `You were assigned to "${reqPayload.title}" upon request approval.`,
          });
        }
      } else if (
        request.request_type === CANONICAL_REQUEST_TYPES.DEADLINE_PRIORITY_CHANGE
      ) {
        const dbUpdates = {};
        const beforeSnapshot = {};
        const afterSnapshot = {};

        if (Object.prototype.hasOwnProperty.call(reqPayload, 'dueDate')) {
          beforeSnapshot.due_date = normalizeDueDateOutput(targetTask.due_date);
          afterSnapshot.due_date = reqPayload.dueDate;
          dbUpdates.due_date = reqPayload.dueDate;
        }
        if (Object.prototype.hasOwnProperty.call(reqPayload, 'priority')) {
          beforeSnapshot.priority = targetTask.priority;
          afterSnapshot.priority = reqPayload.priority;
          dbUpdates.priority = reqPayload.priority;
        }

        await trx('tasks')
          .where({ id: targetTask.id })
          .update({
            ...dbUpdates,
            updated_at: trx.fn.now(3),
          });

        await trx('task_requests')
          .where({ id: request.id, status: 'pending' })
          .update({
            status: 'approved',
            resolved_at: trx.fn.now(3),
          });

        await trx('approval_decisions').insert({
          task_request_id: request.id,
          decided_by: actorCheck.userId,
          authority_source: authoritySource,
          decision: 'approved',
          decision_notes: input.decisionNotes,
        });

        await trx('task_audit_logs').insert({
          task_id: targetTask.id,
          task_request_id: request.id,
          actor_user_id: actorCheck.userId,
          action_type: 'details_updated',
          before_json: JSON.stringify(beforeSnapshot),
          after_json: JSON.stringify({
            ...afterSnapshot,
            authority_source: authoritySource,
          }),
        });
      } else if (request.request_type === CANONICAL_REQUEST_TYPES.TASK_DELETION) {
        await trx('tasks')
          .where({ id: targetTask.id })
          .update({
            is_archived: 1,
            archived_at: trx.fn.now(3),
            archived_by: actorCheck.userId,
            updated_at: trx.fn.now(3),
          });

        await trx('task_requests')
          .where({ id: request.id, status: 'pending' })
          .update({
            status: 'approved',
            resolved_at: trx.fn.now(3),
          });

        await trx('approval_decisions').insert({
          task_request_id: request.id,
          decided_by: actorCheck.userId,
          authority_source: authoritySource,
          decision: 'approved',
          decision_notes: input.decisionNotes,
        });

        for (const sibling of siblingPendingRequests) {
          await trx('task_requests')
            .where({ id: sibling.id, status: 'pending' })
            .update({
              status: 'cancelled',
              resolved_at: trx.fn.now(3),
            });

          await trx('task_audit_logs').insert({
            task_id: targetTask.id,
            task_request_id: sibling.id,
            actor_user_id: actorCheck.userId,
            action_type: 'request_cancelled_task_archived',
            before_json: JSON.stringify({
              status: 'pending',
              request_type: sibling.request_type,
            }),
            after_json: JSON.stringify({
              status: 'cancelled',
              reason: 'task_archived',
              triggering_request_id: Number(request.id),
            }),
          });

          cancelledSiblingRequestIds.push(Number(sibling.id));

          if (
            Number(sibling.requester_id) !== actorCheck.userId &&
            Number(sibling.requester_id) !== Number(request.requester_id)
          ) {
            await createNotification(trx, {
              recipientUserId: Number(sibling.requester_id),
              actorUserId: actorCheck.userId,
              notificationType: 'task_request_cancelled',
              entityType: 'task_request',
              entityId: Number(sibling.id),
              idempotencyKey: `task_request_cancelled_archived:${sibling.id}:${sibling.requester_id}`,
              title: 'Task request cancelled',
              body: `Your pending ${sibling.request_type} request for "${targetTask.title}" was cancelled because the task was archived.`,
            });
          }
        }

        await trx('task_audit_logs').insert({
          task_id: targetTask.id,
          task_request_id: request.id,
          actor_user_id: actorCheck.userId,
          action_type: 'archived',
          before_json: JSON.stringify({ is_archived: 0 }),
          after_json: JSON.stringify({
            is_archived: 1,
            archived_by: actorCheck.userId,
            authority_source: authoritySource,
            cancelled_request_ids: cancelledSiblingRequestIds,
          }),
        });
      } else if (
        request.request_type === CANONICAL_REQUEST_TYPES.TASK_REASSIGNMENT
      ) {
        const nextAssigneeUserId = Number(reqPayload.assigneeUserId);
        const assigneeCheck = validateScopeAssignee({
          scopeType: request.scope_type,
          candidateUserId: nextAssigneeUserId,
          activeTeamMemberships,
          activeProjectMemberships,
        });
        if (!assigneeCheck.ok) {
          return assigneeCheck;
        }

        const previousAssigneeId = currentAssignment
          ? Number(currentAssignment.assignee_user_id)
          : null;
        const assignmentChanged = previousAssigneeId !== nextAssigneeUserId;

        if (assignmentChanged) {
          if (currentAssignment) {
            await trx('task_assignments')
              .where({ id: currentAssignment.id, is_current: 1 })
              .update({
                is_current: 0,
                unassigned_at: trx.fn.now(3),
                unassigned_by: actorCheck.userId,
              });
          }

          await trx('task_assignments').insert({
            task_id: targetTask.id,
            task_scope_type: targetTask.scope_type,
            assignee_user_id: nextAssigneeUserId,
            assigned_by: actorCheck.userId,
            is_current: 1,
            assignment_reason: 'approved_reassignment_request',
            unassigned_at: null,
            unassigned_by: null,
          });
        }

        await trx('task_requests')
          .where({ id: request.id, status: 'pending' })
          .update({
            status: 'approved',
            resolved_at: trx.fn.now(3),
          });

        await trx('approval_decisions').insert({
          task_request_id: request.id,
          decided_by: actorCheck.userId,
          authority_source: authoritySource,
          decision: 'approved',
          decision_notes: input.decisionNotes,
        });

        await trx('task_audit_logs').insert({
          task_id: targetTask.id,
          task_request_id: request.id,
          actor_user_id: actorCheck.userId,
          action_type: assignmentChanged ? 'reassigned' : 'request_approved',
          before_json: JSON.stringify({
            assignee_user_id: previousAssigneeId,
          }),
          after_json: JSON.stringify({
            assignee_user_id: nextAssigneeUserId,
            assignment_reason: 'approved_reassignment_request',
            authority_source: authoritySource,
          }),
        });

        if (
          assignmentChanged &&
          nextAssigneeUserId !== actorCheck.userId &&
          nextAssigneeUserId !== Number(request.requester_id)
        ) {
          await createNotification(trx, {
            recipientUserId: nextAssigneeUserId,
            actorUserId: actorCheck.userId,
            notificationType: 'task_reassigned',
            entityType: 'task',
            entityId: targetTask.id,
            idempotencyKey: `task_assigned_via_request:${request.id}:${nextAssigneeUserId}`,
            title: `Task assigned: ${targetTask.title}`,
            body: `You were assigned to "${targetTask.title}" upon reassignment approval.`,
          });
        }
      }

      const taskTitleLabel =
        targetTask?.title || reqPayload?.title || `Request #${request.id}`;
      await createNotification(trx, {
        recipientUserId: Number(request.requester_id),
        actorUserId: actorCheck.userId,
        notificationType: 'task_request_approved',
        entityType: 'task_request',
        entityId: Number(request.id),
        idempotencyKey: `task_request_approved:${request.id}:${request.requester_id}`,
        title: `Request approved (${request.request_type})`,
        body: `Your ${request.request_type} request for "${taskTitleLabel}" was approved.`,
      });

      const updatedRequestRow = await trx('task_requests')
        .select('*')
        .where({ id: request.id })
        .first();
      const [hydratedRequest] = await hydrateTaskRequests(trx, [
        updatedRequestRow,
      ]);

      let hydratedTask = null;
      if (affectedTaskId !== null) {
        const taskRes = await getCollaborativeTaskById(
          { actorUser, taskId: affectedTaskId },
          { dbOverride: trx, now },
        );
        if (taskRes.ok) {
          hydratedTask = taskRes.task;
        }
      }

      return {
        ok: true,
        status: 200,
        request: hydratedRequest,
        task: hydratedTask,
        cancelledRequestIds: cancelledSiblingRequestIds,
      };
    },
    { dbOverride },
  );
}

async function rejectTaskRequest(
  { actorUser, requestId, payload },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const requestIdCheck = parseRequestId(requestId);
  if (!requestIdCheck.ok) {
    return requestIdCheck;
  }

  const payloadCheck = validateRejectTaskRequestPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }
  const input = payloadCheck.value;

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const ctx = await loadAndLockTaskRequestContext(
        trx,
        lockTracker,
        requestIdCheck.value,
        actorCheck.userId,
        {
          lockAllScopeMemberships: false,
          lockCoLeaderDelegation: true,
        },
      );
      if (!ctx.ok) {
        return ctx;
      }

      const {
        team,
        project,
        request,
        targetTask,
        actorTeamMembership,
        actorProjectMembership,
        coLeaderDelegation,
      } = ctx;

      const auth = evaluateRequestApprovalAuthority({
        actorUser,
        request,
        team,
        project,
        teamMembership: actorTeamMembership,
        projectMembership: actorProjectMembership,
        coLeaderDelegation,
        targetTask,
      });
      if (!auth.ok) {
        return auth;
      }

      const reqPayload = parseJsonSafe(request.payload_json, {});

      await trx('task_requests')
        .where({ id: request.id, status: 'pending' })
        .update({
          status: 'rejected',
          resolved_at: trx.fn.now(3),
        });

      await trx('approval_decisions').insert({
        task_request_id: request.id,
        decided_by: actorCheck.userId,
        authority_source: auth.authoritySource,
        decision: 'rejected',
        decision_notes: input.decisionNotes,
      });

      await trx('task_audit_logs').insert({
        task_id: targetTask ? targetTask.id : null,
        task_request_id: request.id,
        actor_user_id: actorCheck.userId,
        action_type: 'request_rejected',
        before_json: JSON.stringify({ status: 'pending' }),
        after_json: JSON.stringify({
          status: 'rejected',
          authority_source: auth.authoritySource,
          decision_notes: input.decisionNotes,
          ...(request.request_type === CANONICAL_REQUEST_TYPES.TASK_CREATION &&
          reqPayload?.title
            ? { title: reqPayload.title }
            : {}),
        }),
      });

      const taskTitleLabel =
        targetTask?.title || reqPayload?.title || `Request #${request.id}`;
      await createNotification(trx, {
        recipientUserId: Number(request.requester_id),
        actorUserId: actorCheck.userId,
        notificationType: 'task_request_rejected',
        entityType: 'task_request',
        entityId: Number(request.id),
        idempotencyKey: `task_request_rejected:${request.id}:${request.requester_id}`,
        title: `Request rejected (${request.request_type})`,
        body: `Your ${request.request_type} request for "${taskTitleLabel}" was rejected.`,
      });

      const updatedRequestRow = await trx('task_requests')
        .select('*')
        .where({ id: request.id })
        .first();
      const [hydratedRequest] = await hydrateTaskRequests(trx, [
        updatedRequestRow,
      ]);

      return {
        ok: true,
        status: 200,
        request: hydratedRequest,
      };
    },
    { dbOverride },
  );
}

async function cancelTaskRequest(
  { actorUser, requestId, payload },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const requestIdCheck = parseRequestId(requestId);
  if (!requestIdCheck.ok) {
    return requestIdCheck;
  }

  const payloadCheck = validateCancelTaskRequestPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }
  const input = payloadCheck.value;

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const ctx = await loadAndLockTaskRequestContext(
        trx,
        lockTracker,
        requestIdCheck.value,
        actorCheck.userId,
      );
      if (!ctx.ok) {
        return ctx;
      }

      const {
        team,
        project,
        request,
        targetTask,
        actorTeamMembership,
        actorProjectMembership,
      } = ctx;

      if (
        !isActiveTeamMembership(actorTeamMembership, team.id) ||
        Number(actorTeamMembership.user_id) !== actorCheck.userId
      ) {
        return authFail(
          403,
          'FORBIDDEN',
          'Active team membership is required to cancel a request.',
        );
      }

      if (request.scope_type === 'project') {
        const teamLeaderActive = isActiveTeamLeader(actorTeamMembership, team.id);
        const projectMemberValid =
          Boolean(actorProjectMembership) &&
          actorProjectMembership.status === 'active' &&
          Number(actorProjectMembership.project_id) === Number(project.id) &&
          Number(actorProjectMembership.team_id) === Number(team.id) &&
          Number(actorProjectMembership.user_id) === actorCheck.userId;

        if (!projectMemberValid && !teamLeaderActive) {
          return authFail(
            403,
            'FORBIDDEN',
            'Active project membership is required to access this project request.',
          );
        }
      }

      if (Number(request.requester_id) !== actorCheck.userId) {
        return authFail(
          403,
          'FORBIDDEN',
          'Only the original requester may cancel their own task request.',
        );
      }

      if (request.status !== 'pending') {
        return authFail(
          409,
          'REQUEST_NOT_PENDING',
          'Only pending requests can be cancelled.',
        );
      }

      if (!isActiveTeam(team)) {
        return authFail(409, 'TEAM_ARCHIVED', 'This team is archived and read-only.');
      }

      if (request.scope_type === 'project' && !isActiveProject(project, team.id)) {
        return authFail(
          409,
          'PROJECT_ARCHIVED',
          'This project is archived and read-only.',
        );
      }

      const reqPayload = parseJsonSafe(request.payload_json, {});

      await trx('task_requests')
        .where({ id: request.id, status: 'pending' })
        .update({
          status: 'cancelled',
          resolved_at: trx.fn.now(3),
        });

      await trx('task_audit_logs').insert({
        task_id: targetTask ? targetTask.id : null,
        task_request_id: request.id,
        actor_user_id: actorCheck.userId,
        action_type: 'request_cancelled',
        before_json: JSON.stringify({ status: 'pending' }),
        after_json: JSON.stringify({
          status: 'cancelled',
          reason: input.reason || 'requester_cancelled',
          ...(request.request_type === CANONICAL_REQUEST_TYPES.TASK_CREATION &&
          reqPayload?.title
            ? { title: reqPayload.title }
            : {}),
        }),
      });

      const updatedRequestRow = await trx('task_requests')
        .select('*')
        .where({ id: request.id })
        .first();
      const [hydratedRequest] = await hydrateTaskRequests(trx, [
        updatedRequestRow,
      ]);

      return {
        ok: true,
        status: 200,
        request: hydratedRequest,
      };
    },
    { dbOverride },
  );
}

module.exports = {
  submitTeamTaskRequest,
  submitProjectTaskRequest,
  listTeamTaskRequests,
  listProjectTaskRequests,
  getTaskRequestById,
  approveTaskRequest,
  rejectTaskRequest,
  cancelTaskRequest,
};
