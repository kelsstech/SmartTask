const {
  TEAM_ROLES,
  authFail,
  evaluateDirectTaskReassignment,
  findProjectById,
  findTeamById,
  findActiveTeamMembership,
  findActiveProjectMembership,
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
const {
  getEffectiveLocalDate,
  isCollaborativeTaskOverdue,
  normalizeDueDateOutput,
  parseProjectId,
  parseTaskId,
  parseTeamId,
  resolveValidTimeZone,
  validateArchiveCollaborativeTaskPayload,
  validateCreateCollaborativeTaskPayload,
  validateDirectReassignmentPayload,
  validateListCollaborativeTasksQuery,
  validateProgressPayload,
  validateReopenCollaborativeTaskPayload,
  validateRestoreCollaborativeTaskPayload,
  validateUpdateCollaborativeTaskPayload,
} = require('../validators/collaborativeTaskValidators');
const { createNotification } = require('./notificationService');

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

function serializeAssignee(row) {
  if (!row) {
    return null;
  }
  return {
    userId: Number(row.assignee_user_id),
    username: row.assignee_username || null,
    displayName: row.assignee_display_name || null,
    assignedBy: Number(row.assigned_by),
    assignedAt: serializeIsoTimestamp(row.assigned_at),
    assignmentReason: row.assignment_reason ?? null,
  };
}

function serializeCompletionEvent(row) {
  return {
    id: Number(row.id),
    completedAt: serializeIsoTimestamp(row.completed_at),
    completedById: Number(row.completed_by),
    completedByName: row.completed_by_name || null,
    assigneeUserIdAtCompletion:
      row.assignee_user_id_at_completion === null ||
      row.assignee_user_id_at_completion === undefined
        ? null
        : Number(row.assignee_user_id_at_completion),
    previousProgress: Number(row.previous_progress),
  };
}

function serializeReopenEvent(row) {
  return {
    id: Number(row.id),
    reopenedAt: serializeIsoTimestamp(row.reopened_at),
    reopenedById: Number(row.reopened_by),
    reopenedByName: row.reopened_by_name || null,
    progress: Number(row.selected_progress),
    reason: row.reason,
  };
}

function parseJsonColumn(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

function serializeAuditLog(row) {
  return {
    id: Number(row.id),
    taskId: row.task_id === null || row.task_id === undefined ? null : Number(row.task_id),
    taskRequestId:
      row.task_request_id === null || row.task_request_id === undefined
        ? null
        : Number(row.task_request_id),
    actorUserId: Number(row.actor_user_id),
    actorName: row.actor_name || null,
    actionType: row.action_type,
    before: parseJsonColumn(row.before_json),
    after: parseJsonColumn(row.after_json),
    createdAt: serializeIsoTimestamp(row.created_at),
  };
}

function resolveScopeTimezone(scopeType, team, project = null) {
  if (scopeType === 'project') {
    return resolveValidTimeZone(project?.timezone || team?.timezone);
  }
  return resolveValidTimeZone(team?.timezone);
}

function serializeCollaborativeTask(
  taskRow,
  {
    effectiveTimezone,
    effectiveLocalDate,
    assignee = null,
    completionHistory = [],
    reopenHistory = [],
    auditHistory = [],
  },
) {
  const dueDate = normalizeDueDateOutput(taskRow.due_date);
  const isArchived = Boolean(taskRow.is_archived);
  const workflowStatus = taskRow.workflow_status;

  return {
    id: Number(taskRow.id),
    scopeType: taskRow.scope_type,
    teamId: Number(taskRow.team_id),
    projectId:
      taskRow.project_id === null || taskRow.project_id === undefined
        ? null
        : Number(taskRow.project_id),
    effectiveTimezone,
    title: taskRow.title,
    description: taskRow.description ?? '',
    status: workflowStatus,
    priority: taskRow.priority,
    progress: Number(taskRow.progress_percent),
    dueDate,
    isOverdue: isCollaborativeTaskOverdue(
      { dueDate, workflowStatus, isArchived },
      effectiveLocalDate,
    ),
    isArchived,
    archivedAt: serializeIsoTimestamp(taskRow.archived_at),
    archivedBy:
      taskRow.archived_by === null || taskRow.archived_by === undefined
        ? null
        : Number(taskRow.archived_by),
    completedAt: serializeIsoTimestamp(taskRow.completed_at),
    completedBy:
      taskRow.completed_by === null || taskRow.completed_by === undefined
        ? null
        : Number(taskRow.completed_by),
    sourceRequestId:
      taskRow.source_request_id === null || taskRow.source_request_id === undefined
        ? null
        : Number(taskRow.source_request_id),
    createdBy: Number(taskRow.created_by),
    createdAt: serializeIsoTimestamp(taskRow.created_at),
    updatedAt: serializeIsoTimestamp(taskRow.updated_at),
    assignee,
    completionHistory,
    reopenHistory,
    auditHistory,
  };
}

/**
 * Loads current assignments, completion history, reopen history, and audit logs
 * for a batch of task IDs in four bounded queries (no N+1 per-task queries).
 */
async function loadCollaborativeTaskHydrationMap(dbOrTrx, taskIds) {
  const assigneeByTaskId = new Map();
  const completionByTaskId = new Map();
  const reopenByTaskId = new Map();
  const auditByTaskId = new Map();

  if (!Array.isArray(taskIds) || taskIds.length === 0) {
    return {
      assigneeByTaskId,
      completionByTaskId,
      reopenByTaskId,
      auditByTaskId,
    };
  }

  const assignmentRows = await dbOrTrx('task_assignments as ta')
    .leftJoin('users as u', 'u.id', 'ta.assignee_user_id')
    .select(
      'ta.id',
      'ta.task_id',
      'ta.assignee_user_id',
      'ta.assigned_by',
      'ta.assigned_at',
      'ta.assignment_reason',
      'u.username as assignee_username',
      'u.display_name as assignee_display_name',
    )
    .where('ta.is_current', 1)
    .whereIn('ta.task_id', taskIds)
    .orderBy('ta.id', 'asc');

  for (const row of assignmentRows) {
    assigneeByTaskId.set(Number(row.task_id), serializeAssignee(row));
  }

  const completionRows = await dbOrTrx('task_completion_events as tce')
    .leftJoin('users as u', 'u.id', 'tce.completed_by')
    .select(
      'tce.id',
      'tce.task_id',
      'tce.completed_by',
      'tce.assignee_user_id_at_completion',
      'tce.previous_progress',
      'tce.completed_at',
      'u.display_name as completed_by_name',
    )
    .whereIn('tce.task_id', taskIds)
    .orderBy('tce.completed_at', 'asc')
    .orderBy('tce.id', 'asc');

  for (const row of completionRows) {
    const key = Number(row.task_id);
    if (!completionByTaskId.has(key)) {
      completionByTaskId.set(key, []);
    }
    completionByTaskId.get(key).push(serializeCompletionEvent(row));
  }

  const reopenRows = await dbOrTrx('task_reopen_events as tre')
    .leftJoin('users as u', 'u.id', 'tre.reopened_by')
    .select(
      'tre.id',
      'tre.task_id',
      'tre.reopened_by',
      'tre.selected_progress',
      'tre.reason',
      'tre.reopened_at',
      'u.display_name as reopened_by_name',
    )
    .whereIn('tre.task_id', taskIds)
    .orderBy('tre.reopened_at', 'asc')
    .orderBy('tre.id', 'asc');

  for (const row of reopenRows) {
    const key = Number(row.task_id);
    if (!reopenByTaskId.has(key)) {
      reopenByTaskId.set(key, []);
    }
    reopenByTaskId.get(key).push(serializeReopenEvent(row));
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
    .whereIn('tal.task_id', taskIds)
    .orderBy('tal.created_at', 'asc')
    .orderBy('tal.id', 'asc');

  for (const row of auditRows) {
    const key = Number(row.task_id);
    if (!auditByTaskId.has(key)) {
      auditByTaskId.set(key, []);
    }
    auditByTaskId.get(key).push(serializeAuditLog(row));
  }

  return {
    assigneeByTaskId,
    completionByTaskId,
    reopenByTaskId,
    auditByTaskId,
  };
}

async function hydrateSingleCollaborativeTask(
  dbOrTrx,
  taskRow,
  team,
  project = null,
  now = new Date(),
) {
  const effectiveTimezone = resolveScopeTimezone(taskRow.scope_type, team, project);
  const effectiveLocalDate = getEffectiveLocalDate(effectiveTimezone, now);
  const taskId = Number(taskRow.id);
  const {
    assigneeByTaskId,
    completionByTaskId,
    reopenByTaskId,
    auditByTaskId,
  } = await loadCollaborativeTaskHydrationMap(dbOrTrx, [taskId]);

  return serializeCollaborativeTask(taskRow, {
    effectiveTimezone,
    effectiveLocalDate,
    assignee: assigneeByTaskId.get(taskId) || null,
    completionHistory: completionByTaskId.get(taskId) || [],
    reopenHistory: reopenByTaskId.get(taskId) || [],
    auditHistory: auditByTaskId.get(taskId) || [],
  });
}

function validateAssigneeScopeEligibility({
  scopeType,
  candidateUserId,
  activeTeamMemberships,
  activeProjectMemberships = [],
}) {
  const teamMembership = activeTeamMemberships.find(
    (m) => Number(m.user_id) === Number(candidateUserId) && m.status === 'active',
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

/**
 * Acquires canonical top-down locks (`teams` -> `team_memberships` -> `projects` ->
 * `project_memberships` -> `tasks` -> `task_assignments` -> `task_requests`) for a
 * collaborative task after a preliminary non-locking scope lookup, then revalidates
 * scope consistency under lock.
 */
async function loadAndLockCollaborativeTaskContext(
  trx,
  lockTracker,
  taskId,
  actorUserId,
  {
    lockAllScopeMemberships = false,
    lockCurrentAssignment = false,
    lockPendingRequests = false,
  } = {},
) {
  const prelimTask = await trx('tasks')
    .select('id', 'scope_type', 'team_id', 'project_id')
    .where({ id: taskId })
    .first();

  if (
    !prelimTask ||
    (prelimTask.scope_type !== 'team' && prelimTask.scope_type !== 'project')
  ) {
    return authFail(404, 'TASK_NOT_FOUND', 'Collaborative task was not found.');
  }

  const team = await findTeamById(trx, Number(prelimTask.team_id), {
    lock: true,
    lockTracker,
  });
  if (!team) {
    return authFail(404, 'TASK_NOT_FOUND', 'Collaborative task was not found.');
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
      activeTeamMemberships.find((m) => Number(m.user_id) === actorUserId) || null;
  } else {
    actorTeamMembership = await findActiveTeamMembership(trx, team.id, actorUserId, {
      lock: true,
      lockTracker,
    });
    if (actorTeamMembership) {
      activeTeamMemberships = [actorTeamMembership];
    }
  }

  let project = null;
  let activeProjectMemberships = [];
  let actorProjectMembership = null;

  if (prelimTask.scope_type === 'project') {
    project = await findProjectById(trx, Number(prelimTask.project_id), {
      lock: true,
      lockTracker,
    });
    if (!project || Number(project.team_id) !== Number(team.id)) {
      return authFail(404, 'TASK_NOT_FOUND', 'Collaborative task was not found.');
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

  lockTracker.recordLock('tasks');
  const task = await trx('tasks')
    .select('*')
    .where({ id: prelimTask.id })
    .forUpdate()
    .first();

  if (
    !task ||
    task.scope_type !== prelimTask.scope_type ||
    Number(task.team_id) !== Number(team.id) ||
    (task.scope_type === 'project'
      ? Number(task.project_id) !== Number(project.id)
      : task.project_id !== null)
  ) {
    return authFail(404, 'TASK_NOT_FOUND', 'Collaborative task was not found.');
  }

  let currentAssignment = null;
  if (lockCurrentAssignment) {
    lockTracker.recordLock('task_assignments');
    currentAssignment = await trx('task_assignments')
      .select('*')
      .where({ task_id: task.id, is_current: 1 })
      .orderBy('id', 'asc')
      .forUpdate()
      .first();
  }

  let pendingRequests = [];
  if (lockPendingRequests) {
    lockTracker.recordLock('task_requests');
    pendingRequests = await trx('task_requests')
      .select('*')
      .where({
        team_id: team.id,
        task_id: task.id,
        status: 'pending',
      })
      .orderBy('id', 'asc')
      .forUpdate();
  }

  return {
    ok: true,
    team,
    project,
    task,
    activeTeamMemberships,
    actorTeamMembership,
    activeProjectMemberships,
    actorProjectMembership,
    currentAssignment: currentAssignment || null,
    pendingRequests,
  };
}

/**
 * Verifies Team Leader authority BEFORE returning archived-resource conflicts so
 * non-leader members always receive 403 rather than probing archive state.
 */
function authorizeTeamLeaderMutation({
  actorUserId,
  scopeType,
  team,
  project,
  actorTeamMembership,
  actorProjectMembership,
}) {
  const hasActiveTeam =
    isActiveTeamMembership(actorTeamMembership, team.id) &&
    Number(actorTeamMembership.user_id) === actorUserId;

  if (!hasActiveTeam) {
    return authFail(403, 'FORBIDDEN', 'Active team membership is required.');
  }

  const teamLeaderActive = isActiveTeamLeader(actorTeamMembership, team.id);
  if (scopeType === 'project') {
    const projectMemberValid =
      Boolean(actorProjectMembership) &&
      actorProjectMembership.status === 'active' &&
      Number(actorProjectMembership.project_id) === Number(project.id) &&
      Number(actorProjectMembership.team_id) === Number(team.id) &&
      Number(actorProjectMembership.user_id) === actorUserId &&
      (actorProjectMembership.team_membership_id === undefined ||
        Number(actorProjectMembership.team_membership_id) ===
          Number(actorTeamMembership.id));

    if (!projectMemberValid && !teamLeaderActive) {
      return authFail(
        403,
        'FORBIDDEN',
        'Active project membership is required to access this project.',
      );
    }
  }

  if (!teamLeaderActive) {
    return authFail(
      403,
      'TEAM_LEADER_REQUIRED',
      'Active Team Leader membership is required.',
    );
  }

  if (!isActiveTeam(team)) {
    return authFail(409, 'TEAM_ARCHIVED', 'This team is archived and read-only.');
  }

  if (scopeType === 'project' && !isActiveProject(project, team.id)) {
    return authFail(409, 'PROJECT_ARCHIVED', 'This project is archived and read-only.');
  }

  return { ok: true };
}

/**
 * Verifies current assignee or active Team Leader authority on operational task
 * actions (progress update, explicit completion, reopen), denying unauthorized actors
 * before checking archived state.
 */
function authorizeOperationalTaskActor({
  actorUserId,
  scopeType,
  team,
  project,
  actorTeamMembership,
  actorProjectMembership,
  currentAssignment,
}) {
  const hasActiveTeam =
    isActiveTeamMembership(actorTeamMembership, team.id) &&
    Number(actorTeamMembership.user_id) === actorUserId;

  if (!hasActiveTeam) {
    return authFail(403, 'FORBIDDEN', 'Active team membership is required.');
  }

  const teamLeaderActive = isActiveTeamLeader(actorTeamMembership, team.id);

  if (scopeType === 'project') {
    const projectMemberValid =
      Boolean(actorProjectMembership) &&
      actorProjectMembership.status === 'active' &&
      Number(actorProjectMembership.project_id) === Number(project.id) &&
      Number(actorProjectMembership.team_id) === Number(team.id) &&
      Number(actorProjectMembership.user_id) === actorUserId &&
      (actorProjectMembership.team_membership_id === undefined ||
        Number(actorProjectMembership.team_membership_id) ===
          Number(actorTeamMembership.id));

    if (!projectMemberValid && !teamLeaderActive) {
      return authFail(
        403,
        'FORBIDDEN',
        'Active project membership is required to access this project.',
      );
    }
  }

  const isCurrentAssignee =
    Boolean(currentAssignment) &&
    Number(currentAssignment.assignee_user_id) === actorUserId;

  if (!teamLeaderActive && !isCurrentAssignee) {
    return authFail(
      403,
      'TASK_ACTION_FORBIDDEN',
      'Only the current assignee or an active Team Leader may perform this action.',
    );
  }

  if (!isActiveTeam(team)) {
    return authFail(409, 'TEAM_ARCHIVED', 'This team is archived and read-only.');
  }

  if (scopeType === 'project' && !isActiveProject(project, team.id)) {
    return authFail(409, 'PROJECT_ARCHIVED', 'This project is archived and read-only.');
  }

  return { ok: true, isTeamLeader: teamLeaderActive, isCurrentAssignee };
}

async function createTeamTask(
  { actorUser, teamId, payload },
  { dbOverride = null, now = new Date() } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const teamIdCheck = parseTeamId(teamId);
  if (!teamIdCheck.ok) {
    return teamIdCheck;
  }

  const payloadCheck = validateCreateCollaborativeTaskPayload(payload, 'team');
  if (!payloadCheck.ok) {
    return payloadCheck;
  }

  const input = payloadCheck.value;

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
      const activeTeamMemberships = await trx('team_memberships')
        .select('*')
        .where({ team_id: team.id, status: 'active' })
        .orderBy('id', 'asc')
        .forUpdate();

      const actorTeamMembership =
        activeTeamMemberships.find(
          (m) => Number(m.user_id) === actorCheck.userId,
        ) || null;

      const auth = authorizeTeamLeaderMutation({
        actorUserId: actorCheck.userId,
        scopeType: 'team',
        team,
        project: null,
        actorTeamMembership,
        actorProjectMembership: null,
      });
      if (!auth.ok) {
        return auth;
      }

      if (input.assigneeUserId !== null) {
        const assigneeCheck = validateAssigneeScopeEligibility({
          scopeType: 'team',
          candidateUserId: input.assigneeUserId,
          activeTeamMemberships,
        });
        if (!assigneeCheck.ok) {
          return assigneeCheck;
        }
      }

      const [insertedId] = await trx('tasks').insert({
        scope_type: 'team',
        solo_workspace_id: null,
        team_id: team.id,
        project_id: null,
        title: input.title,
        description: input.description,
        priority: input.priority,
        workflow_status: 'pending',
        progress_percent: 0,
        due_date: input.dueDate,
        created_by: actorCheck.userId,
        source_request_id: null,
        is_archived: 0,
        archived_at: null,
        archived_by: null,
        completed_at: null,
        completed_by: null,
      });
      const taskId = Number(insertedId);

      if (input.assigneeUserId !== null) {
        await trx('task_assignments').insert({
          task_id: taskId,
          task_scope_type: 'team',
          assignee_user_id: input.assigneeUserId,
          assigned_by: actorCheck.userId,
          is_current: 1,
          assignment_reason: input.assignmentReason || 'initial_assignment',
          unassigned_at: null,
          unassigned_by: null,
        });

        if (Number(input.assigneeUserId) !== actorCheck.userId) {
          await createNotification(trx, {
            recipientUserId: Number(input.assigneeUserId),
            actorUserId: actorCheck.userId,
            notificationType: 'task_assigned',
            entityType: 'task',
            entityId: taskId,
            idempotencyKey: `task_assigned_create:${taskId}:${input.assigneeUserId}`,
            title: `New team task assigned: ${input.title}`,
            body: `You were assigned to "${input.title}" in team "${team.name}".`,
          });
        }
      }

      await trx('task_audit_logs').insert({
        task_id: taskId,
        task_request_id: null,
        actor_user_id: actorCheck.userId,
        action_type: 'created',
        before_json: null,
        after_json: JSON.stringify({
          scope_type: 'team',
          team_id: Number(team.id),
          project_id: null,
          title: input.title,
          priority: input.priority,
          due_date: input.dueDate,
          assignee_user_id: input.assigneeUserId,
        }),
      });

      const createdRow = await trx('tasks').select('*').where({ id: taskId }).first();
      const task = await hydrateSingleCollaborativeTask(
        trx,
        createdRow,
        team,
        null,
        now,
      );
      return {
        ok: true,
        status: 201,
        task,
      };
    },
    { dbOverride },
  );
}

async function createProjectTask(
  { actorUser, projectId, payload },
  { dbOverride = null, now = new Date() } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const projectIdCheck = parseProjectId(projectId);
  if (!projectIdCheck.ok) {
    return projectIdCheck;
  }

  const payloadCheck = validateCreateCollaborativeTaskPayload(payload, 'project');
  if (!payloadCheck.ok) {
    return payloadCheck;
  }

  const input = payloadCheck.value;

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const prelimProject = await trx('projects')
        .select('id', 'team_id')
        .where({ id: projectIdCheck.value })
        .first();
      if (!prelimProject) {
        return authFail(404, 'PROJECT_NOT_FOUND', 'Project was not found.');
      }

      const team = await findTeamById(trx, Number(prelimProject.team_id), {
        lock: true,
        lockTracker,
      });
      if (!team) {
        return authFail(404, 'PROJECT_NOT_FOUND', 'Project was not found.');
      }

      lockTracker.recordLock('team_memberships');
      const activeTeamMemberships = await trx('team_memberships')
        .select('*')
        .where({ team_id: team.id, status: 'active' })
        .orderBy('id', 'asc')
        .forUpdate();

      const project = await findProjectById(trx, projectIdCheck.value, {
        lock: true,
        lockTracker,
      });
      if (!project || Number(project.team_id) !== Number(team.id)) {
        return authFail(404, 'PROJECT_NOT_FOUND', 'Project was not found.');
      }

      lockTracker.recordLock('project_memberships');
      const activeProjectMemberships = await trx('project_memberships')
        .select('*')
        .where({ project_id: project.id, team_id: team.id, status: 'active' })
        .orderBy('id', 'asc')
        .forUpdate();

      const actorTeamMembership =
        activeTeamMemberships.find(
          (m) => Number(m.user_id) === actorCheck.userId,
        ) || null;
      const actorProjectMembership =
        activeProjectMemberships.find(
          (m) => Number(m.user_id) === actorCheck.userId,
        ) || null;

      const auth = authorizeTeamLeaderMutation({
        actorUserId: actorCheck.userId,
        scopeType: 'project',
        team,
        project,
        actorTeamMembership,
        actorProjectMembership,
      });
      if (!auth.ok) {
        return auth;
      }

      if (input.assigneeUserId !== null) {
        const assigneeCheck = validateAssigneeScopeEligibility({
          scopeType: 'project',
          candidateUserId: input.assigneeUserId,
          activeTeamMemberships,
          activeProjectMemberships,
        });
        if (!assigneeCheck.ok) {
          return assigneeCheck;
        }
      }

      const [insertedId] = await trx('tasks').insert({
        scope_type: 'project',
        solo_workspace_id: null,
        team_id: team.id,
        project_id: project.id,
        title: input.title,
        description: input.description,
        priority: input.priority,
        workflow_status: 'pending',
        progress_percent: 0,
        due_date: input.dueDate,
        created_by: actorCheck.userId,
        source_request_id: null,
        is_archived: 0,
        archived_at: null,
        archived_by: null,
        completed_at: null,
        completed_by: null,
      });
      const taskId = Number(insertedId);

      if (input.assigneeUserId !== null) {
        await trx('task_assignments').insert({
          task_id: taskId,
          task_scope_type: 'project',
          assignee_user_id: input.assigneeUserId,
          assigned_by: actorCheck.userId,
          is_current: 1,
          assignment_reason: input.assignmentReason || 'initial_assignment',
          unassigned_at: null,
          unassigned_by: null,
        });

        if (Number(input.assigneeUserId) !== actorCheck.userId) {
          await createNotification(trx, {
            recipientUserId: Number(input.assigneeUserId),
            actorUserId: actorCheck.userId,
            notificationType: 'task_assigned',
            entityType: 'task',
            entityId: taskId,
            idempotencyKey: `task_assigned_create:${taskId}:${input.assigneeUserId}`,
            title: `New project task assigned: ${input.title}`,
            body: `You were assigned to "${input.title}" in project "${project.name}".`,
          });
        }
      }

      await trx('task_audit_logs').insert({
        task_id: taskId,
        task_request_id: null,
        actor_user_id: actorCheck.userId,
        action_type: 'created',
        before_json: null,
        after_json: JSON.stringify({
          scope_type: 'project',
          team_id: Number(team.id),
          project_id: Number(project.id),
          title: input.title,
          priority: input.priority,
          due_date: input.dueDate,
          assignee_user_id: input.assigneeUserId,
        }),
      });

      const createdRow = await trx('tasks').select('*').where({ id: taskId }).first();
      const task = await hydrateSingleCollaborativeTask(
        trx,
        createdRow,
        team,
        project,
        now,
      );
      return {
        ok: true,
        status: 201,
        task,
      };
    },
    { dbOverride },
  );
}

function applyListFilters(tasks, filters) {
  return tasks.filter((task) => {
    if (filters.assigneeUserId === 'unassigned') {
      if (task.assignee !== null) {
        return false;
      }
    } else if (filters.assigneeUserId !== null) {
      if (!task.assignee || task.assignee.userId !== filters.assigneeUserId) {
        return false;
      }
    }

    if (filters.overdue !== null && task.isOverdue !== filters.overdue) {
      return false;
    }

    if (filters.search) {
      const needle = filters.search.toLowerCase();
      const titleMatch = task.title.toLowerCase().includes(needle);
      const descMatch = (task.description || '').toLowerCase().includes(needle);
      if (!titleMatch && !descMatch) {
        return false;
      }
    }

    return true;
  });
}

async function listTeamTasks(
  { actorUser, teamId, query = {} },
  { dbOverride = null, now = new Date() } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const teamIdCheck = parseTeamId(teamId);
  if (!teamIdCheck.ok) {
    return teamIdCheck;
  }

  const queryCheck = validateListCollaborativeTasksQuery(query);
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

      const { team, teamId: resolvedTeamId } = auth.authContext;
      const whereClause = {
        scope_type: 'team',
        team_id: resolvedTeamId,
        project_id: null,
      };
      if (!filters.includeArchived) {
        whereClause.is_archived = 0;
      }
      if (filters.status) {
        whereClause.workflow_status = filters.status;
      }
      if (filters.priority) {
        whereClause.priority = filters.priority;
      }

      const taskRows = await db('tasks')
        .select('*')
        .where(whereClause)
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc');

      const effectiveTimezone = resolveScopeTimezone('team', team, null);
      const effectiveLocalDate = getEffectiveLocalDate(effectiveTimezone, now);
      const taskIds = taskRows.map((r) => Number(r.id));
      const {
        assigneeByTaskId,
        completionByTaskId,
        reopenByTaskId,
        auditByTaskId,
      } = await loadCollaborativeTaskHydrationMap(db, taskIds);

      const hydrated = taskRows.map((row) => {
        const id = Number(row.id);
        return serializeCollaborativeTask(row, {
          effectiveTimezone,
          effectiveLocalDate,
          assignee: assigneeByTaskId.get(id) || null,
          completionHistory: completionByTaskId.get(id) || [],
          reopenHistory: reopenByTaskId.get(id) || [],
          auditHistory: auditByTaskId.get(id) || [],
        });
      });

      return {
        ok: true,
        status: 200,
        scope: {
          scopeType: 'team',
          teamId: resolvedTeamId,
          projectId: null,
          effectiveTimezone,
          effectiveLocalDate,
        },
        tasks: applyListFilters(hydrated, filters),
      };
    },
    { dbOverride },
  );
}

async function listProjectTasks(
  { actorUser, projectId, query = {} },
  { dbOverride = null, now = new Date() } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const projectIdCheck = parseProjectId(projectId);
  if (!projectIdCheck.ok) {
    return projectIdCheck;
  }

  const queryCheck = validateListCollaborativeTasksQuery(query);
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

      const { team, project, teamId, projectId: resolvedProjectId } =
        auth.authContext;
      const whereClause = {
        scope_type: 'project',
        team_id: teamId,
        project_id: resolvedProjectId,
      };
      if (!filters.includeArchived) {
        whereClause.is_archived = 0;
      }
      if (filters.status) {
        whereClause.workflow_status = filters.status;
      }
      if (filters.priority) {
        whereClause.priority = filters.priority;
      }

      const taskRows = await db('tasks')
        .select('*')
        .where(whereClause)
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc');

      const effectiveTimezone = resolveScopeTimezone('project', team, project);
      const effectiveLocalDate = getEffectiveLocalDate(effectiveTimezone, now);
      const taskIds = taskRows.map((r) => Number(r.id));
      const {
        assigneeByTaskId,
        completionByTaskId,
        reopenByTaskId,
        auditByTaskId,
      } = await loadCollaborativeTaskHydrationMap(db, taskIds);

      const hydrated = taskRows.map((row) => {
        const id = Number(row.id);
        return serializeCollaborativeTask(row, {
          effectiveTimezone,
          effectiveLocalDate,
          assignee: assigneeByTaskId.get(id) || null,
          completionHistory: completionByTaskId.get(id) || [],
          reopenHistory: reopenByTaskId.get(id) || [],
          auditHistory: auditByTaskId.get(id) || [],
        });
      });

      return {
        ok: true,
        status: 200,
        scope: {
          scopeType: 'project',
          teamId,
          projectId: resolvedProjectId,
          effectiveTimezone,
          effectiveLocalDate,
        },
        tasks: applyListFilters(hydrated, filters),
      };
    },
    { dbOverride },
  );
}

async function getCollaborativeTaskById(
  { actorUser, taskId },
  { dbOverride = null, now = new Date() } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const taskIdCheck = parseTaskId(taskId);
  if (!taskIdCheck.ok) {
    return taskIdCheck;
  }

  return runReadAuthorization(
    async (db) => {
      const taskRow = await db('tasks')
        .select('*')
        .where({ id: taskIdCheck.value })
        .first();

      if (
        !taskRow ||
        (taskRow.scope_type !== 'team' && taskRow.scope_type !== 'project')
      ) {
        return authFail(404, 'TASK_NOT_FOUND', 'Collaborative task was not found.');
      }

      if (taskRow.scope_type === 'team') {
        const auth = await verifyTeamAccess(db, {
          actorUser,
          teamId: taskRow.team_id,
          concealUnauthorized: false,
          lock: false,
        });
        if (!auth.ok) {
          return auth;
        }
        const task = await hydrateSingleCollaborativeTask(
          db,
          taskRow,
          auth.authContext.team,
          null,
          now,
        );
        return { ok: true, status: 200, task };
      }

      const auth = await verifyProjectAccess(db, {
        actorUser,
        projectId: taskRow.project_id,
        teamId: taskRow.team_id,
        allowTeamLeader: true,
        concealUnauthorized: false,
        lock: false,
      });
      if (!auth.ok) {
        return auth;
      }

      const task = await hydrateSingleCollaborativeTask(
        db,
        taskRow,
        auth.authContext.team,
        auth.authContext.project,
        now,
      );
      return { ok: true, status: 200, task };
    },
    { dbOverride },
  );
}

async function updateCollaborativeTaskDetails(
  { actorUser, taskId, payload },
  { dbOverride = null, now = new Date() } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const taskIdCheck = parseTaskId(taskId);
  if (!taskIdCheck.ok) {
    return taskIdCheck;
  }

  const payloadCheck = validateUpdateCollaborativeTaskPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }
  const updates = payloadCheck.value;

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const ctx = await loadAndLockCollaborativeTaskContext(
        trx,
        lockTracker,
        taskIdCheck.value,
        actorCheck.userId,
      );
      if (!ctx.ok) {
        return ctx;
      }

      const { team, project, task, actorTeamMembership, actorProjectMembership } =
        ctx;
      const auth = authorizeTeamLeaderMutation({
        actorUserId: actorCheck.userId,
        scopeType: task.scope_type,
        team,
        project,
        actorTeamMembership,
        actorProjectMembership,
      });
      if (!auth.ok) {
        return auth;
      }

      if (task.is_archived) {
        return authFail(
          409,
          'TASK_ARCHIVED',
          'Archived collaborative tasks cannot be edited.',
        );
      }

      const dbUpdates = {};
      const beforeSnapshot = {};
      const afterSnapshot = {};

      if (Object.prototype.hasOwnProperty.call(updates, 'title')) {
        beforeSnapshot.title = task.title;
        afterSnapshot.title = updates.title;
        dbUpdates.title = updates.title;
      }
      if (Object.prototype.hasOwnProperty.call(updates, 'description')) {
        beforeSnapshot.description = task.description ?? null;
        afterSnapshot.description = updates.description;
        dbUpdates.description = updates.description;
      }
      if (Object.prototype.hasOwnProperty.call(updates, 'priority')) {
        beforeSnapshot.priority = task.priority;
        afterSnapshot.priority = updates.priority;
        dbUpdates.priority = updates.priority;
      }
      if (Object.prototype.hasOwnProperty.call(updates, 'dueDate')) {
        beforeSnapshot.due_date = normalizeDueDateOutput(task.due_date);
        afterSnapshot.due_date = updates.dueDate;
        dbUpdates.due_date = updates.dueDate;
      }

      await trx('tasks')
        .where({ id: task.id })
        .update({
          ...dbUpdates,
          updated_at: trx.fn.now(3),
        });

      await trx('task_audit_logs').insert({
        task_id: task.id,
        task_request_id: null,
        actor_user_id: actorCheck.userId,
        action_type: 'details_updated',
        before_json: JSON.stringify(beforeSnapshot),
        after_json: JSON.stringify(afterSnapshot),
      });

      const updatedRow = await trx('tasks').select('*').where({ id: task.id }).first();
      const hydrated = await hydrateSingleCollaborativeTask(
        trx,
        updatedRow,
        team,
        project,
        now,
      );
      return { ok: true, status: 200, task: hydrated };
    },
    { dbOverride },
  );
}

async function reassignCollaborativeTask(
  { actorUser, taskId, payload },
  { dbOverride = null, now = new Date() } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const taskIdCheck = parseTaskId(taskId);
  if (!taskIdCheck.ok) {
    return taskIdCheck;
  }

  const payloadCheck = validateDirectReassignmentPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }
  const { assigneeUserId, reason } = payloadCheck.value;

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const ctx = await loadAndLockCollaborativeTaskContext(
        trx,
        lockTracker,
        taskIdCheck.value,
        actorCheck.userId,
        {
          lockAllScopeMemberships: true,
          lockCurrentAssignment: true,
        },
      );
      if (!ctx.ok) {
        return ctx;
      }

      const {
        team,
        project,
        task,
        activeTeamMemberships,
        actorTeamMembership,
        activeProjectMemberships,
        currentAssignment,
      } = ctx;

      const auth = evaluateDirectTaskReassignment({
        actorUser,
        team,
        teamMembership: actorTeamMembership,
        project,
        task,
      });
      if (!auth.ok) {
        return auth;
      }

      const assigneeCheck = validateAssigneeScopeEligibility({
        scopeType: task.scope_type,
        candidateUserId: assigneeUserId,
        activeTeamMemberships,
        activeProjectMemberships,
      });
      if (!assigneeCheck.ok) {
        return assigneeCheck;
      }

      if (
        currentAssignment &&
        Number(currentAssignment.assignee_user_id) === assigneeUserId
      ) {
        const hydrated = await hydrateSingleCollaborativeTask(
          trx,
          task,
          team,
          project,
          now,
        );
        return { ok: true, status: 200, task: hydrated };
      }

      if (currentAssignment) {
        await trx('task_assignments')
          .where({
            id: currentAssignment.id,
            task_id: task.id,
            is_current: 1,
          })
          .update({
            is_current: 0,
            unassigned_at: trx.fn.now(3),
            unassigned_by: actorCheck.userId,
          });
      }

      const assignmentReason =
        reason || (currentAssignment ? 'direct_reassignment' : 'direct_assignment');

      const [insertedAssignmentId] = await trx('task_assignments').insert({
        task_id: task.id,
        task_scope_type: task.scope_type,
        assignee_user_id: assigneeUserId,
        assigned_by: actorCheck.userId,
        is_current: 1,
        assignment_reason: assignmentReason,
        unassigned_at: null,
        unassigned_by: null,
      });

      await trx('task_audit_logs').insert({
        task_id: task.id,
        task_request_id: null,
        actor_user_id: actorCheck.userId,
        action_type: currentAssignment ? 'reassigned' : 'assigned',
        before_json: JSON.stringify({
          assignee_user_id: currentAssignment
            ? Number(currentAssignment.assignee_user_id)
            : null,
        }),
        after_json: JSON.stringify({
          assignee_user_id: assigneeUserId,
          assignment_reason: assignmentReason,
        }),
      });

      if (Number(assigneeUserId) !== actorCheck.userId) {
        await createNotification(trx, {
          recipientUserId: Number(assigneeUserId),
          actorUserId: actorCheck.userId,
          notificationType: currentAssignment ? 'task_reassigned' : 'task_assigned',
          entityType: 'task',
          entityId: Number(task.id),
          idempotencyKey: `task_reassigned_direct:${task.id}:${Number(insertedAssignmentId)}:${assigneeUserId}`,
          title: `Task assigned: ${task.title}`,
          body: `You were assigned to "${task.title}".`,
        });
      }

      const hydrated = await hydrateSingleCollaborativeTask(
        trx,
        task,
        team,
        project,
        now,
      );
      return { ok: true, status: 200, task: hydrated };
    },
    { dbOverride },
  );
}

async function updateCollaborativeTaskProgress(
  { actorUser, taskId, payload },
  { dbOverride = null, now = new Date() } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const taskIdCheck = parseTaskId(taskId);
  if (!taskIdCheck.ok) {
    return taskIdCheck;
  }

  const progressCheck = validateProgressPayload(payload);
  if (!progressCheck.ok) {
    return progressCheck;
  }

  const nextProgress = progressCheck.value;
  const nextStatus = nextProgress === 0 ? 'pending' : 'in_progress';

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const ctx = await loadAndLockCollaborativeTaskContext(
        trx,
        lockTracker,
        taskIdCheck.value,
        actorCheck.userId,
        { lockCurrentAssignment: true },
      );
      if (!ctx.ok) {
        return ctx;
      }

      const {
        team,
        project,
        task,
        actorTeamMembership,
        actorProjectMembership,
        currentAssignment,
      } = ctx;

      const auth = authorizeOperationalTaskActor({
        actorUserId: actorCheck.userId,
        scopeType: task.scope_type,
        team,
        project,
        actorTeamMembership,
        actorProjectMembership,
        currentAssignment,
      });
      if (!auth.ok) {
        return auth;
      }

      if (task.is_archived) {
        return authFail(
          409,
          'TASK_ARCHIVED',
          'Cannot update progress on an archived task.',
        );
      }

      if (task.workflow_status === 'completed') {
        return authFail(
          409,
          'TASK_ALREADY_COMPLETED',
          'Completed tasks must be explicitly reopened before updating progress.',
        );
      }

      const previousProgress = Number(task.progress_percent);
      const previousStatus = task.workflow_status;

      await trx('tasks')
        .where({ id: task.id })
        .update({
          progress_percent: nextProgress,
          workflow_status: nextStatus,
          updated_at: trx.fn.now(3),
        });

      await trx('task_audit_logs').insert({
        task_id: task.id,
        task_request_id: null,
        actor_user_id: actorCheck.userId,
        action_type: 'progress_updated',
        before_json: JSON.stringify({
          workflow_status: previousStatus,
          progress_percent: previousProgress,
        }),
        after_json: JSON.stringify({
          workflow_status: nextStatus,
          progress_percent: nextProgress,
        }),
      });

      const updatedRow = await trx('tasks').select('*').where({ id: task.id }).first();
      const hydrated = await hydrateSingleCollaborativeTask(
        trx,
        updatedRow,
        team,
        project,
        now,
      );
      return { ok: true, status: 200, task: hydrated };
    },
    { dbOverride },
  );
}

async function completeCollaborativeTask(
  { actorUser, taskId },
  { dbOverride = null, now = new Date() } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const taskIdCheck = parseTaskId(taskId);
  if (!taskIdCheck.ok) {
    return taskIdCheck;
  }

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const ctx = await loadAndLockCollaborativeTaskContext(
        trx,
        lockTracker,
        taskIdCheck.value,
        actorCheck.userId,
        { lockCurrentAssignment: true },
      );
      if (!ctx.ok) {
        return ctx;
      }

      const {
        team,
        project,
        task,
        actorTeamMembership,
        actorProjectMembership,
        currentAssignment,
      } = ctx;

      const auth = authorizeOperationalTaskActor({
        actorUserId: actorCheck.userId,
        scopeType: task.scope_type,
        team,
        project,
        actorTeamMembership,
        actorProjectMembership,
        currentAssignment,
      });
      if (!auth.ok) {
        return auth;
      }

      if (task.is_archived) {
        return authFail(409, 'TASK_ARCHIVED', 'Cannot complete an archived task.');
      }

      if (task.workflow_status === 'completed') {
        return authFail(409, 'TASK_ALREADY_COMPLETED', 'Task is already completed.');
      }

      const openPrerequisite = await trx('task_dependencies as td')
        .innerJoin('tasks as pt', 'pt.id', 'td.prerequisite_task_id')
        .select('pt.id', 'pt.workflow_status')
        .where('td.task_id', task.id)
        .where('pt.is_archived', 0)
        .whereNot('pt.workflow_status', 'completed')
        .first();

      if (openPrerequisite) {
        return authFail(
          409,
          'DEPENDENCY_BLOCKED',
          'Complete or archive all prerequisite tasks before completing this task.',
        );
      }

      const previousProgress = Number(task.progress_percent);
      const previousStatus = task.workflow_status;
      const assigneeAtCompletion = currentAssignment
        ? Number(currentAssignment.assignee_user_id)
        : null;

      await trx('tasks')
        .where({ id: task.id })
        .update({
          progress_percent: 100,
          workflow_status: 'completed',
          completed_at: trx.fn.now(3),
          completed_by: actorCheck.userId,
          updated_at: trx.fn.now(3),
        });

      await trx('task_completion_events').insert({
        task_id: task.id,
        completed_by: actorCheck.userId,
        assignee_user_id_at_completion: assigneeAtCompletion,
        previous_progress: previousProgress,
      });

      await trx('task_audit_logs').insert({
        task_id: task.id,
        task_request_id: null,
        actor_user_id: actorCheck.userId,
        action_type: 'completed',
        before_json: JSON.stringify({
          workflow_status: previousStatus,
          progress_percent: previousProgress,
        }),
        after_json: JSON.stringify({
          workflow_status: 'completed',
          progress_percent: 100,
          completed_by: actorCheck.userId,
          assignee_user_id_at_completion: assigneeAtCompletion,
        }),
      });

      const updatedRow = await trx('tasks').select('*').where({ id: task.id }).first();
      const hydrated = await hydrateSingleCollaborativeTask(
        trx,
        updatedRow,
        team,
        project,
        now,
      );
      return { ok: true, status: 200, task: hydrated };
    },
    { dbOverride },
  );
}

async function reopenCollaborativeTask(
  { actorUser, taskId, payload },
  { dbOverride = null, now = new Date() } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const taskIdCheck = parseTaskId(taskId);
  if (!taskIdCheck.ok) {
    return taskIdCheck;
  }

  const reopenCheck = validateReopenCollaborativeTaskPayload(payload);
  if (!reopenCheck.ok) {
    return reopenCheck;
  }
  const { progress: selectedProgress, reason } = reopenCheck.value;

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const ctx = await loadAndLockCollaborativeTaskContext(
        trx,
        lockTracker,
        taskIdCheck.value,
        actorCheck.userId,
        { lockCurrentAssignment: true },
      );
      if (!ctx.ok) {
        return ctx;
      }

      const {
        team,
        project,
        task,
        actorTeamMembership,
        actorProjectMembership,
        currentAssignment,
      } = ctx;

      const auth = authorizeOperationalTaskActor({
        actorUserId: actorCheck.userId,
        scopeType: task.scope_type,
        team,
        project,
        actorTeamMembership,
        actorProjectMembership,
        currentAssignment,
      });
      if (!auth.ok) {
        return auth;
      }

      if (task.is_archived) {
        return authFail(409, 'TASK_ARCHIVED', 'Archived tasks cannot be reopened.');
      }

      if (task.workflow_status !== 'completed') {
        return authFail(
          409,
          'TASK_NOT_COMPLETED',
          'Only completed tasks can be reopened.',
        );
      }

      // Preserve existing due_date and prior completion/reopen event history.
      await trx('tasks')
        .where({ id: task.id })
        .update({
          workflow_status: 'in_progress',
          progress_percent: selectedProgress,
          completed_at: null,
          completed_by: null,
          updated_at: trx.fn.now(3),
        });

      await trx('task_reopen_events').insert({
        task_id: task.id,
        reopened_by: actorCheck.userId,
        selected_progress: selectedProgress,
        reason,
      });

      await trx('task_audit_logs').insert({
        task_id: task.id,
        task_request_id: null,
        actor_user_id: actorCheck.userId,
        action_type: 'reopened',
        before_json: JSON.stringify({
          workflow_status: 'completed',
          progress_percent: Number(task.progress_percent),
        }),
        after_json: JSON.stringify({
          workflow_status: 'in_progress',
          progress_percent: selectedProgress,
          reason,
        }),
      });

      const updatedRow = await trx('tasks').select('*').where({ id: task.id }).first();
      const hydrated = await hydrateSingleCollaborativeTask(
        trx,
        updatedRow,
        team,
        project,
        now,
      );
      return { ok: true, status: 200, task: hydrated };
    },
    { dbOverride },
  );
}

async function archiveCollaborativeTask(
  { actorUser, taskId, payload },
  { dbOverride = null, now = new Date() } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const taskIdCheck = parseTaskId(taskId);
  if (!taskIdCheck.ok) {
    return taskIdCheck;
  }

  const payloadCheck = validateArchiveCollaborativeTaskPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const ctx = await loadAndLockCollaborativeTaskContext(
        trx,
        lockTracker,
        taskIdCheck.value,
        actorCheck.userId,
        { lockPendingRequests: true },
      );
      if (!ctx.ok) {
        return ctx;
      }

      const {
        team,
        project,
        task,
        actorTeamMembership,
        actorProjectMembership,
        pendingRequests,
      } = ctx;

      const auth = authorizeTeamLeaderMutation({
        actorUserId: actorCheck.userId,
        scopeType: task.scope_type,
        team,
        project,
        actorTeamMembership,
        actorProjectMembership,
      });
      if (!auth.ok) {
        return auth;
      }

      if (task.is_archived) {
        const hydrated = await hydrateSingleCollaborativeTask(
          trx,
          task,
          team,
          project,
          now,
        );
        return { ok: true, status: 200, task: hydrated, cancelledRequestIds: [] };
      }

      await trx('tasks')
        .where({ id: task.id })
        .update({
          is_archived: 1,
          archived_at: trx.fn.now(3),
          archived_by: actorCheck.userId,
          updated_at: trx.fn.now(3),
        });

      const cancelledRequestIds = [];
      for (const reqRow of pendingRequests) {
        await trx('task_requests')
          .where({ id: reqRow.id, status: 'pending' })
          .update({
            status: 'cancelled',
            resolved_at: trx.fn.now(3),
          });

        await trx('task_audit_logs').insert({
          task_id: task.id,
          task_request_id: reqRow.id,
          actor_user_id: actorCheck.userId,
          action_type: 'request_cancelled_task_archived',
          before_json: JSON.stringify({
            status: 'pending',
            request_type: reqRow.request_type,
          }),
          after_json: JSON.stringify({
            status: 'cancelled',
            reason: 'task_archived',
          }),
        });

        cancelledRequestIds.push(Number(reqRow.id));

        if (Number(reqRow.requester_id) !== actorCheck.userId) {
          await createNotification(trx, {
            recipientUserId: Number(reqRow.requester_id),
            actorUserId: actorCheck.userId,
            notificationType: 'task_request_cancelled',
            entityType: 'task_request',
            entityId: Number(reqRow.id),
            idempotencyKey: `task_request_cancelled_archived:${reqRow.id}:${reqRow.requester_id}`,
            title: 'Task request cancelled',
            body: `Your pending ${reqRow.request_type} request for "${task.title}" was cancelled because the task was archived.`,
          });
        }
      }

      await trx('task_audit_logs').insert({
        task_id: task.id,
        task_request_id: null,
        actor_user_id: actorCheck.userId,
        action_type: 'archived',
        before_json: JSON.stringify({ is_archived: 0 }),
        after_json: JSON.stringify({
          is_archived: 1,
          archived_by: actorCheck.userId,
          cancelled_request_ids: cancelledRequestIds,
        }),
      });

      const updatedRow = await trx('tasks').select('*').where({ id: task.id }).first();
      const hydrated = await hydrateSingleCollaborativeTask(
        trx,
        updatedRow,
        team,
        project,
        now,
      );
      return {
        ok: true,
        status: 200,
        task: hydrated,
        cancelledRequestIds,
      };
    },
    { dbOverride },
  );
}

async function restoreCollaborativeTask(
  { actorUser, taskId, payload },
  { dbOverride = null, now = new Date() } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const taskIdCheck = parseTaskId(taskId);
  if (!taskIdCheck.ok) {
    return taskIdCheck;
  }

  const payloadCheck = validateRestoreCollaborativeTaskPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }
  const { replacementAssigneeUserId, reason } = payloadCheck.value;

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const ctx = await loadAndLockCollaborativeTaskContext(
        trx,
        lockTracker,
        taskIdCheck.value,
        actorCheck.userId,
        {
          lockAllScopeMemberships: true,
          lockCurrentAssignment: true,
        },
      );
      if (!ctx.ok) {
        return ctx;
      }

      const {
        team,
        project,
        task,
        activeTeamMemberships,
        actorTeamMembership,
        activeProjectMemberships,
        actorProjectMembership,
        currentAssignment,
      } = ctx;

      const auth = authorizeTeamLeaderMutation({
        actorUserId: actorCheck.userId,
        scopeType: task.scope_type,
        team,
        project,
        actorTeamMembership,
        actorProjectMembership,
      });
      if (!auth.ok) {
        return auth;
      }

      if (!task.is_archived) {
        const hydrated = await hydrateSingleCollaborativeTask(
          trx,
          task,
          team,
          project,
          now,
        );
        return { ok: true, status: 200, task: hydrated };
      }

      let finalAssigneeUserId = currentAssignment
        ? Number(currentAssignment.assignee_user_id)
        : null;

      if (replacementAssigneeUserId !== null) {
        const replacementCheck = validateAssigneeScopeEligibility({
          scopeType: task.scope_type,
          candidateUserId: replacementAssigneeUserId,
          activeTeamMemberships,
          activeProjectMemberships,
        });
        if (!replacementCheck.ok) {
          return replacementCheck;
        }

        if (finalAssigneeUserId !== replacementAssigneeUserId) {
          if (currentAssignment) {
            await trx('task_assignments')
              .where({
                id: currentAssignment.id,
                task_id: task.id,
                is_current: 1,
              })
              .update({
                is_current: 0,
                unassigned_at: trx.fn.now(3),
                unassigned_by: actorCheck.userId,
              });
          }

          const handoverReason = reason || 'restore_handover';
          await trx('task_assignments').insert({
            task_id: task.id,
            task_scope_type: task.scope_type,
            assignee_user_id: replacementAssigneeUserId,
            assigned_by: actorCheck.userId,
            is_current: 1,
            assignment_reason: handoverReason,
            unassigned_at: null,
            unassigned_by: null,
          });

          await trx('task_audit_logs').insert({
            task_id: task.id,
            task_request_id: null,
            actor_user_id: actorCheck.userId,
            action_type: currentAssignment ? 'reassigned' : 'assigned',
            before_json: JSON.stringify({
              assignee_user_id: finalAssigneeUserId,
            }),
            after_json: JSON.stringify({
              assignee_user_id: replacementAssigneeUserId,
              assignment_reason: handoverReason,
            }),
          });

          finalAssigneeUserId = replacementAssigneeUserId;
        }
      } else if (finalAssigneeUserId !== null) {
        const currentAssigneeEligibility = validateAssigneeScopeEligibility({
          scopeType: task.scope_type,
          candidateUserId: finalAssigneeUserId,
          activeTeamMemberships,
          activeProjectMemberships,
        });
        if (!currentAssigneeEligibility.ok) {
          return authFail(
            409,
            'ASSIGNEE_HANDOVER_REQUIRED',
            'Current assignee is no longer an active eligible member in this scope. Provide replacementAssigneeUserId to restore this task.',
          );
        }
      }

      await trx('tasks')
        .where({ id: task.id })
        .update({
          is_archived: 0,
          archived_at: null,
          archived_by: null,
          updated_at: trx.fn.now(3),
        });

      await trx('task_audit_logs').insert({
        task_id: task.id,
        task_request_id: null,
        actor_user_id: actorCheck.userId,
        action_type: 'restored',
        before_json: JSON.stringify({
          is_archived: 1,
          archived_by:
            task.archived_by === null || task.archived_by === undefined
              ? null
              : Number(task.archived_by),
        }),
        after_json: JSON.stringify({
          is_archived: 0,
          restored_by: actorCheck.userId,
          assignee_user_id: finalAssigneeUserId,
        }),
      });

      const updatedRow = await trx('tasks').select('*').where({ id: task.id }).first();
      const hydrated = await hydrateSingleCollaborativeTask(
        trx,
        updatedRow,
        team,
        project,
        now,
      );
      return { ok: true, status: 200, task: hydrated };
    },
    { dbOverride },
  );
}

module.exports = {
  createTeamTask,
  createProjectTask,
  listTeamTasks,
  listProjectTasks,
  getCollaborativeTaskById,
  updateCollaborativeTaskDetails,
  reassignCollaborativeTask,
  updateCollaborativeTaskProgress,
  completeCollaborativeTask,
  reopenCollaborativeTask,
  archiveCollaborativeTask,
  restoreCollaborativeTask,
};
