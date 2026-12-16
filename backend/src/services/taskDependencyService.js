const { withRepeatableReadTransaction } = require('../database/knex');
const {
  authFail,
  authorizeSoloWorkspaceAccess,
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
const { normalizeDueDateOutput } = require('../validators/collaborativeTaskValidators');
const {
  parseTaskIdParam,
  validateAddDependencyPayload,
} = require('../validators/taskDependencyValidators');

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

function isDuplicateDependencyError(error) {
  if (!error) {
    return false;
  }
  const code = error.code || error?.cause?.code;
  const errno = error.errno || error?.cause?.errno;
  if (code !== 'ER_DUP_ENTRY' && errno !== 1062) {
    return false;
  }
  const message = String(error.sqlMessage || error.message || '');
  return !message || message.includes('uq_task_dependency_pair');
}

function buildPrerequisiteEntry(depRow, taskRow) {
  return {
    id: Number(depRow.id),
    taskId: Number(depRow.task_id),
    prerequisiteTaskId: Number(depRow.prerequisite_task_id),
    title: taskRow.title,
    status: taskRow.workflow_status,
    priority: taskRow.priority,
    progress: Number(taskRow.progress_percent),
    dueDate: normalizeDueDateOutput(taskRow.due_date),
    isArchived: Boolean(taskRow.is_archived),
    isBlocking: !taskRow.is_archived && taskRow.workflow_status !== 'completed',
    createdBy: Number(depRow.created_by),
    createdAt: serializeIsoTimestamp(depRow.created_at),
  };
}

function buildDependentEntry(depRow, taskRow) {
  return {
    id: Number(depRow.id),
    taskId: Number(depRow.task_id),
    prerequisiteTaskId: Number(depRow.prerequisite_task_id),
    title: taskRow.title,
    status: taskRow.workflow_status,
    priority: taskRow.priority,
    progress: Number(taskRow.progress_percent),
    dueDate: normalizeDueDateOutput(taskRow.due_date),
    isArchived: Boolean(taskRow.is_archived),
    createdBy: Number(depRow.created_by),
    createdAt: serializeIsoTimestamp(depRow.created_at),
  };
}

function doesPrerequisiteCreateCycle(taskId, prerequisiteTaskId, scopeEdges) {
  if (Number(taskId) === Number(prerequisiteTaskId)) {
    return true;
  }

  const adj = new Map();
  for (const edge of scopeEdges) {
    const src = Number(edge.task_id);
    const dst = Number(edge.prerequisite_task_id);
    if (!adj.has(src)) {
      adj.set(src, []);
    }
    adj.get(src).push(dst);
  }

  const visited = new Set();
  const queue = [Number(prerequisiteTaskId)];

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === Number(taskId)) {
      return true;
    }
    if (visited.has(current)) {
      continue;
    }
    visited.add(current);
    const neighbors = adj.get(current) || [];
    for (const next of neighbors) {
      if (!visited.has(next)) {
        queue.push(next);
      }
    }
  }

  return false;
}

function authorizeCollaborativeDependencyMutation({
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
      'Active Team Leader membership is required to manage task dependencies.',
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

function isSameCollaborativeScope(taskA, taskB) {
  if (!taskA || !taskB) {
    return false;
  }
  if (taskA.scope_type !== taskB.scope_type) {
    return false;
  }
  if (Number(taskA.team_id) !== Number(taskB.team_id)) {
    return false;
  }
  if (taskA.scope_type === 'project') {
    return Number(taskA.project_id) === Number(taskB.project_id);
  }
  return taskA.project_id === null && taskB.project_id === null;
}

async function loadScopedTaskDependencies(dbOrTrx, targetTask) {
  const scopeWhere =
    targetTask.scope_type === 'solo'
      ? { scope_type: 'solo', solo_workspace_id: targetTask.solo_workspace_id }
      : targetTask.scope_type === 'project'
        ? {
            scope_type: 'project',
            team_id: targetTask.team_id,
            project_id: targetTask.project_id,
          }
        : {
            scope_type: 'team',
            team_id: targetTask.team_id,
            project_id: null,
          };

  const scopeTasks = await dbOrTrx('tasks')
    .select(
      'id',
      'scope_type',
      'solo_workspace_id',
      'team_id',
      'project_id',
      'title',
      'priority',
      'workflow_status',
      'progress_percent',
      'due_date',
      'is_archived',
    )
    .where(scopeWhere);

  const taskMap = new Map(scopeTasks.map((row) => [Number(row.id), row]));

  const prereqRows = await dbOrTrx('task_dependencies')
    .select('*')
    .where({ task_id: targetTask.id })
    .orderBy('id', 'asc');

  const dependentRows = await dbOrTrx('task_dependencies')
    .select('*')
    .where({ prerequisite_task_id: targetTask.id })
    .orderBy('id', 'asc');

  const dependencies = prereqRows
    .map((depRow) => {
      const prereqTask = taskMap.get(Number(depRow.prerequisite_task_id));
      return prereqTask ? buildPrerequisiteEntry(depRow, prereqTask) : null;
    })
    .filter(Boolean);

  const dependents = dependentRows
    .map((depRow) => {
      const dependentTask = taskMap.get(Number(depRow.task_id));
      return dependentTask ? buildDependentEntry(depRow, dependentTask) : null;
    })
    .filter(Boolean);

  return {
    dependencies,
    dependents,
  };
}

async function listCollaborativeTaskDependencies(
  { actorUser, taskId },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const taskIdCheck = parseTaskIdParam(taskId, 'Task ID');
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
        const teamAccess = await verifyTeamAccess(db, {
          actorUser,
          teamId: taskRow.team_id,
          concealUnauthorized: false,
          lock: false,
        });
        if (!teamAccess.ok) {
          return teamAccess;
        }
      } else {
        const projectAccess = await verifyProjectAccess(db, {
          actorUser,
          projectId: taskRow.project_id,
          allowTeamLeader: true,
          concealUnauthorized: false,
          lock: false,
        });
        if (!projectAccess.ok) {
          return projectAccess;
        }
      }

      const { dependencies, dependents } = await loadScopedTaskDependencies(
        db,
        taskRow,
      );

      return {
        ok: true,
        status: 200,
        taskId: Number(taskRow.id),
        scopeType: taskRow.scope_type,
        teamId: Number(taskRow.team_id),
        projectId:
          taskRow.project_id === null || taskRow.project_id === undefined
            ? null
            : Number(taskRow.project_id),
        dependencies,
        dependents,
      };
    },
    { dbOverride },
  );
}

async function addCollaborativeTaskDependency(
  { actorUser, taskId, payload },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const taskIdCheck = parseTaskIdParam(taskId, 'Task ID');
  if (!taskIdCheck.ok) {
    return taskIdCheck;
  }

  const payloadCheck = validateAddDependencyPayload(payload, taskIdCheck.value);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }
  const { prerequisiteTaskId } = payloadCheck.value;

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const prelimTask = await trx('tasks')
        .select('id', 'scope_type', 'team_id', 'project_id')
        .where({ id: taskIdCheck.value })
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

      const actorTeamMembership = await findActiveTeamMembership(
        trx,
        team.id,
        actorCheck.userId,
        { lock: true, lockTracker },
      );

      let project = null;
      let actorProjectMembership = null;
      if (prelimTask.scope_type === 'project') {
        project = await findProjectById(trx, Number(prelimTask.project_id), {
          lock: true,
          lockTracker,
        });
        if (!project || Number(project.team_id) !== Number(team.id)) {
          return authFail(404, 'TASK_NOT_FOUND', 'Collaborative task was not found.');
        }

        actorProjectMembership = await findActiveProjectMembership(
          trx,
          project.id,
          actorCheck.userId,
          { lock: true, lockTracker },
        );
      }

      const auth = authorizeCollaborativeDependencyMutation({
        actorUserId: actorCheck.userId,
        scopeType: prelimTask.scope_type,
        team,
        project,
        actorTeamMembership,
        actorProjectMembership,
      });
      if (!auth.ok) {
        return auth;
      }

      // Lock all tasks in the target scope in deterministic ascending id order
      // before reading/checking acyclicity on task_dependencies.
      lockTracker.recordLock('tasks');
      const scopeWhere =
        prelimTask.scope_type === 'project'
          ? { scope_type: 'project', team_id: team.id, project_id: project.id }
          : { scope_type: 'team', team_id: team.id, project_id: null };

      const scopeTasks = await trx('tasks')
        .select('*')
        .where(scopeWhere)
        .orderBy('id', 'asc')
        .forUpdate();

      const task = scopeTasks.find((row) => Number(row.id) === taskIdCheck.value);
      if (!task) {
        return authFail(404, 'TASK_NOT_FOUND', 'Collaborative task was not found.');
      }

      if (task.is_archived) {
        return authFail(
          409,
          'TASK_ARCHIVED',
          'Cannot add dependencies to an archived task.',
        );
      }

      const prerequisiteTask = scopeTasks.find(
        (row) => Number(row.id) === prerequisiteTaskId,
      );

      if (!prerequisiteTask) {
        const outsideTask = await trx('tasks')
          .select('id', 'scope_type', 'team_id', 'project_id')
          .where({ id: prerequisiteTaskId })
          .first();

        if (
          outsideTask &&
          Number(outsideTask.team_id) === Number(team.id) &&
          !isSameCollaborativeScope(task, outsideTask)
        ) {
          return authFail(
            409,
            'CROSS_SCOPE_DEPENDENCY_FORBIDDEN',
            'Task dependencies must belong to the same team or project scope.',
          );
        }

        return authFail(
          404,
          'PREREQUISITE_TASK_NOT_FOUND',
          'Prerequisite task was not found in this scope.',
        );
      }

      if (prerequisiteTask.is_archived) {
        return authFail(
          409,
          'PREREQUISITE_TASK_ARCHIVED',
          'Archived tasks cannot be added as prerequisites.',
        );
      }

      const scopeTaskIds = scopeTasks.map((row) => Number(row.id));
      const scopeDependencies =
        scopeTaskIds.length > 0
          ? await trx('task_dependencies')
              .select('*')
              .whereIn('task_id', scopeTaskIds)
          : [];

      const existing = scopeDependencies.find(
        (edge) =>
          Number(edge.task_id) === Number(task.id) &&
          Number(edge.prerequisite_task_id) === Number(prerequisiteTask.id),
      );
      if (existing) {
        return authFail(
          409,
          'DEPENDENCY_ALREADY_EXISTS',
          'This prerequisite dependency already exists.',
        );
      }

      if (
        doesPrerequisiteCreateCycle(
          task.id,
          prerequisiteTask.id,
          scopeDependencies,
        )
      ) {
        return authFail(
          409,
          'DEPENDENCY_CYCLE',
          'Adding this prerequisite would create a circular task dependency.',
        );
      }

      let insertedId = null;
      try {
        const [rawId] = await trx('task_dependencies').insert({
          task_id: task.id,
          prerequisite_task_id: prerequisiteTask.id,
          created_by: actorCheck.userId,
        });
        insertedId = Number(rawId);
      } catch (error) {
        if (isDuplicateDependencyError(error)) {
          return authFail(
            409,
            'DEPENDENCY_ALREADY_EXISTS',
            'This prerequisite dependency already exists.',
          );
        }
        throw error;
      }

      await trx('task_audit_logs').insert({
        task_id: task.id,
        task_request_id: null,
        actor_user_id: actorCheck.userId,
        action_type: 'dependency_added',
        before_json: null,
        after_json: JSON.stringify({
          dependency_id: insertedId,
          prerequisite_task_id: Number(prerequisiteTask.id),
          prerequisite_title: prerequisiteTask.title,
        }),
      });

      const { dependencies, dependents } = await loadScopedTaskDependencies(
        trx,
        task,
      );
      const createdDependency =
        dependencies.find(
          (item) => item.prerequisiteTaskId === Number(prerequisiteTask.id),
        ) || null;

      return {
        ok: true,
        status: 201,
        dependency: createdDependency,
        dependencies,
        dependents,
      };
    },
    { dbOverride },
  );
}

async function removeCollaborativeTaskDependency(
  { actorUser, taskId, prerequisiteTaskId },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const taskIdCheck = parseTaskIdParam(taskId, 'Task ID');
  if (!taskIdCheck.ok) {
    return taskIdCheck;
  }

  const prereqIdCheck = parseTaskIdParam(
    prerequisiteTaskId,
    'Prerequisite Task ID',
  );
  if (!prereqIdCheck.ok) {
    return prereqIdCheck;
  }

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const prelimTask = await trx('tasks')
        .select('id', 'scope_type', 'team_id', 'project_id')
        .where({ id: taskIdCheck.value })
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

      const actorTeamMembership = await findActiveTeamMembership(
        trx,
        team.id,
        actorCheck.userId,
        { lock: true, lockTracker },
      );

      let project = null;
      let actorProjectMembership = null;
      if (prelimTask.scope_type === 'project') {
        project = await findProjectById(trx, Number(prelimTask.project_id), {
          lock: true,
          lockTracker,
        });
        if (!project || Number(project.team_id) !== Number(team.id)) {
          return authFail(404, 'TASK_NOT_FOUND', 'Collaborative task was not found.');
        }

        actorProjectMembership = await findActiveProjectMembership(
          trx,
          project.id,
          actorCheck.userId,
          { lock: true, lockTracker },
        );
      }

      const auth = authorizeCollaborativeDependencyMutation({
        actorUserId: actorCheck.userId,
        scopeType: prelimTask.scope_type,
        team,
        project,
        actorTeamMembership,
        actorProjectMembership,
      });
      if (!auth.ok) {
        return auth;
      }

      lockTracker.recordLock('tasks');
      const scopeWhere =
        prelimTask.scope_type === 'project'
          ? { scope_type: 'project', team_id: team.id, project_id: project.id }
          : { scope_type: 'team', team_id: team.id, project_id: null };

      const scopeTasks = await trx('tasks')
        .select('*')
        .where(scopeWhere)
        .orderBy('id', 'asc')
        .forUpdate();

      const task = scopeTasks.find((row) => Number(row.id) === taskIdCheck.value);
      if (!task) {
        return authFail(404, 'TASK_NOT_FOUND', 'Collaborative task was not found.');
      }

      if (task.is_archived) {
        return authFail(
          409,
          'TASK_ARCHIVED',
          'Cannot modify dependencies on an archived task.',
        );
      }

      const existing = await trx('task_dependencies')
        .select('*')
        .where({
          task_id: task.id,
          prerequisite_task_id: prereqIdCheck.value,
        })
        .first();

      if (!existing) {
        return authFail(
          404,
          'DEPENDENCY_NOT_FOUND',
          'Task dependency was not found.',
        );
      }

      await trx('task_dependencies')
        .where({
          id: existing.id,
          task_id: task.id,
          prerequisite_task_id: prereqIdCheck.value,
        })
        .del();

      await trx('task_audit_logs').insert({
        task_id: task.id,
        task_request_id: null,
        actor_user_id: actorCheck.userId,
        action_type: 'dependency_removed',
        before_json: JSON.stringify({
          dependency_id: Number(existing.id),
          prerequisite_task_id: prereqIdCheck.value,
        }),
        after_json: null,
      });

      const { dependencies, dependents } = await loadScopedTaskDependencies(
        trx,
        task,
      );

      return {
        ok: true,
        status: 200,
        removedPrerequisiteTaskId: prereqIdCheck.value,
        dependencies,
        dependents,
      };
    },
    { dbOverride },
  );
}

async function listSoloTaskDependencies(
  { actorUser, taskId },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const taskIdCheck = parseTaskIdParam(taskId, 'Task ID');
  if (!taskIdCheck.ok) {
    return taskIdCheck;
  }

  return runReadAuthorization(
    async (db) => {
      const workspace = await db('solo_workspaces')
        .select('id', 'owner_user_id')
        .where({ owner_user_id: actorCheck.userId })
        .first();

      const accessCheck = authorizeSoloWorkspaceAccess({
        actorUser: { id: actorCheck.userId },
        workspace,
      });
      if (!accessCheck.ok) {
        return accessCheck;
      }

      const taskRow = await db('tasks')
        .select('*')
        .where({
          id: taskIdCheck.value,
          scope_type: 'solo',
          solo_workspace_id: workspace.id,
        })
        .first();

      if (!taskRow) {
        return authFail(404, 'NOT_FOUND', 'Solo task was not found.');
      }

      const { dependencies, dependents } = await loadScopedTaskDependencies(
        db,
        taskRow,
      );

      return {
        ok: true,
        status: 200,
        taskId: Number(taskRow.id),
        scopeType: 'solo',
        dependencies,
        dependents,
      };
    },
    { dbOverride },
  );
}

async function addSoloTaskDependency(
  { actorUser, taskId, payload },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const taskIdCheck = parseTaskIdParam(taskId, 'Task ID');
  if (!taskIdCheck.ok) {
    return taskIdCheck;
  }

  const payloadCheck = validateAddDependencyPayload(payload, taskIdCheck.value);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }
  const { prerequisiteTaskId } = payloadCheck.value;

  return withRepeatableReadTransaction(async (trx) => {
    const workspace = await trx('solo_workspaces')
      .select('id', 'owner_user_id')
      .where({ owner_user_id: actorCheck.userId })
      .forUpdate()
      .first();

    const accessCheck = authorizeSoloWorkspaceAccess({
      actorUser: { id: actorCheck.userId },
      workspace,
    });
    if (!accessCheck.ok) {
      return accessCheck;
    }

    const scopeTasks = await trx('tasks')
      .select('*')
      .where({
        scope_type: 'solo',
        solo_workspace_id: workspace.id,
      })
      .orderBy('id', 'asc')
      .forUpdate();

    const task = scopeTasks.find((row) => Number(row.id) === taskIdCheck.value);
    if (!task) {
      return authFail(404, 'NOT_FOUND', 'Solo task was not found.');
    }

    if (task.is_archived) {
      return authFail(
        409,
        'TASK_ARCHIVED',
        'Cannot add dependencies to an archived task.',
      );
    }

    const prerequisiteTask = scopeTasks.find(
      (row) => Number(row.id) === prerequisiteTaskId,
    );
    if (!prerequisiteTask) {
      return authFail(
        404,
        'PREREQUISITE_TASK_NOT_FOUND',
        'Prerequisite task was not found in your Solo Workspace.',
      );
    }

    if (prerequisiteTask.is_archived) {
      return authFail(
        409,
        'PREREQUISITE_TASK_ARCHIVED',
        'Archived tasks cannot be added as prerequisites.',
      );
    }

    const scopeTaskIds = scopeTasks.map((row) => Number(row.id));
    const scopeDependencies =
      scopeTaskIds.length > 0
        ? await trx('task_dependencies')
            .select('*')
            .whereIn('task_id', scopeTaskIds)
        : [];

    const existing = scopeDependencies.find(
      (edge) =>
        Number(edge.task_id) === Number(task.id) &&
        Number(edge.prerequisite_task_id) === Number(prerequisiteTask.id),
    );
    if (existing) {
      return authFail(
        409,
        'DEPENDENCY_ALREADY_EXISTS',
        'This prerequisite dependency already exists.',
      );
    }

    if (
      doesPrerequisiteCreateCycle(
        task.id,
        prerequisiteTask.id,
        scopeDependencies,
      )
    ) {
      return authFail(
        409,
        'DEPENDENCY_CYCLE',
        'Adding this prerequisite would create a circular task dependency.',
      );
    }

    let insertedId = null;
    try {
      const [rawId] = await trx('task_dependencies').insert({
        task_id: task.id,
        prerequisite_task_id: prerequisiteTask.id,
        created_by: actorCheck.userId,
      });
      insertedId = Number(rawId);
    } catch (error) {
      if (isDuplicateDependencyError(error)) {
        return authFail(
          409,
          'DEPENDENCY_ALREADY_EXISTS',
          'This prerequisite dependency already exists.',
        );
      }
      throw error;
    }

    await trx('task_audit_logs').insert({
      task_id: task.id,
      task_request_id: null,
      actor_user_id: actorCheck.userId,
      action_type: 'dependency_added',
      before_json: null,
      after_json: JSON.stringify({
        dependency_id: insertedId,
        prerequisite_task_id: Number(prerequisiteTask.id),
        prerequisite_title: prerequisiteTask.title,
      }),
    });

    const { dependencies, dependents } = await loadScopedTaskDependencies(
      trx,
      task,
    );
    const createdDependency =
      dependencies.find(
        (item) => item.prerequisiteTaskId === Number(prerequisiteTask.id),
      ) || null;

    return {
      ok: true,
      status: 201,
      dependency: createdDependency,
      dependencies,
      dependents,
    };
  }, dbOverride);
}

async function removeSoloTaskDependency(
  { actorUser, taskId, prerequisiteTaskId },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const taskIdCheck = parseTaskIdParam(taskId, 'Task ID');
  if (!taskIdCheck.ok) {
    return taskIdCheck;
  }

  const prereqIdCheck = parseTaskIdParam(
    prerequisiteTaskId,
    'Prerequisite Task ID',
  );
  if (!prereqIdCheck.ok) {
    return prereqIdCheck;
  }

  return withRepeatableReadTransaction(async (trx) => {
    const workspace = await trx('solo_workspaces')
      .select('id', 'owner_user_id')
      .where({ owner_user_id: actorCheck.userId })
      .forUpdate()
      .first();

    const accessCheck = authorizeSoloWorkspaceAccess({
      actorUser: { id: actorCheck.userId },
      workspace,
    });
    if (!accessCheck.ok) {
      return accessCheck;
    }

    const scopeTasks = await trx('tasks')
      .select('*')
      .where({
        scope_type: 'solo',
        solo_workspace_id: workspace.id,
      })
      .orderBy('id', 'asc')
      .forUpdate();

    const task = scopeTasks.find((row) => Number(row.id) === taskIdCheck.value);
    if (!task) {
      return authFail(404, 'NOT_FOUND', 'Solo task was not found.');
    }

    if (task.is_archived) {
      return authFail(
        409,
        'TASK_ARCHIVED',
        'Cannot modify dependencies on an archived task.',
      );
    }

    const existing = await trx('task_dependencies')
      .select('*')
      .where({
        task_id: task.id,
        prerequisite_task_id: prereqIdCheck.value,
      })
      .first();

    if (!existing) {
      return authFail(
        404,
        'DEPENDENCY_NOT_FOUND',
        'Task dependency was not found.',
      );
    }

    await trx('task_dependencies')
      .where({
        id: existing.id,
        task_id: task.id,
        prerequisite_task_id: prereqIdCheck.value,
      })
      .del();

    await trx('task_audit_logs').insert({
      task_id: task.id,
      task_request_id: null,
      actor_user_id: actorCheck.userId,
      action_type: 'dependency_removed',
      before_json: JSON.stringify({
        dependency_id: Number(existing.id),
        prerequisite_task_id: prereqIdCheck.value,
      }),
      after_json: null,
    });

    const { dependencies, dependents } = await loadScopedTaskDependencies(
      trx,
      task,
    );

    return {
      ok: true,
      status: 200,
      removedPrerequisiteTaskId: prereqIdCheck.value,
      dependencies,
      dependents,
    };
  }, dbOverride);
}

module.exports = {
  doesPrerequisiteCreateCycle,
  listCollaborativeTaskDependencies,
  addCollaborativeTaskDependency,
  removeCollaborativeTaskDependency,
  listSoloTaskDependencies,
  addSoloTaskDependency,
  removeSoloTaskDependency,
};
