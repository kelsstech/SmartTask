const { getDb, withRepeatableReadTransaction } = require('../database/knex');
const {
  getEffectiveLocalDate,
  isPlainObject,
  isSoloTaskOverdue,
  normalizeDueDateOutput,
  parseTaskId,
  resolveValidTimeZone,
  validateCreateSoloTaskPayload,
  validateProgressValue,
  validateReopenPayload,
  validateUpdateSoloTaskPayload,
} = require('../validators/taskValidators');

function normalizeUserId(rawUserId) {
  const numeric = Number(rawUserId);
  if (!Number.isSafeInteger(numeric) || numeric <= 0) {
    const error = new Error('Authenticated user context is invalid.');
    error.statusCode = 401;
    error.code = 'UNAUTHENTICATED';
    throw error;
  }
  return numeric;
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

function serializeWorkspace(workspaceRow, effectiveLocalDate) {
  const timezone = resolveValidTimeZone(workspaceRow.timezone);
  return {
    id: Number(workspaceRow.id),
    name: workspaceRow.name,
    timezone,
    effectiveLocalDate,
  };
}

function serializeCompletionEvent(row) {
  return {
    id: Number(row.id),
    completedAt: serializeIsoTimestamp(row.completed_at),
    completedById: Number(row.completed_by),
    completedByName: row.completed_by_name || null,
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

function serializeSoloTask(
  taskRow,
  { workspaceTimezone, effectiveLocalDate, completionHistory = [], reopenHistory = [] },
) {
  const dueDate = normalizeDueDateOutput(taskRow.due_date);
  const isArchived = Boolean(taskRow.is_archived);
  const workflowStatus = taskRow.workflow_status;

  return {
    id: Number(taskRow.id),
    scopeType: taskRow.scope_type,
    soloWorkspaceId: Number(taskRow.solo_workspace_id),
    workspaceTimezone,
    title: taskRow.title,
    description: taskRow.description ?? '',
    status: workflowStatus,
    priority: taskRow.priority,
    progress: Number(taskRow.progress_percent),
    dueDate,
    isOverdue: isSoloTaskOverdue(
      { dueDate, workflowStatus, isArchived },
      effectiveLocalDate,
    ),
    isArchived,
    archivedAt: serializeIsoTimestamp(taskRow.archived_at),
    completedAt: serializeIsoTimestamp(taskRow.completed_at),
    completedBy:
      taskRow.completed_by === null || taskRow.completed_by === undefined
        ? null
        : Number(taskRow.completed_by),
    createdBy: Number(taskRow.created_by),
    createdAt: serializeIsoTimestamp(taskRow.created_at),
    updatedAt: serializeIsoTimestamp(taskRow.updated_at),
    completionHistory,
    reopenHistory,
  };
}

/**
 * Loads completion and reopen event histories for a batch of task IDs in two
 * bounded queries (avoiding per-task N+1 lookups).
 */
async function loadTaskHistoriesMap(dbOrTrx, taskIds) {
  const completionByTaskId = new Map();
  const reopenByTaskId = new Map();

  if (!Array.isArray(taskIds) || taskIds.length === 0) {
    return { completionByTaskId, reopenByTaskId };
  }

  const completionRows = await dbOrTrx('task_completion_events as tce')
    .leftJoin('users as u', 'u.id', 'tce.completed_by')
    .select(
      'tce.id',
      'tce.task_id',
      'tce.completed_by',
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

  return { completionByTaskId, reopenByTaskId };
}

async function hydrateSingleSoloTask(dbOrTrx, workspaceRow, taskRow, now = new Date()) {
  const workspaceTimezone = resolveValidTimeZone(workspaceRow.timezone);
  const effectiveLocalDate = getEffectiveLocalDate(workspaceTimezone, now);
  const taskId = Number(taskRow.id);
  const { completionByTaskId, reopenByTaskId } = await loadTaskHistoriesMap(
    dbOrTrx,
    [taskId],
  );

  return serializeSoloTask(taskRow, {
    workspaceTimezone,
    effectiveLocalDate,
    completionHistory: completionByTaskId.get(taskId) || [],
    reopenHistory: reopenByTaskId.get(taskId) || [],
  });
}

async function findWorkspaceByOwner(dbOrTrx, userId, { lock = false } = {}) {
  let query = dbOrTrx('solo_workspaces')
    .select('id', 'owner_user_id', 'name', 'timezone')
    .where({ owner_user_id: userId });

  if (lock) {
    query = query.forUpdate();
  }

  return query.first();
}

async function findOwnedSoloTask(dbOrTrx, workspaceId, taskId, { lock = false } = {}) {
  let query = dbOrTrx('tasks')
    .select('*')
    .where({
      id: taskId,
      scope_type: 'solo',
      solo_workspace_id: workspaceId,
    });

  if (lock) {
    query = query.forUpdate();
  }

  return query.first();
}

async function insertSoloTaskAuditLog(
  trx,
  { taskId, actorUserId, actionType, beforeSnapshot = null, afterSnapshot = null },
) {
  await trx('task_audit_logs').insert({
    task_id: Number(taskId),
    task_request_id: null,
    actor_user_id: Number(actorUserId),
    action_type: actionType,
    before_json: beforeSnapshot === null ? null : JSON.stringify(beforeSnapshot),
    after_json: afterSnapshot === null ? null : JSON.stringify(afterSnapshot),
  });
}

async function listSoloTasks(
  { userId, includeArchived = false },
  { dbOverride = null, now = new Date() } = {},
) {
  const normalizedUserId = normalizeUserId(userId);
  const db = dbOverride || getDb();

  const workspace = await findWorkspaceByOwner(db, normalizedUserId);
  if (!workspace) {
    return {
      ok: false,
      status: 404,
      code: 'SOLO_WORKSPACE_NOT_FOUND',
      message: 'Personal Solo Workspace was not found for this account.',
    };
  }

  let taskQuery = db('tasks')
    .select('*')
    .where({
      scope_type: 'solo',
      solo_workspace_id: workspace.id,
    });

  if (!includeArchived) {
    taskQuery = taskQuery.where({ is_archived: 0 });
  }

  const taskRows = await taskQuery.orderBy('created_at', 'desc').orderBy('id', 'desc');
  const workspaceTimezone = resolveValidTimeZone(workspace.timezone);
  const effectiveLocalDate = getEffectiveLocalDate(workspaceTimezone, now);

  const taskIds = taskRows.map((row) => Number(row.id));
  const { completionByTaskId, reopenByTaskId } = await loadTaskHistoriesMap(
    db,
    taskIds,
  );

  const tasks = taskRows.map((row) => {
    const id = Number(row.id);
    return serializeSoloTask(row, {
      workspaceTimezone,
      effectiveLocalDate,
      completionHistory: completionByTaskId.get(id) || [],
      reopenHistory: reopenByTaskId.get(id) || [],
    });
  });

  return {
    ok: true,
    status: 200,
    workspace: serializeWorkspace(workspace, effectiveLocalDate),
    tasks,
  };
}

async function getSoloTaskById(
  { userId, taskId },
  { dbOverride = null, now = new Date() } = {},
) {
  const normalizedUserId = normalizeUserId(userId);
  const idCheck = parseTaskId(taskId);
  if (!idCheck.ok) {
    return idCheck;
  }

  const db = dbOverride || getDb();
  const workspace = await findWorkspaceByOwner(db, normalizedUserId);
  if (!workspace) {
    return {
      ok: false,
      status: 404,
      code: 'SOLO_WORKSPACE_NOT_FOUND',
      message: 'Personal Solo Workspace was not found for this account.',
    };
  }

  const taskRow = await findOwnedSoloTask(db, workspace.id, idCheck.value);
  if (!taskRow) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Solo task was not found.',
    };
  }

  const task = await hydrateSingleSoloTask(db, workspace, taskRow, now);
  return {
    ok: true,
    status: 200,
    task,
  };
}

async function createSoloTask(
  { userId, payload },
  { dbOverride = null, now = new Date() } = {},
) {
  const normalizedUserId = normalizeUserId(userId);
  const payloadCheck = validateCreateSoloTaskPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }

  const input = payloadCheck.value;

  return withRepeatableReadTransaction(async (trx) => {
    const workspace = await findWorkspaceByOwner(trx, normalizedUserId, {
      lock: true,
    });
    if (!workspace) {
      return {
        ok: false,
        status: 404,
        code: 'SOLO_WORKSPACE_NOT_FOUND',
        message: 'Personal Solo Workspace was not found for this account.',
      };
    }

    const [insertedId] = await trx('tasks').insert({
      scope_type: 'solo',
      solo_workspace_id: workspace.id,
      team_id: null,
      project_id: null,
      title: input.title,
      description: input.description,
      priority: input.priority,
      workflow_status: 'pending',
      progress_percent: 0,
      due_date: input.dueDate,
      created_by: normalizedUserId,
      source_request_id: null,
      is_archived: 0,
      archived_at: null,
      archived_by: null,
      completed_at: null,
      completed_by: null,
    });

    const createdTaskId = Number(insertedId);

    await insertSoloTaskAuditLog(trx, {
      taskId: createdTaskId,
      actorUserId: normalizedUserId,
      actionType: 'created',
      beforeSnapshot: null,
      afterSnapshot: {
        scope_type: 'solo',
        solo_workspace_id: Number(workspace.id),
        title: input.title,
        description: input.description ?? null,
        priority: input.priority,
        workflow_status: 'pending',
        progress_percent: 0,
        due_date: input.dueDate,
        is_archived: 0,
      },
    });

    const createdRow = await trx('tasks')
      .select('*')
      .where({
        id: createdTaskId,
        scope_type: 'solo',
        solo_workspace_id: workspace.id,
      })
      .first();

    const task = await hydrateSingleSoloTask(trx, workspace, createdRow, now);
    return {
      ok: true,
      status: 201,
      task,
    };
  }, dbOverride);
}

async function updateSoloTaskDetails(
  { userId, taskId, payload },
  { dbOverride = null, now = new Date() } = {},
) {
  const normalizedUserId = normalizeUserId(userId);
  const idCheck = parseTaskId(taskId);
  if (!idCheck.ok) {
    return idCheck;
  }

  const payloadCheck = validateUpdateSoloTaskPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }

  const updates = payloadCheck.value;

  return withRepeatableReadTransaction(async (trx) => {
    const workspace = await findWorkspaceByOwner(trx, normalizedUserId, {
      lock: true,
    });
    if (!workspace) {
      return {
        ok: false,
        status: 404,
        code: 'SOLO_WORKSPACE_NOT_FOUND',
        message: 'Personal Solo Workspace was not found for this account.',
      };
    }

    const existingTask = await findOwnedSoloTask(trx, workspace.id, idCheck.value, {
      lock: true,
    });
    if (!existingTask) {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Solo task was not found.',
      };
    }

    if (existingTask.is_archived) {
      return {
        ok: false,
        status: 409,
        code: 'TASK_ARCHIVED',
        message: 'Archived tasks cannot be edited.',
      };
    }

    const dbUpdates = {};
    const beforeSnapshot = {};
    const afterSnapshot = {};
    if (Object.prototype.hasOwnProperty.call(updates, 'title')) {
      beforeSnapshot.title = existingTask.title;
      afterSnapshot.title = updates.title;
      dbUpdates.title = updates.title;
    }
    if (Object.prototype.hasOwnProperty.call(updates, 'description')) {
      beforeSnapshot.description = existingTask.description ?? null;
      afterSnapshot.description = updates.description;
      dbUpdates.description = updates.description;
    }
    if (Object.prototype.hasOwnProperty.call(updates, 'priority')) {
      beforeSnapshot.priority = existingTask.priority;
      afterSnapshot.priority = updates.priority;
      dbUpdates.priority = updates.priority;
    }
    if (Object.prototype.hasOwnProperty.call(updates, 'dueDate')) {
      beforeSnapshot.due_date = normalizeDueDateOutput(existingTask.due_date);
      afterSnapshot.due_date = updates.dueDate;
      dbUpdates.due_date = updates.dueDate;
    }

    await trx('tasks')
      .where({
        id: existingTask.id,
        scope_type: 'solo',
        solo_workspace_id: workspace.id,
      })
      .update({
        ...dbUpdates,
        updated_at: trx.fn.now(3),
      });

    await insertSoloTaskAuditLog(trx, {
      taskId: existingTask.id,
      actorUserId: normalizedUserId,
      actionType: 'details_updated',
      beforeSnapshot,
      afterSnapshot,
    });

    const updatedRow = await findOwnedSoloTask(trx, workspace.id, existingTask.id);
    const task = await hydrateSingleSoloTask(trx, workspace, updatedRow, now);
    return {
      ok: true,
      status: 200,
      task,
    };
  }, dbOverride);
}

async function updateSoloTaskProgress(
  { userId, taskId, payload },
  { dbOverride = null, now = new Date() } = {},
) {
  const normalizedUserId = normalizeUserId(userId);
  const idCheck = parseTaskId(taskId);
  if (!idCheck.ok) {
    return idCheck;
  }

  if (!isPlainObject(payload)) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Request body must be a JSON object.',
    };
  }

  const progressCheck = validateProgressValue(payload.progress);
  if (!progressCheck.ok) {
    return progressCheck;
  }

  const nextProgress = progressCheck.value;
  const nextStatus = nextProgress === 0 ? 'pending' : 'in_progress';

  return withRepeatableReadTransaction(async (trx) => {
    const workspace = await findWorkspaceByOwner(trx, normalizedUserId, {
      lock: true,
    });
    if (!workspace) {
      return {
        ok: false,
        status: 404,
        code: 'SOLO_WORKSPACE_NOT_FOUND',
        message: 'Personal Solo Workspace was not found for this account.',
      };
    }

    const existingTask = await findOwnedSoloTask(trx, workspace.id, idCheck.value, {
      lock: true,
    });
    if (!existingTask) {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Solo task was not found.',
      };
    }

    if (existingTask.is_archived) {
      return {
        ok: false,
        status: 409,
        code: 'TASK_ARCHIVED',
        message: 'Cannot update progress on an archived task.',
      };
    }

    if (existingTask.workflow_status === 'completed') {
      return {
        ok: false,
        status: 409,
        code: 'TASK_ALREADY_COMPLETED',
        message: 'Completed tasks must be explicitly reopened before updating progress.',
      };
    }

    const previousStatus = existingTask.workflow_status;
    const previousProgress = Number(existingTask.progress_percent);

    await trx('tasks')
      .where({
        id: existingTask.id,
        scope_type: 'solo',
        solo_workspace_id: workspace.id,
      })
      .update({
        progress_percent: nextProgress,
        workflow_status: nextStatus,
        updated_at: trx.fn.now(3),
      });

    await insertSoloTaskAuditLog(trx, {
      taskId: existingTask.id,
      actorUserId: normalizedUserId,
      actionType: 'progress_updated',
      beforeSnapshot: {
        workflow_status: previousStatus,
        progress_percent: previousProgress,
      },
      afterSnapshot: {
        workflow_status: nextStatus,
        progress_percent: nextProgress,
      },
    });

    const updatedRow = await findOwnedSoloTask(trx, workspace.id, existingTask.id);
    const task = await hydrateSingleSoloTask(trx, workspace, updatedRow, now);
    return {
      ok: true,
      status: 200,
      task,
    };
  }, dbOverride);
}

async function completeSoloTask(
  { userId, taskId },
  { dbOverride = null, now = new Date() } = {},
) {
  const normalizedUserId = normalizeUserId(userId);
  const idCheck = parseTaskId(taskId);
  if (!idCheck.ok) {
    return idCheck;
  }

  return withRepeatableReadTransaction(async (trx) => {
    const workspace = await findWorkspaceByOwner(trx, normalizedUserId, {
      lock: true,
    });
    if (!workspace) {
      return {
        ok: false,
        status: 404,
        code: 'SOLO_WORKSPACE_NOT_FOUND',
        message: 'Personal Solo Workspace was not found for this account.',
      };
    }

    const existingTask = await findOwnedSoloTask(trx, workspace.id, idCheck.value, {
      lock: true,
    });
    if (!existingTask) {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Solo task was not found.',
      };
    }

    if (existingTask.is_archived) {
      return {
        ok: false,
        status: 409,
        code: 'TASK_ARCHIVED',
        message: 'Cannot complete an archived task.',
      };
    }

    if (existingTask.workflow_status === 'completed') {
      return {
        ok: false,
        status: 409,
        code: 'TASK_ALREADY_COMPLETED',
        message: 'Task is already completed.',
      };
    }

    // Respect task_dependencies: unarchived incomplete prerequisites block completion.
    const openPrerequisite = await trx('task_dependencies as td')
      .innerJoin('tasks as pt', 'pt.id', 'td.prerequisite_task_id')
      .select('pt.id', 'pt.workflow_status')
      .where('td.task_id', existingTask.id)
      .where('pt.is_archived', 0)
      .whereNot('pt.workflow_status', 'completed')
      .first();

    if (openPrerequisite) {
      return {
        ok: false,
        status: 409,
        code: 'DEPENDENCY_BLOCKED',
        message: 'Complete or archive all prerequisite tasks before completing this task.',
      };
    }

    const previousProgress = Number(existingTask.progress_percent);
    const previousStatus = existingTask.workflow_status;

    await trx('tasks')
      .where({
        id: existingTask.id,
        scope_type: 'solo',
        solo_workspace_id: workspace.id,
      })
      .update({
        progress_percent: 100,
        workflow_status: 'completed',
        completed_at: trx.fn.now(3),
        completed_by: normalizedUserId,
        updated_at: trx.fn.now(3),
      });

    await trx('task_completion_events').insert({
      task_id: existingTask.id,
      completed_by: normalizedUserId,
      assignee_user_id_at_completion: null,
      previous_progress: previousProgress,
    });

    await insertSoloTaskAuditLog(trx, {
      taskId: existingTask.id,
      actorUserId: normalizedUserId,
      actionType: 'completed',
      beforeSnapshot: {
        workflow_status: previousStatus,
        progress_percent: previousProgress,
      },
      afterSnapshot: {
        workflow_status: 'completed',
        progress_percent: 100,
        due_date: normalizeDueDateOutput(existingTask.due_date),
      },
    });

    const updatedRow = await findOwnedSoloTask(trx, workspace.id, existingTask.id);
    const task = await hydrateSingleSoloTask(trx, workspace, updatedRow, now);
    return {
      ok: true,
      status: 200,
      task,
    };
  }, dbOverride);
}

async function reopenSoloTask(
  { userId, taskId, payload },
  { dbOverride = null, now = new Date() } = {},
) {
  const normalizedUserId = normalizeUserId(userId);
  const idCheck = parseTaskId(taskId);
  if (!idCheck.ok) {
    return idCheck;
  }

  const reopenCheck = validateReopenPayload(payload);
  if (!reopenCheck.ok) {
    return reopenCheck;
  }

  const { progress: selectedProgress, reason } = reopenCheck.value;

  return withRepeatableReadTransaction(async (trx) => {
    const workspace = await findWorkspaceByOwner(trx, normalizedUserId, {
      lock: true,
    });
    if (!workspace) {
      return {
        ok: false,
        status: 404,
        code: 'SOLO_WORKSPACE_NOT_FOUND',
        message: 'Personal Solo Workspace was not found for this account.',
      };
    }

    const existingTask = await findOwnedSoloTask(trx, workspace.id, idCheck.value, {
      lock: true,
    });
    if (!existingTask) {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Solo task was not found.',
      };
    }

    if (existingTask.is_archived) {
      return {
        ok: false,
        status: 409,
        code: 'TASK_ARCHIVED',
        message: 'Archived tasks cannot be reopened.',
      };
    }

    if (existingTask.workflow_status !== 'completed') {
      return {
        ok: false,
        status: 409,
        code: 'TASK_NOT_COMPLETED',
        message: 'Only completed tasks can be reopened.',
      };
    }

    // Preserve original due_date and existing completion/reopen history rows.
    await trx('tasks')
      .where({
        id: existingTask.id,
        scope_type: 'solo',
        solo_workspace_id: workspace.id,
      })
      .update({
        workflow_status: 'in_progress',
        progress_percent: selectedProgress,
        completed_at: null,
        completed_by: null,
        updated_at: trx.fn.now(3),
      });

    await trx('task_reopen_events').insert({
      task_id: existingTask.id,
      reopened_by: normalizedUserId,
      selected_progress: selectedProgress,
      reason,
    });

    await insertSoloTaskAuditLog(trx, {
      taskId: existingTask.id,
      actorUserId: normalizedUserId,
      actionType: 'reopened',
      beforeSnapshot: {
        workflow_status: 'completed',
        progress_percent: Number(existingTask.progress_percent),
      },
      afterSnapshot: {
        workflow_status: 'in_progress',
        progress_percent: selectedProgress,
        due_date: normalizeDueDateOutput(existingTask.due_date),
        reason,
      },
    });

    const updatedRow = await findOwnedSoloTask(trx, workspace.id, existingTask.id);
    const task = await hydrateSingleSoloTask(trx, workspace, updatedRow, now);
    return {
      ok: true,
      status: 200,
      task,
    };
  }, dbOverride);
}

async function archiveSoloTask(
  { userId, taskId },
  { dbOverride = null, now = new Date() } = {},
) {
  const normalizedUserId = normalizeUserId(userId);
  const idCheck = parseTaskId(taskId);
  if (!idCheck.ok) {
    return idCheck;
  }

  return withRepeatableReadTransaction(async (trx) => {
    const workspace = await findWorkspaceByOwner(trx, normalizedUserId, {
      lock: true,
    });
    if (!workspace) {
      return {
        ok: false,
        status: 404,
        code: 'SOLO_WORKSPACE_NOT_FOUND',
        message: 'Personal Solo Workspace was not found for this account.',
      };
    }

    const existingTask = await findOwnedSoloTask(trx, workspace.id, idCheck.value, {
      lock: true,
    });
    if (!existingTask) {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Solo task was not found.',
      };
    }

    if (existingTask.is_archived) {
      const task = await hydrateSingleSoloTask(trx, workspace, existingTask, now);
      return {
        ok: true,
        status: 200,
        task,
      };
    }

    await trx('tasks')
      .where({
        id: existingTask.id,
        scope_type: 'solo',
        solo_workspace_id: workspace.id,
      })
      .update({
        is_archived: 1,
        archived_at: trx.fn.now(3),
        archived_by: normalizedUserId,
        updated_at: trx.fn.now(3),
      });

    await insertSoloTaskAuditLog(trx, {
      taskId: existingTask.id,
      actorUserId: normalizedUserId,
      actionType: 'archived',
      beforeSnapshot: {
        is_archived: 0,
        workflow_status: existingTask.workflow_status,
        progress_percent: Number(existingTask.progress_percent),
      },
      afterSnapshot: {
        is_archived: 1,
        workflow_status: existingTask.workflow_status,
        progress_percent: Number(existingTask.progress_percent),
      },
    });

    const updatedRow = await findOwnedSoloTask(trx, workspace.id, existingTask.id);
    const task = await hydrateSingleSoloTask(trx, workspace, updatedRow, now);
    return {
      ok: true,
      status: 200,
      task,
    };
  }, dbOverride);
}

module.exports = {
  listSoloTasks,
  getSoloTaskById,
  createSoloTask,
  updateSoloTaskDetails,
  updateSoloTaskProgress,
  completeSoloTask,
  reopenSoloTask,
  archiveSoloTask,
};
