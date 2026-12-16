const test = require('node:test');
const assert = require('node:assert/strict');

const {
  assertLiveTestEnvironmentGuards,
  buildRunPrefix,
  verifyLiveTestDatabase,
  withRolledBackTestTransaction,
} = require('./liveTestGuard');

// Fail closed immediately if required live-test environment guards are missing.
assertLiveTestEnvironmentGuards();

const { destroyDb } = require('../../src/database/knex');
const {
  archiveSoloTask,
  completeSoloTask,
  createSoloTask,
  getSoloTaskById,
  listSoloTasks,
  reopenSoloTask,
  updateSoloTaskDetails,
  updateSoloTaskProgress,
} = require('../../src/services/soloTaskService');

let db = null;

test.before(async () => {
  db = await verifyLiveTestDatabase();
});

test.after(async () => {
  await destroyDb();
});

function parseJsonColumn(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'string') {
    return JSON.parse(value);
  }
  return value;
}

function isMysqlCheckConstraintError(err) {
  return Boolean(
    err && (err.errno === 3819 || err.code === 'ER_CHECK_CONSTRAINT_VIOLATED'),
  );
}

function isMysqlForeignKeyError(err) {
  return Boolean(
    err &&
      (err.errno === 1452 ||
        err.errno === 1216 ||
        err.code === 'ER_NO_REFERENCED_ROW_2' ||
        err.code === 'ER_NO_REFERENCED_ROW'),
  );
}

/**
 * Wraps the active rolled-back transaction so inner `withRepeatableReadTransaction`
 * calls create real MySQL savepoints while `task_audit_logs` inserts fail with
 * the provided error, verifying atomic rollback of task and event writes.
 */
function createAuditFailingDbOverride(trx, injectedError) {
  return {
    transaction(callback, config) {
      return trx.transaction(async (savepointTrx) => {
        const proxyTrx = Object.assign(
          (tableName) => {
            if (tableName === 'task_audit_logs') {
              return {
                insert() {
                  return Promise.reject(injectedError);
                },
              };
            }
            return savepointTrx(tableName);
          },
          {
            raw: (...args) => savepointTrx.raw(...args),
            fn: savepointTrx.fn,
          },
        );
        return callback(proxyTrx);
      }, config);
    },
  };
}

/**
 * Seeds completely isolated users and Solo Workspaces inside `trx`.
 * Never reads or modifies existing personal tasks or non-test records.
 */
async function seedSoloFixtures(trx, prefix) {
  const now = new Date();

  async function insertUser({ suffix, displayName, timezone = 'UTC' }) {
    const username = `${prefix}_${suffix}`.slice(0, 64);
    const email = `${username}@example.test`.slice(0, 255);

    const [id] = await trx('users').insert({
      email,
      username,
      display_name: displayName,
      password_hash: null,
      account_role: 'standard_user',
      account_status: 'active',
      email_verified: 1,
      email_verified_at: now,
      timezone,
      onboarding_completed_at: now,
    });

    return {
      userId: Number(id),
      username,
      email,
      displayName,
    };
  }

  async function insertWorkspace({ ownerUserId, name, timezone }) {
    const [workspaceId] = await trx('solo_workspaces').insert({
      owner_user_id: ownerUserId,
      name,
      timezone,
    });
    return Number(workspaceId);
  }

  const userA = await insertUser({
    suffix: 'solo_a',
    displayName: 'Solo Test User A',
    timezone: 'Asia/Manila',
  });
  const userB = await insertUser({
    suffix: 'solo_b',
    displayName: 'Solo Test User B',
    timezone: 'UTC',
  });
  const noWorkspaceUser = await insertUser({
    suffix: 'no_ws',
    displayName: 'User Without Workspace',
    timezone: 'UTC',
  });

  const workspaceAId = await insertWorkspace({
    ownerUserId: userA.userId,
    name: `${prefix} Workspace A`,
    timezone: 'Asia/Manila',
  });
  const workspaceBId = await insertWorkspace({
    ownerUserId: userB.userId,
    name: `${prefix} Workspace B`,
    timezone: 'UTC',
  });

  return {
    now,
    users: {
      userA,
      userB,
      noWorkspaceUser,
    },
    workspaces: {
      workspaceAId,
      workspaceBId,
    },
  };
}

test('Live MySQL (smarttask_test): Database identity is smarttask_test and missing Solo Workspaces fail closed', async () => {
  const prefix = buildRunPrefix('solo_ws_guard');

  await withRolledBackTestTransaction(db, async (trx) => {
    const [dbRows] = await trx.raw('SELECT DATABASE() AS databaseName');
    assert.equal(dbRows?.[0]?.databaseName, 'smarttask_test');

    const fx = await seedSoloFixtures(trx, prefix);
    const missingUserId = fx.users.noWorkspaceUser.userId;

    const listRes = await listSoloTasks(
      { userId: missingUserId },
      { dbOverride: trx },
    );
    assert.equal(listRes.ok, false);
    assert.equal(listRes.status, 404);
    assert.equal(listRes.code, 'SOLO_WORKSPACE_NOT_FOUND');

    const getRes = await getSoloTaskById(
      { userId: missingUserId, taskId: 1 },
      { dbOverride: trx },
    );
    assert.equal(getRes.ok, false);
    assert.equal(getRes.status, 404);
    assert.equal(getRes.code, 'SOLO_WORKSPACE_NOT_FOUND');

    const createRes = await createSoloTask(
      { userId: missingUserId, payload: { title: 'Blocked task' } },
      { dbOverride: trx },
    );
    assert.equal(createRes.ok, false);
    assert.equal(createRes.status, 404);
    assert.equal(createRes.code, 'SOLO_WORKSPACE_NOT_FOUND');

    const updateRes = await updateSoloTaskDetails(
      {
        userId: missingUserId,
        taskId: 1,
        payload: { title: 'Updated blocked task' },
      },
      { dbOverride: trx },
    );
    assert.equal(updateRes.ok, false);
    assert.equal(updateRes.status, 404);
    assert.equal(updateRes.code, 'SOLO_WORKSPACE_NOT_FOUND');

    const progressRes = await updateSoloTaskProgress(
      { userId: missingUserId, taskId: 1, payload: { progress: 25 } },
      { dbOverride: trx },
    );
    assert.equal(progressRes.ok, false);
    assert.equal(progressRes.status, 404);
    assert.equal(progressRes.code, 'SOLO_WORKSPACE_NOT_FOUND');

    const completeRes = await completeSoloTask(
      { userId: missingUserId, taskId: 1 },
      { dbOverride: trx },
    );
    assert.equal(completeRes.ok, false);
    assert.equal(completeRes.status, 404);
    assert.equal(completeRes.code, 'SOLO_WORKSPACE_NOT_FOUND');

    const reopenRes = await reopenSoloTask(
      {
        userId: missingUserId,
        taskId: 1,
        payload: { progress: 40, reason: 'Need more review' },
      },
      { dbOverride: trx },
    );
    assert.equal(reopenRes.ok, false);
    assert.equal(reopenRes.status, 404);
    assert.equal(reopenRes.code, 'SOLO_WORKSPACE_NOT_FOUND');

    const archiveRes = await archiveSoloTask(
      { userId: missingUserId, taskId: 1 },
      { dbOverride: trx },
    );
    assert.equal(archiveRes.ok, false);
    assert.equal(archiveRes.status, 404);
    assert.equal(archiveRes.code, 'SOLO_WORKSPACE_NOT_FOUND');
  });
});

test('Live MySQL (smarttask_test): Solo Task create, read, update, timezone overdue logic, ownership isolation, and audit logs', async () => {
  const prefix = buildRunPrefix('solo_crud');
  // 2026-06-15T17:30:00.000Z is 2026-06-16 01:30:00 in Asia/Manila (+08:00)
  const fixedNow = new Date('2026-06-15T17:30:00.000Z');

  await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedSoloFixtures(trx, prefix);

    const createARes = await createSoloTask(
      {
        userId: fx.users.userA.userId,
        payload: {
          title: `  ${prefix} Overdue Draft  `,
          description: '  Initial draft description  ',
          priority: 'high',
          dueDate: '2026-06-15',
        },
      },
      { dbOverride: trx, now: fixedNow },
    );
    assert.equal(createARes.ok, true);
    assert.equal(createARes.status, 201);
    assert.equal(createARes.task.scopeType, 'solo');
    assert.equal(createARes.task.soloWorkspaceId, fx.workspaces.workspaceAId);
    assert.equal(createARes.task.workspaceTimezone, 'Asia/Manila');
    assert.equal(createARes.task.title, `${prefix} Overdue Draft`);
    assert.equal(createARes.task.description, 'Initial draft description');
    assert.equal(createARes.task.priority, 'high');
    assert.equal(createARes.task.status, 'pending');
    assert.equal(createARes.task.progress, 0);
    assert.equal(createARes.task.dueDate, '2026-06-15');
    assert.equal(createARes.task.isOverdue, true);
    assert.equal(createARes.task.isArchived, false);
    assert.equal(createARes.task.createdBy, fx.users.userA.userId);

    const taskAId = createARes.task.id;

    // Verify exact row persistence in MySQL tasks table
    const dbTaskA = await trx('tasks').where({ id: taskAId }).first();
    assert.ok(dbTaskA);
    assert.equal(dbTaskA.scope_type, 'solo');
    assert.equal(Number(dbTaskA.solo_workspace_id), fx.workspaces.workspaceAId);
    assert.equal(dbTaskA.team_id, null);
    assert.equal(dbTaskA.project_id, null);

    // Create a second task for userA (due 2026-06-16 -> not overdue in Asia/Manila)
    const createA2Res = await createSoloTask(
      {
        userId: fx.users.userA.userId,
        payload: {
          title: `${prefix} On Track Task`,
          dueDate: '2026-06-16',
        },
      },
      { dbOverride: trx, now: fixedNow },
    );
    assert.equal(createA2Res.ok, true);
    assert.equal(createA2Res.task.priority, 'medium');
    assert.equal(createA2Res.task.isOverdue, false);

    // Create isolated task in userB's workspace
    const createBRes = await createSoloTask(
      {
        userId: fx.users.userB.userId,
        payload: {
          title: `${prefix} User B Task`,
          priority: 'low',
          dueDate: '2026-06-15',
        },
      },
      { dbOverride: trx, now: fixedNow },
    );
    assert.equal(createBRes.ok, true);
    assert.equal(createBRes.task.isOverdue, false);

    // Scoped listing returns strictly each owner's tasks
    const listARes = await listSoloTasks(
      { userId: fx.users.userA.userId },
      { dbOverride: trx, now: fixedNow },
    );
    assert.equal(listARes.ok, true);
    assert.equal(listARes.workspace.id, fx.workspaces.workspaceAId);
    assert.equal(listARes.workspace.effectiveLocalDate, '2026-06-16');
    assert.deepEqual(
      listARes.tasks.map((t) => t.id).sort((a, b) => a - b),
      [taskAId, createA2Res.task.id].sort((a, b) => a - b),
    );

    const listBRes = await listSoloTasks(
      { userId: fx.users.userB.userId },
      { dbOverride: trx, now: fixedNow },
    );
    assert.equal(listBRes.ok, true);
    assert.deepEqual(
      listBRes.tasks.map((t) => t.id),
      [createBRes.task.id],
    );

    // Cross-user IDOR isolation across all single-task operations
    for (const deniedRes of [
      await getSoloTaskById(
        { userId: fx.users.userB.userId, taskId: taskAId },
        { dbOverride: trx },
      ),
      await updateSoloTaskDetails(
        {
          userId: fx.users.userB.userId,
          taskId: taskAId,
          payload: { title: 'Tampered' },
        },
        { dbOverride: trx },
      ),
      await updateSoloTaskProgress(
        {
          userId: fx.users.userB.userId,
          taskId: taskAId,
          payload: { progress: 50 },
        },
        { dbOverride: trx },
      ),
      await completeSoloTask(
        { userId: fx.users.userB.userId, taskId: taskAId },
        { dbOverride: trx },
      ),
      await reopenSoloTask(
        {
          userId: fx.users.userB.userId,
          taskId: taskAId,
          payload: { progress: 20, reason: 'IDOR probe' },
        },
        { dbOverride: trx },
      ),
      await archiveSoloTask(
        { userId: fx.users.userB.userId, taskId: taskAId },
        { dbOverride: trx },
      ),
    ]) {
      assert.equal(deniedRes.ok, false);
      assert.equal(deniedRes.status, 404);
      assert.equal(deniedRes.code, 'NOT_FOUND');
    }

    // Update details on userA's task
    const updateRes = await updateSoloTaskDetails(
      {
        userId: fx.users.userA.userId,
        taskId: taskAId,
        payload: {
          title: `  ${prefix} Updated Draft  `,
          description: null,
          priority: 'low',
          dueDate: '2026-06-20',
        },
      },
      { dbOverride: trx, now: fixedNow },
    );
    assert.equal(updateRes.ok, true);
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.task.title, `${prefix} Updated Draft`);
    assert.equal(updateRes.task.description, '');
    assert.equal(updateRes.task.priority, 'low');
    assert.equal(updateRes.task.dueDate, '2026-06-20');
    assert.equal(updateRes.task.isOverdue, false);

    // Verify created + details_updated audit telemetry
    const auditRows = await trx('task_audit_logs')
      .where({ task_id: taskAId })
      .orderBy('id', 'asc');
    assert.equal(auditRows.length, 2);

    assert.equal(auditRows[0].action_type, 'created');
    assert.equal(Number(auditRows[0].actor_user_id), fx.users.userA.userId);
    assert.equal(auditRows[0].task_request_id, null);
    assert.equal(parseJsonColumn(auditRows[0].before_json), null);
    assert.deepEqual(parseJsonColumn(auditRows[0].after_json), {
      scope_type: 'solo',
      solo_workspace_id: fx.workspaces.workspaceAId,
      title: `${prefix} Overdue Draft`,
      description: 'Initial draft description',
      priority: 'high',
      workflow_status: 'pending',
      progress_percent: 0,
      due_date: '2026-06-15',
      is_archived: 0,
    });

    assert.equal(auditRows[1].action_type, 'details_updated');
    assert.deepEqual(parseJsonColumn(auditRows[1].before_json), {
      title: `${prefix} Overdue Draft`,
      description: 'Initial draft description',
      priority: 'high',
      due_date: '2026-06-15',
    });
    assert.deepEqual(parseJsonColumn(auditRows[1].after_json), {
      title: `${prefix} Updated Draft`,
      description: null,
      priority: 'low',
      due_date: '2026-06-20',
    });
  });
});

test('Live MySQL (smarttask_test): Solo Task progress, dependency-guarded completion, reopen, archival, and full audit trail', async () => {
  const prefix = buildRunPrefix('solo_lifecycle');
  const fixedNow = new Date('2026-06-16T04:00:00.000Z');

  await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedSoloFixtures(trx, prefix);

    const prereqRes = await createSoloTask(
      {
        userId: fx.users.userA.userId,
        payload: { title: `${prefix} Prerequisite Task` },
      },
      { dbOverride: trx, now: fixedNow },
    );
    assert.equal(prereqRes.ok, true);

    const mainRes = await createSoloTask(
      {
        userId: fx.users.userA.userId,
        payload: {
          title: `${prefix} Main Lifecycle Task`,
          priority: 'high',
          dueDate: '2026-06-25',
        },
      },
      { dbOverride: trx, now: fixedNow },
    );
    assert.equal(mainRes.ok, true);
    const taskId = mainRes.task.id;

    // Seed prerequisite dependency blocking completion
    await trx('task_dependencies').insert({
      task_id: taskId,
      prerequisite_task_id: prereqRes.task.id,
      created_by: fx.users.userA.userId,
    });

    // Cannot reopen an incomplete task
    const reopenPendingRes = await reopenSoloTask(
      {
        userId: fx.users.userA.userId,
        taskId,
        payload: { progress: 15, reason: 'Should fail on pending' },
      },
      { dbOverride: trx },
    );
    assert.equal(reopenPendingRes.ok, false);
    assert.equal(reopenPendingRes.status, 409);
    assert.equal(reopenPendingRes.code, 'TASK_NOT_COMPLETED');

    // Progress updates: 45% -> 0% -> 60%
    const p45Res = await updateSoloTaskProgress(
      { userId: fx.users.userA.userId, taskId, payload: { progress: 45 } },
      { dbOverride: trx, now: fixedNow },
    );
    assert.equal(p45Res.ok, true);
    assert.equal(p45Res.task.status, 'in_progress');
    assert.equal(p45Res.task.progress, 45);

    const p0Res = await updateSoloTaskProgress(
      { userId: fx.users.userA.userId, taskId, payload: { progress: 0 } },
      { dbOverride: trx, now: fixedNow },
    );
    assert.equal(p0Res.ok, true);
    assert.equal(p0Res.task.status, 'pending');
    assert.equal(p0Res.task.progress, 0);

    const p60Res = await updateSoloTaskProgress(
      { userId: fx.users.userA.userId, taskId, payload: { progress: 60 } },
      { dbOverride: trx, now: fixedNow },
    );
    assert.equal(p60Res.ok, true);
    assert.equal(p60Res.task.status, 'in_progress');
    assert.equal(p60Res.task.progress, 60);

    // Open prerequisite blocks completion
    const blockedCompleteRes = await completeSoloTask(
      { userId: fx.users.userA.userId, taskId },
      { dbOverride: trx, now: fixedNow },
    );
    assert.equal(blockedCompleteRes.ok, false);
    assert.equal(blockedCompleteRes.status, 409);
    assert.equal(blockedCompleteRes.code, 'DEPENDENCY_BLOCKED');

    // Completing prerequisite unblocks main task completion
    const prereqCompleteRes = await completeSoloTask(
      { userId: fx.users.userA.userId, taskId: prereqRes.task.id },
      { dbOverride: trx, now: fixedNow },
    );
    assert.equal(prereqCompleteRes.ok, true);

    const completeRes = await completeSoloTask(
      { userId: fx.users.userA.userId, taskId },
      { dbOverride: trx, now: fixedNow },
    );
    assert.equal(completeRes.ok, true);
    assert.equal(completeRes.status, 200);
    assert.equal(completeRes.task.status, 'completed');
    assert.equal(completeRes.task.progress, 100);
    assert.equal(completeRes.task.completedBy, fx.users.userA.userId);
    assert.ok(completeRes.task.completedAt);
    assert.equal(completeRes.task.completionHistory.length, 1);
    assert.equal(completeRes.task.completionHistory[0].previousProgress, 60);

    // Completed tasks reject progress update & duplicate completion
    const progressAfterComplete = await updateSoloTaskProgress(
      { userId: fx.users.userA.userId, taskId, payload: { progress: 50 } },
      { dbOverride: trx },
    );
    assert.equal(progressAfterComplete.ok, false);
    assert.equal(progressAfterComplete.status, 409);
    assert.equal(progressAfterComplete.code, 'TASK_ALREADY_COMPLETED');

    const repeatComplete = await completeSoloTask(
      { userId: fx.users.userA.userId, taskId },
      { dbOverride: trx },
    );
    assert.equal(repeatComplete.ok, false);
    assert.equal(repeatComplete.status, 409);
    assert.equal(repeatComplete.code, 'TASK_ALREADY_COMPLETED');

    // Reopen preserves original due_date and prior completion history
    const reopenRes = await reopenSoloTask(
      {
        userId: fx.users.userA.userId,
        taskId,
        payload: {
          progress: 35,
          reason: '  Additional QA checks needed  ',
        },
      },
      { dbOverride: trx, now: fixedNow },
    );
    assert.equal(reopenRes.ok, true);
    assert.equal(reopenRes.status, 200);
    assert.equal(reopenRes.task.status, 'in_progress');
    assert.equal(reopenRes.task.progress, 35);
    assert.equal(reopenRes.task.dueDate, '2026-06-25');
    assert.equal(reopenRes.task.completedAt, null);
    assert.equal(reopenRes.task.completedBy, null);
    assert.equal(reopenRes.task.completionHistory.length, 1);
    assert.equal(reopenRes.task.reopenHistory.length, 1);
    assert.equal(reopenRes.task.reopenHistory[0].progress, 35);
    assert.equal(
      reopenRes.task.reopenHistory[0].reason,
      'Additional QA checks needed',
    );

    // Verify completion & reopen event rows in MySQL
    const completionRows = await trx('task_completion_events').where({
      task_id: taskId,
    });
    assert.equal(completionRows.length, 1);
    assert.equal(completionRows[0].assignee_user_id_at_completion, null);
    assert.equal(Number(completionRows[0].previous_progress), 60);

    const reopenRows = await trx('task_reopen_events').where({
      task_id: taskId,
    });
    assert.equal(reopenRows.length, 1);
    assert.equal(Number(reopenRows[0].selected_progress), 35);
    assert.equal(reopenRows[0].reason, 'Additional QA checks needed');

    // Archive and verify idempotency
    const archiveRes = await archiveSoloTask(
      { userId: fx.users.userA.userId, taskId },
      { dbOverride: trx, now: fixedNow },
    );
    assert.equal(archiveRes.ok, true);
    assert.equal(archiveRes.task.isArchived, true);
    assert.ok(archiveRes.task.archivedAt);

    const dbArchivedTask = await trx('tasks').where({ id: taskId }).first();
    assert.equal(Number(dbArchivedTask.is_archived), 1);
    assert.equal(Number(dbArchivedTask.archived_by), fx.users.userA.userId);
    assert.ok(dbArchivedTask.archived_at);

    const archiveIdempotentRes = await archiveSoloTask(
      { userId: fx.users.userA.userId, taskId },
      { dbOverride: trx, now: fixedNow },
    );
    assert.equal(archiveIdempotentRes.ok, true);
    assert.equal(archiveIdempotentRes.status, 200);

    // Archived task visibility filtering
    const activeList = await listSoloTasks(
      { userId: fx.users.userA.userId, includeArchived: false },
      { dbOverride: trx, now: fixedNow },
    );
    assert.deepEqual(
      activeList.tasks.map((t) => t.id),
      [prereqRes.task.id],
    );

    const fullList = await listSoloTasks(
      { userId: fx.users.userA.userId, includeArchived: true },
      { dbOverride: trx, now: fixedNow },
    );
    assert.deepEqual(
      fullList.tasks.map((t) => t.id).sort((a, b) => a - b),
      [prereqRes.task.id, taskId].sort((a, b) => a - b),
    );

    // Archived tasks reject mutating operations with 409 TASK_ARCHIVED
    for (const archivedConflict of [
      await updateSoloTaskDetails(
        {
          userId: fx.users.userA.userId,
          taskId,
          payload: { title: 'Blocked Edit' },
        },
        { dbOverride: trx },
      ),
      await updateSoloTaskProgress(
        { userId: fx.users.userA.userId, taskId, payload: { progress: 70 } },
        { dbOverride: trx },
      ),
      await completeSoloTask(
        { userId: fx.users.userA.userId, taskId },
        { dbOverride: trx },
      ),
      await reopenSoloTask(
        {
          userId: fx.users.userA.userId,
          taskId,
          payload: { progress: 10, reason: 'Cannot reopen archived' },
        },
        { dbOverride: trx },
      ),
    ]) {
      assert.equal(archivedConflict.ok, false);
      assert.equal(archivedConflict.status, 409);
      assert.equal(archivedConflict.code, 'TASK_ARCHIVED');
    }

    // Verify full audit log sequence (idempotent archive did not insert duplicate archived row)
    const auditRows = await trx('task_audit_logs')
      .where({ task_id: taskId })
      .orderBy('id', 'asc');
    assert.deepEqual(
      auditRows.map((row) => row.action_type),
      [
        'created',
        'progress_updated',
        'progress_updated',
        'progress_updated',
        'completed',
        'reopened',
        'archived',
      ],
    );

    const completedAudit = auditRows[4];
    assert.deepEqual(parseJsonColumn(completedAudit.before_json), {
      workflow_status: 'in_progress',
      progress_percent: 60,
    });
    assert.deepEqual(parseJsonColumn(completedAudit.after_json), {
      workflow_status: 'completed',
      progress_percent: 100,
      due_date: '2026-06-25',
    });

    const reopenedAudit = auditRows[5];
    assert.deepEqual(parseJsonColumn(reopenedAudit.after_json), {
      workflow_status: 'in_progress',
      progress_percent: 35,
      due_date: '2026-06-25',
      reason: 'Additional QA checks needed',
    });
  });
});

test('Live MySQL (smarttask_test): Audit telemetry insertion failure rolls back inner savepoint without leaving partial task or event rows', async () => {
  const prefix = buildRunPrefix('solo_audit_rb');

  await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedSoloFixtures(trx, prefix);
    const auditError = new Error('Injected task_audit_logs failure');
    const failingAuditDb = createAuditFailingDbOverride(trx, auditError);

    // 1. Roll back task creation when audit insert fails
    await assert.rejects(
      () =>
        createSoloTask(
          {
            userId: fx.users.userA.userId,
            payload: { title: `${prefix} Must Roll Back Create` },
          },
          { dbOverride: failingAuditDb },
        ),
      (err) => err === auditError,
    );

    const persistedFailedCreates = await trx('tasks').where({
      solo_workspace_id: fx.workspaces.workspaceAId,
      title: `${prefix} Must Roll Back Create`,
    });
    assert.equal(persistedFailedCreates.length, 0);

    // Seed a valid task normally
    const createdRes = await createSoloTask(
      {
        userId: fx.users.userA.userId,
        payload: { title: `${prefix} Stable Task` },
      },
      { dbOverride: trx },
    );
    assert.equal(createdRes.ok, true);
    const taskId = createdRes.task.id;

    // 2. Roll back completion + task_completion_events when audit insert fails
    await assert.rejects(
      () =>
        completeSoloTask(
          { userId: fx.users.userA.userId, taskId },
          { dbOverride: failingAuditDb },
        ),
      (err) => err === auditError,
    );

    const taskAfterFailedComplete = await trx('tasks')
      .where({ id: taskId })
      .first();
    assert.equal(taskAfterFailedComplete.workflow_status, 'pending');
    assert.equal(Number(taskAfterFailedComplete.progress_percent), 0);
    assert.equal(taskAfterFailedComplete.completed_by, null);
    assert.equal(taskAfterFailedComplete.completed_at, null);

    const leftoverCompletionEvents = await trx('task_completion_events').where({
      task_id: taskId,
    });
    assert.equal(leftoverCompletionEvents.length, 0);

    // Complete normally, then test rollback on reopen audit failure
    const normalComplete = await completeSoloTask(
      { userId: fx.users.userA.userId, taskId },
      { dbOverride: trx },
    );
    assert.equal(normalComplete.ok, true);

    await assert.rejects(
      () =>
        reopenSoloTask(
          {
            userId: fx.users.userA.userId,
            taskId,
            payload: { progress: 25, reason: 'Rollback reopen test' },
          },
          { dbOverride: failingAuditDb },
        ),
      (err) => err === auditError,
    );

    const taskAfterFailedReopen = await trx('tasks')
      .where({ id: taskId })
      .first();
    assert.equal(taskAfterFailedReopen.workflow_status, 'completed');
    assert.equal(Number(taskAfterFailedReopen.progress_percent), 100);
    assert.equal(
      Number(taskAfterFailedReopen.completed_by),
      fx.users.userA.userId,
    );

    const leftoverReopenEvents = await trx('task_reopen_events').where({
      task_id: taskId,
    });
    assert.equal(leftoverReopenEvents.length, 0);
  });
});

test('Live MySQL (smarttask_test): MySQL CHECK and foreign-key constraints enforce Solo Task and audit integrity', async () => {
  const prefix = buildRunPrefix('solo_constraints');

  await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedSoloFixtures(trx, prefix);

    const createdRes = await createSoloTask(
      {
        userId: fx.users.userA.userId,
        payload: { title: `${prefix} Constraint Target` },
      },
      { dbOverride: trx },
    );
    assert.equal(createdRes.ok, true);
    const soloTaskId = createdRes.task.id;

    // 1. chk_tasks_scope_boundaries: solo task cannot set team_id
    await assert.rejects(
      () =>
        trx.transaction((savepointTrx) =>
          savepointTrx('tasks').insert({
            scope_type: 'solo',
            solo_workspace_id: fx.workspaces.workspaceAId,
            team_id: 1,
            project_id: null,
            title: `${prefix} Bad Scope`,
            priority: 'medium',
            workflow_status: 'pending',
            progress_percent: 0,
            created_by: fx.users.userA.userId,
            is_archived: 0,
          }),
        ),
      isMysqlCheckConstraintError,
    );

    // 2. chk_tasks_status_progress_sync: completed status requires progress_percent = 100
    await assert.rejects(
      () =>
        trx.transaction((savepointTrx) =>
          savepointTrx('tasks').insert({
            scope_type: 'solo',
            solo_workspace_id: fx.workspaces.workspaceAId,
            team_id: null,
            project_id: null,
            title: `${prefix} Bad Status Progress`,
            priority: 'medium',
            workflow_status: 'completed',
            progress_percent: 50,
            created_by: fx.users.userA.userId,
            is_archived: 0,
          }),
        ),
      isMysqlCheckConstraintError,
    );

    // 3. chk_tasks_archive_consistency: is_archived = 1 requires archived_at & archived_by
    await assert.rejects(
      () =>
        trx.transaction((savepointTrx) =>
          savepointTrx('tasks').insert({
            scope_type: 'solo',
            solo_workspace_id: fx.workspaces.workspaceAId,
            team_id: null,
            project_id: null,
            title: `${prefix} Bad Archive`,
            priority: 'medium',
            workflow_status: 'pending',
            progress_percent: 0,
            created_by: fx.users.userA.userId,
            is_archived: 1,
            archived_at: null,
            archived_by: null,
          }),
        ),
      isMysqlCheckConstraintError,
    );

    // 4. chk_ta_collaborative_scope_only: Solo tasks cannot receive task_assignments
    await assert.rejects(
      () =>
        trx.transaction((savepointTrx) =>
          savepointTrx('task_assignments').insert({
            task_id: soloTaskId,
            task_scope_type: 'solo',
            assignee_user_id: fx.users.userA.userId,
            assigned_by: fx.users.userA.userId,
            is_current: 1,
          }),
        ),
      isMysqlCheckConstraintError,
    );

    // 5. chk_task_audit_target_present: task_id and task_request_id cannot both be null
    await assert.rejects(
      () =>
        trx.transaction((savepointTrx) =>
          savepointTrx('task_audit_logs').insert({
            task_id: null,
            task_request_id: null,
            actor_user_id: fx.users.userA.userId,
            action_type: 'created',
          }),
        ),
      isMysqlCheckConstraintError,
    );

    // 6. fk_task_audit_task & fk_task_audit_actor reject dangling foreign keys
    await assert.rejects(
      () =>
        trx.transaction((savepointTrx) =>
          savepointTrx('task_audit_logs').insert({
            task_id: 999999999,
            task_request_id: null,
            actor_user_id: fx.users.userA.userId,
            action_type: 'created',
          }),
        ),
      isMysqlForeignKeyError,
    );

    await assert.rejects(
      () =>
        trx.transaction((savepointTrx) =>
          savepointTrx('task_audit_logs').insert({
            task_id: soloTaskId,
            task_request_id: null,
            actor_user_id: 999999999,
            action_type: 'created',
          }),
        ),
      isMysqlForeignKeyError,
    );
  });
});

test('Live MySQL (smarttask_test): Outer transaction rollback leaves zero persisted users, workspaces, tasks, events, or audit rows', async () => {
  const prefix = buildRunPrefix('solo_outer_rb');
  const title = `${prefix} Uncommitted Solo Task`;

  const captured = await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedSoloFixtures(trx, prefix);

    const createdRes = await createSoloTask(
      {
        userId: fx.users.userA.userId,
        payload: { title, priority: 'high', dueDate: '2026-07-01' },
      },
      { dbOverride: trx },
    );
    assert.equal(createdRes.ok, true);
    const taskId = createdRes.task.id;

    const completedRes = await completeSoloTask(
      { userId: fx.users.userA.userId, taskId },
      { dbOverride: trx },
    );
    assert.equal(completedRes.ok, true);

    const reopenedRes = await reopenSoloTask(
      {
        userId: fx.users.userA.userId,
        taskId,
        payload: { progress: 50, reason: 'Outer rollback snapshot verification' },
      },
      { dbOverride: trx },
    );
    assert.equal(reopenedRes.ok, true);

    // Uncommitted rows inside trx must NOT be visible on separate snapshot queries on db
    const externalTasksBeforeRollback = await db('tasks').where({ id: taskId });
    assert.equal(externalTasksBeforeRollback.length, 0);

    return {
      taskId,
      workspaceAId: fx.workspaces.workspaceAId,
      userAId: fx.users.userA.userId,
      userAUsername: fx.users.userA.username,
      title,
    };
  });

  // After outer rollback completes, zero rows remain in smarttask_test
  assert.equal((await db('tasks').where({ id: captured.taskId })).length, 0);
  assert.equal((await db('tasks').where({ title: captured.title })).length, 0);
  assert.equal(
    (await db('task_audit_logs').where({ task_id: captured.taskId })).length,
    0,
  );
  assert.equal(
    (await db('task_completion_events').where({ task_id: captured.taskId }))
      .length,
    0,
  );
  assert.equal(
    (await db('task_reopen_events').where({ task_id: captured.taskId })).length,
    0,
  );
  assert.equal(
    (await db('solo_workspaces').where({ id: captured.workspaceAId })).length,
    0,
  );
  assert.equal(
    (await db('users').where({ username: captured.userAUsername })).length,
    0,
  );
});
