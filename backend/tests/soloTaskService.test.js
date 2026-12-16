const test = require('node:test');
const assert = require('node:assert/strict');

const {
  archiveSoloTask,
  completeSoloTask,
  createSoloTask,
  getSoloTaskById,
  listSoloTasks,
  reopenSoloTask,
  updateSoloTaskDetails,
  updateSoloTaskProgress,
} = require('../src/services/soloTaskService');

function assertTaskCheckConstraints(row) {
  if (row.progress_percent < 0 || row.progress_percent > 100) {
    throw new Error('CHECK constraint chk_tasks_progress_bounds violated.');
  }
  const syncOk =
    (row.progress_percent === 0 && row.workflow_status === 'pending') ||
    (row.progress_percent >= 1 &&
      row.progress_percent <= 99 &&
      row.workflow_status === 'in_progress') ||
    (row.progress_percent === 100 && row.workflow_status === 'completed');
  if (!syncOk) {
    throw new Error('CHECK constraint chk_tasks_status_progress_sync violated.');
  }
  const scopeOk =
    (row.scope_type === 'solo' &&
      row.solo_workspace_id != null &&
      row.team_id == null &&
      row.project_id == null) ||
    (row.scope_type === 'team' &&
      row.solo_workspace_id == null &&
      row.team_id != null &&
      row.project_id == null) ||
    (row.scope_type === 'project' &&
      row.solo_workspace_id == null &&
      row.team_id != null &&
      row.project_id != null);
  if (!scopeOk) {
    throw new Error('CHECK constraint chk_tasks_scope_boundaries violated.');
  }
  if (![0, 1].includes(row.is_archived)) {
    throw new Error('CHECK constraint chk_tasks_is_archived violated.');
  }
  const archiveOk =
    (row.is_archived === 0 &&
      row.archived_at == null &&
      row.archived_by == null) ||
    (row.is_archived === 1 &&
      row.archived_at != null &&
      row.archived_by != null);
  if (!archiveOk) {
    throw new Error('CHECK constraint chk_tasks_archive_consistency violated.');
  }
}

function cloneRow(row) {
  const copy = { ...row };
  for (const [key, val] of Object.entries(copy)) {
    if (val instanceof Date) {
      copy[key] = new Date(val.getTime());
    }
  }
  return copy;
}

function createFakeSoloTaskDb({
  users = [],
  soloWorkspaces = [],
  tasks = [],
  taskDependencies = [],
  completionEvents = [],
  reopenEvents = [],
  taskAuditLogs = [],
  failOnInsertTable = null,
} = {}) {
  const state = {
    users: users.map(cloneRow),
    solo_workspaces: soloWorkspaces.map(cloneRow),
    tasks: tasks.map(cloneRow),
    task_dependencies: taskDependencies.map(cloneRow),
    task_completion_events: completionEvents.map(cloneRow),
    task_reopen_events: reopenEvents.map(cloneRow),
    task_audit_logs: taskAuditLogs.map(cloneRow),
    task_assignments: [],
    nextIds: {
      tasks:
        tasks.reduce((max, t) => Math.max(max, Number(t.id || 0)), 0) + 1,
      task_completion_events:
        completionEvents.reduce((max, e) => Math.max(max, Number(e.id || 0)), 0) + 1,
      task_reopen_events:
        reopenEvents.reduce((max, e) => Math.max(max, Number(e.id || 0)), 0) + 1,
      task_audit_logs:
        taskAuditLogs.reduce((max, a) => Math.max(max, Number(a.id || 0)), 0) + 1,
    },
    queryLog: [],
  };

  function cloneState(src) {
    return {
      users: src.users.map(cloneRow),
      solo_workspaces: src.solo_workspaces.map(cloneRow),
      tasks: src.tasks.map(cloneRow),
      task_dependencies: src.task_dependencies.map(cloneRow),
      task_completion_events: src.task_completion_events.map(cloneRow),
      task_reopen_events: src.task_reopen_events.map(cloneRow),
      task_audit_logs: src.task_audit_logs.map(cloneRow),
      task_assignments: src.task_assignments.map(cloneRow),
      nextIds: { ...src.nextIds },
      queryLog: src.queryLog.map((q) => ({ ...q })),
    };
  }

  function commitState(nextState) {
    state.users = nextState.users.map(cloneRow);
    state.solo_workspaces = nextState.solo_workspaces.map(cloneRow);
    state.tasks = nextState.tasks.map(cloneRow);
    state.task_dependencies = nextState.task_dependencies.map(cloneRow);
    state.task_completion_events = nextState.task_completion_events.map(cloneRow);
    state.task_reopen_events = nextState.task_reopen_events.map(cloneRow);
    state.task_audit_logs = nextState.task_audit_logs.map(cloneRow);
    state.task_assignments = nextState.task_assignments.map(cloneRow);
    state.nextIds = { ...nextState.nextIds };
    state.queryLog = nextState.queryLog.map((q) => ({ ...q }));
  }

  let clockTick = 0;
  function nextNowDate() {
    clockTick += 1000;
    return new Date(Date.UTC(2026, 11, 13, 12, 0, 0) + clockTick);
  }

  function stripAlias(col) {
    const asMatch = /^(.*?)\s+as\s+(.*)$/i.exec(col);
    const expr = asMatch ? asMatch[1].trim() : col.trim();
    const alias = asMatch ? asMatch[2].trim() : null;
    const dotParts = expr.split('.');
    const bare = dotParts[dotParts.length - 1];
    return { expr, bare, alias: alias || bare };
  }

  function createQuery(tableSpec, targetState = state) {
    const [baseTable] = String(tableSpec).trim().split(/\s+as\s+/i);
    const baseAlias =
      /\s+as\s+([^\s]+)$/i.exec(String(tableSpec).trim())?.[1] || baseTable;

    const joins = [];
    const predicates = [];
    const orders = [];
    let selectedCols = null;

    function resolveRowVal(row, key) {
      if (Object.prototype.hasOwnProperty.call(row, key)) {
        return row[key];
      }
      const { bare } = stripAlias(key);
      return row[bare];
    }

    function executeJoinAndFilter() {
      const sourceRows = targetState[baseTable] || [];
      let working = sourceRows.map((r) => {
        const tagged = { ...r };
        for (const [k, v] of Object.entries(r)) {
          tagged[`${baseAlias}.${k}`] = v;
        }
        return tagged;
      });

      for (const j of joins) {
        const joinSource = targetState[j.table] || [];
        const readSide = (leftRow, rightRow, colExpr) => {
          const cleanExpr = stripAlias(colExpr).expr;
          if (cleanExpr.startsWith(`${j.alias}.`)) {
            return rightRow[cleanExpr.slice(j.alias.length + 1)];
          }
          return resolveRowVal(leftRow, cleanExpr);
        };
        const nextWorking = [];
        for (const leftRow of working) {
          const matches = joinSource.filter(
            (rightRow) =>
              readSide(leftRow, rightRow, j.leftCol) ===
              readSide(leftRow, rightRow, j.rightCol),
          );

          if (matches.length > 0) {
            for (const match of matches) {
              const merged = { ...leftRow };
              for (const [k, v] of Object.entries(match)) {
                merged[`${j.alias}.${k}`] = v;
              }
              nextWorking.push(merged);
            }
          } else if (j.type === 'left') {
            nextWorking.push({ ...leftRow });
          }
        }
        working = nextWorking;
      }

      return working.filter((row) =>
        predicates.every((p) => {
          if (p.type === 'eqObj') {
            return Object.entries(p.obj).every(
              ([k, v]) => resolveRowVal(row, k) === v,
            );
          }
          if (p.type === 'eqCol') {
            return resolveRowVal(row, p.col) === p.val;
          }
          if (p.type === 'neqCol') {
            return resolveRowVal(row, p.col) !== p.val;
          }
          if (p.type === 'inCol') {
            const val = resolveRowVal(row, p.col);
            return p.vals.includes(val);
          }
          return true;
        }),
      );
    }

    const qb = {
      select(...cols) {
        selectedCols = cols.flat();
        return qb;
      },
      innerJoin(targetSpec, leftCol, rightCol) {
        const [tbl] = String(targetSpec).trim().split(/\s+as\s+/i);
        const alias =
          /\s+as\s+([^\s]+)$/i.exec(String(targetSpec).trim())?.[1] || tbl;
        joins.push({ type: 'inner', table: tbl, alias, leftCol, rightCol });
        return qb;
      },
      leftJoin(targetSpec, leftCol, rightCol) {
        const [tbl] = String(targetSpec).trim().split(/\s+as\s+/i);
        const alias =
          /\s+as\s+([^\s]+)$/i.exec(String(targetSpec).trim())?.[1] || tbl;
        joins.push({ type: 'left', table: tbl, alias, leftCol, rightCol });
        return qb;
      },
      where(arg1, arg2) {
        if (typeof arg1 === 'object' && arg1 !== null) {
          predicates.push({ type: 'eqObj', obj: arg1 });
        } else if (arg2 !== undefined) {
          predicates.push({ type: 'eqCol', col: arg1, val: arg2 });
        }
        return qb;
      },
      whereNot(col, val) {
        predicates.push({ type: 'neqCol', col, val });
        return qb;
      },
      whereIn(col, vals) {
        predicates.push({ type: 'inCol', col, vals });
        return qb;
      },
      orderBy(col, dir = 'asc') {
        orders.push({ col, dir: String(dir).toLowerCase() });
        return qb;
      },
      forUpdate() {
        return qb;
      },
      async first() {
        const rows = await qb;
        return rows[0];
      },
      async insert(payload) {
        targetState.queryLog.push({ op: 'insert', table: baseTable });
        if (failOnInsertTable && baseTable === failOnInsertTable) {
          throw new Error(`Simulated insert failure on ${baseTable}`);
        }
        const now = nextNowDate();
        const id = targetState.nextIds[baseTable]++;
        if (baseTable === 'tasks') {
          const row = {
            id,
            scope_type: payload.scope_type,
            solo_workspace_id: payload.solo_workspace_id ?? null,
            team_id: payload.team_id ?? null,
            project_id: payload.project_id ?? null,
            title: payload.title,
            description: payload.description ?? null,
            priority: payload.priority ?? 'medium',
            workflow_status: payload.workflow_status ?? 'pending',
            progress_percent: payload.progress_percent ?? 0,
            due_date: payload.due_date ?? null,
            created_by: payload.created_by,
            source_request_id: payload.source_request_id ?? null,
            is_archived: payload.is_archived ?? 0,
            archived_at: payload.archived_at ?? null,
            archived_by: payload.archived_by ?? null,
            completed_at: payload.completed_at ?? null,
            completed_by: payload.completed_by ?? null,
            created_at: payload.created_at ?? now,
            updated_at: payload.updated_at ?? now,
          };
          assertTaskCheckConstraints(row);
          targetState.tasks.push(row);
          return [id];
        }

        if (baseTable === 'task_completion_events') {
          if (payload.previous_progress < 0 || payload.previous_progress > 99) {
            throw new Error('CHECK chk_task_completion_prev_progress violated.');
          }
          targetState.task_completion_events.push({
            id,
            task_id: payload.task_id,
            completed_by: payload.completed_by,
            assignee_user_id_at_completion:
              payload.assignee_user_id_at_completion ?? null,
            previous_progress: payload.previous_progress,
            completed_at: payload.completed_at ?? now,
          });
          return [id];
        }

        if (baseTable === 'task_reopen_events') {
          if (
            payload.selected_progress < 1 ||
            payload.selected_progress > 99
          ) {
            throw new Error('CHECK chk_task_reopen_selected_progress violated.');
          }
          if (payload.reason === null || payload.reason === undefined) {
            throw new Error('reason cannot be null.');
          }
          targetState.task_reopen_events.push({
            id,
            task_id: payload.task_id,
            reopened_by: payload.reopened_by,
            selected_progress: payload.selected_progress,
            reason: payload.reason,
            reopened_at: payload.reopened_at ?? now,
          });
          return [id];
        }

        if (baseTable === 'task_audit_logs') {
          if (payload.task_id == null && payload.task_request_id == null) {
            throw new Error('CHECK chk_task_audit_target_present violated.');
          }
          if (!payload.actor_user_id || !payload.action_type) {
            throw new Error('task_audit_logs requires actor_user_id and action_type.');
          }
          targetState.task_audit_logs.push({
            id,
            task_id: payload.task_id ?? null,
            task_request_id: payload.task_request_id ?? null,
            actor_user_id: payload.actor_user_id,
            action_type: payload.action_type,
            before_json: payload.before_json ?? null,
            after_json: payload.after_json ?? null,
            created_at: payload.created_at ?? now,
          });
          return [id];
        }

        throw new Error(`Unsupported insert on ${baseTable}`);
      },
      async update(patch) {
        targetState.queryLog.push({ op: 'update', table: baseTable });
        const matched = executeJoinAndFilter();
        let count = 0;
        for (const m of matched) {
          const target = targetState[baseTable].find((r) => r.id === m.id);
          if (!target) continue;
          const resolvedPatch = {};
          for (const [k, v] of Object.entries(patch)) {
            resolvedPatch[k] = v && v.__nowFn ? nextNowDate() : v;
          }
          const candidate = { ...target, ...resolvedPatch };
          if (baseTable === 'tasks') {
            assertTaskCheckConstraints(candidate);
          }
          Object.assign(target, candidate);
          count += 1;
        }
        return count;
      },
      then(resolve, reject) {
        try {
          targetState.queryLog.push({ op: 'select', table: baseTable });
          let rows = executeJoinAndFilter();
          if (orders.length > 0) {
            rows = [...rows].sort((a, b) => {
              for (const ord of orders) {
                const va = resolveRowVal(a, ord.col);
                const vb = resolveRowVal(b, ord.col);
                const na = va instanceof Date ? va.getTime() : va;
                const nb = vb instanceof Date ? vb.getTime() : vb;
                if (na < nb) return ord.dir === 'desc' ? 1 : -1;
                if (na > nb) return ord.dir === 'desc' ? -1 : 1;
              }
              return 0;
            });
          }

          const projected = rows.map((row) => {
            if (!selectedCols || selectedCols.includes('*')) {
              const clean = {};
              for (const k of Object.keys(row)) {
                if (!k.includes('.')) clean[k] = row[k];
              }
              return clean;
            }
            const out = {};
            for (const col of selectedCols) {
              const { expr, bare, alias } = stripAlias(col);
              out[alias] = Object.prototype.hasOwnProperty.call(row, expr)
                ? row[expr]
                : row[bare];
            }
            return out;
          });
          resolve(projected);
        } catch (err) {
          reject(err);
        }
      },
    };

    return qb;
  }

  function db(tableSpec) {
    return createQuery(tableSpec);
  }

  db.fn = {
    now() {
      return { __nowFn: true };
    },
  };
  db.raw = async () => [[{ threadId: 1 }]];
  db.transaction = async (work) => {
    const workingState = cloneState(state);
    const trx = (tableSpec) => createQuery(tableSpec, workingState);
    trx.fn = db.fn;
    trx.raw = db.raw;
    const result = await work(trx);
    commitState(workingState);
    return result;
  };
  db._state = state;
  return db;
}

function createSeededDb(overrides = {}) {
  return createFakeSoloTaskDb({
    users: [
      { id: 1, display_name: 'Alice Solo' },
      { id: 2, display_name: 'Bob Member' },
    ],
    soloWorkspaces: [
      { id: 10, owner_user_id: 1, name: 'Personal Workspace', timezone: 'Asia/Manila' },
      { id: 20, owner_user_id: 2, name: 'Bob Workspace', timezone: 'UTC' },
    ],
    tasks: [
      {
        id: 101,
        scope_type: 'solo',
        solo_workspace_id: 10,
        team_id: null,
        project_id: null,
        title: 'Alice Active Task',
        description: 'Prepare slides',
        priority: 'high',
        workflow_status: 'in_progress',
        progress_percent: 40,
        due_date: '2026-12-13',
        created_by: 1,
        is_archived: 0,
        archived_at: null,
        archived_by: null,
        completed_at: null,
        completed_by: null,
        created_at: new Date('2026-12-10T08:00:00Z'),
        updated_at: new Date('2026-12-10T09:00:00Z'),
      },
      {
        id: 102,
        scope_type: 'solo',
        solo_workspace_id: 10,
        team_id: null,
        project_id: null,
        title: 'Alice Archived Task',
        description: null,
        priority: 'low',
        workflow_status: 'pending',
        progress_percent: 0,
        due_date: '2026-12-01',
        created_by: 1,
        is_archived: 1,
        archived_at: new Date('2026-12-05T08:00:00Z'),
        archived_by: 1,
        completed_at: null,
        completed_by: null,
        created_at: new Date('2026-12-01T08:00:00Z'),
        updated_at: new Date('2026-12-05T08:00:00Z'),
      },
      {
        id: 201,
        scope_type: 'solo',
        solo_workspace_id: 20,
        team_id: null,
        project_id: null,
        title: 'Bob Private Task',
        description: 'Secret',
        priority: 'medium',
        workflow_status: 'pending',
        progress_percent: 0,
        due_date: null,
        created_by: 2,
        is_archived: 0,
        archived_at: null,
        archived_by: null,
        completed_at: null,
        completed_by: null,
        created_at: new Date('2026-12-11T08:00:00Z'),
        updated_at: new Date('2026-12-11T08:00:00Z'),
      },
      {
        id: 301,
        scope_type: 'team',
        solo_workspace_id: null,
        team_id: 50,
        project_id: null,
        title: 'Collaborative Team Task',
        description: null,
        priority: 'high',
        workflow_status: 'pending',
        progress_percent: 0,
        due_date: '2026-12-15',
        created_by: 1,
        is_archived: 0,
        archived_at: null,
        archived_by: null,
        completed_at: null,
        completed_by: null,
        created_at: new Date('2026-12-11T09:00:00Z'),
        updated_at: new Date('2026-12-11T09:00:00Z'),
      },
    ],
    ...overrides,
  });
}

test('createSoloTask derives workspace from userId, ignores spoofed workspace/owner IDs, and inserts zero assignments', async () => {
  const db = createSeededDb();
  const res = await createSoloTask(
    {
      userId: 1,
      payload: {
        title: '  New Personal Task  ',
        description: '  Review schema  ',
        priority: 'high',
        dueDate: '2026-12-20',
        soloWorkspaceId: 20,
        ownerId: 2,
        createdBy: 2,
        progress: 100,
        status: 'completed',
      },
    },
    { dbOverride: db },
  );

  assert.equal(res.ok, true);
  assert.equal(res.status, 201);
  assert.equal(res.task.scopeType, 'solo');
  assert.equal(res.task.soloWorkspaceId, 10);
  assert.equal(res.task.createdBy, 1);
  assert.equal(res.task.progress, 0);
  assert.equal(res.task.status, 'pending');
  assert.equal(res.task.dueDate, '2026-12-20');
  assert.equal(db._state.task_assignments.length, 0);
});

test('listSoloTasks excludes archived tasks by default, derives timezone overdue accurately, and avoids N+1 queries', async () => {
  const db = createSeededDb();
  await createSoloTask(
    { userId: 1, payload: { title: 'Task A', dueDate: '2026-12-14' } },
    { dbOverride: db },
  );
  await createSoloTask(
    { userId: 1, payload: { title: 'Task B', dueDate: '2026-12-15' } },
    { dbOverride: db },
  );
  db._state.queryLog.length = 0;

  // 2026-12-13T20:00:00Z is 2026-12-14 in Asia/Manila -> task due 2026-12-13 is overdue!
  const listRes = await listSoloTasks(
    { userId: 1, includeArchived: false },
    { dbOverride: db, now: new Date('2026-12-13T20:00:00.000Z') },
  );

  assert.equal(listRes.ok, true);
  assert.equal(listRes.workspace.timezone, 'Asia/Manila');
  assert.equal(listRes.workspace.effectiveLocalDate, '2026-12-14');
  assert.equal(listRes.tasks.length, 3);
  assert.equal(listRes.tasks.some((t) => t.id === 102), false);
  assert.equal(listRes.tasks.some((t) => t.id === 201), false);
  assert.equal(listRes.tasks.some((t) => t.id === 301), false);

  const task101 = listRes.tasks.find((t) => t.id === 101);
  assert.equal(task101.isOverdue, true);

  // Constant 4 queries regardless of task count: solo_workspaces, tasks, task_completion_events, task_reopen_events.
  assert.equal(db._state.queryLog.length, 4);
  assert.deepEqual(
    db._state.queryLog.map((q) => q.table),
    [
      'solo_workspaces',
      'tasks',
      'task_completion_events',
      'task_reopen_events',
    ],
  );
});

test('anti-IDOR blocks accessing, editing, completing, reopening, or archiving other users or non-solo tasks', async () => {
  const db = createSeededDb();

  for (const targetId of [201, 301, 9999]) {
    const getRes = await getSoloTaskById({ userId: 1, taskId: targetId }, { dbOverride: db });
    assert.equal(getRes.ok, false);
    assert.equal(getRes.status, 404);

    const patchRes = await updateSoloTaskDetails(
      { userId: 1, taskId: targetId, payload: { title: 'Hijack attempt' } },
      { dbOverride: db },
    );
    assert.equal(patchRes.status, 404);

    const progRes = await updateSoloTaskProgress(
      { userId: 1, taskId: targetId, payload: { progress: 50 } },
      { dbOverride: db },
    );
    assert.equal(progRes.status, 404);

    const compRes = await completeSoloTask({ userId: 1, taskId: targetId }, { dbOverride: db });
    assert.equal(compRes.status, 404);

    const reopenRes = await reopenSoloTask(
      { userId: 1, taskId: targetId, payload: { progress: 50, reason: 'Try reopen' } },
      { dbOverride: db },
    );
    assert.equal(reopenRes.status, 404);

    const archRes = await archiveSoloTask({ userId: 1, taskId: targetId }, { dbOverride: db });
    assert.equal(archRes.status, 404);
  }
});

test('progress 0-99 updates never auto-complete, while explicit complete + reopen preserve dueDate and full history', async () => {
  const db = createSeededDb();

  // Progress 99 keeps status in_progress and rejects 100
  const p99 = await updateSoloTaskProgress(
    { userId: 1, taskId: 101, payload: { progress: 99 } },
    { dbOverride: db },
  );
  assert.equal(p99.ok, true);
  assert.equal(p99.task.progress, 99);
  assert.equal(p99.task.status, 'in_progress');
  assert.equal(p99.task.completionHistory.length, 0);

  const p100 = await updateSoloTaskProgress(
    { userId: 1, taskId: 101, payload: { progress: 100 } },
    { dbOverride: db },
  );
  assert.equal(p100.ok, false);
  assert.equal(p100.status, 422);

  // Explicit completion #1
  const c1 = await completeSoloTask({ userId: 1, taskId: 101 }, { dbOverride: db });
  assert.equal(c1.ok, true);
  assert.equal(c1.task.status, 'completed');
  assert.equal(c1.task.progress, 100);
  assert.equal(c1.task.dueDate, '2026-12-13');
  assert.equal(c1.task.completedBy, 1);
  assert.ok(c1.task.completedAt);
  assert.equal(c1.task.completionHistory.length, 1);
  assert.equal(c1.task.completionHistory[0].previousProgress, 99);
  assert.equal(c1.task.completionHistory[0].completedByName, 'Alice Solo');

  // Reopen preserves dueDate and prior completion history, clears current completion columns
  const r1 = await reopenSoloTask(
    {
      userId: 1,
      taskId: 101,
      payload: { progress: 75, reason: '  Need final review pass  ' },
    },
    { dbOverride: db },
  );
  assert.equal(r1.ok, true);
  assert.equal(r1.task.status, 'in_progress');
  assert.equal(r1.task.progress, 75);
  assert.equal(r1.task.dueDate, '2026-12-13');
  assert.equal(r1.task.completedAt, null);
  assert.equal(r1.task.completedBy, null);
  assert.equal(r1.task.completionHistory.length, 1);
  assert.equal(r1.task.reopenHistory.length, 1);
  assert.equal(r1.task.reopenHistory[0].progress, 75);
  assert.equal(r1.task.reopenHistory[0].reason, 'Need final review pass');

  // Progress back to 0 sets pending
  const p0 = await updateSoloTaskProgress(
    { userId: 1, taskId: 101, payload: { progress: 0 } },
    { dbOverride: db },
  );
  assert.equal(p0.ok, true);
  assert.equal(p0.task.status, 'pending');
  assert.equal(p0.task.progress, 0);

  // Explicit completion #2 preserves completion #1 and reopen #1
  const c2 = await completeSoloTask({ userId: 1, taskId: 101 }, { dbOverride: db });
  assert.equal(c2.ok, true);
  assert.equal(c2.task.completionHistory.length, 2);
  assert.equal(c2.task.completionHistory[1].previousProgress, 0);
  assert.equal(c2.task.reopenHistory.length, 1);
  assert.equal(c2.task.dueDate, '2026-12-13');
});

test('completeSoloTask blocks completion when unarchived incomplete prerequisite exists in task_dependencies', async () => {
  const db = createSeededDb();
  await createSoloTask(
    { userId: 1, payload: { title: 'Prerequisite Task' } },
    { dbOverride: db },
  );
  const prereqId = db._state.tasks[db._state.tasks.length - 1].id;
  db._state.task_dependencies.push({
    id: 1,
    task_id: 101,
    prerequisite_task_id: prereqId,
    created_by: 1,
    created_at: new Date(),
  });

  const blocked = await completeSoloTask({ userId: 1, taskId: 101 }, { dbOverride: db });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.code, 'DEPENDENCY_BLOCKED');

  // Completing the prerequisite unblocks dependent completion
  await completeSoloTask({ userId: 1, taskId: prereqId }, { dbOverride: db });
  const unblocked = await completeSoloTask({ userId: 1, taskId: 101 }, { dbOverride: db });
  assert.equal(unblocked.ok, true);
  assert.equal(unblocked.task.status, 'completed');
});

test('archiveSoloTask archives safely, is idempotent, and rejects mutations on archived tasks', async () => {
  const db = createSeededDb();

  const archRes = await archiveSoloTask({ userId: 1, taskId: 101 }, { dbOverride: db });
  assert.equal(archRes.ok, true);
  assert.equal(archRes.task.isArchived, true);
  assert.ok(archRes.task.archivedAt);

  // Idempotent repeat archive preserves original timestamp and succeeds
  const repeatArch = await archiveSoloTask({ userId: 1, taskId: 101 }, { dbOverride: db });
  assert.equal(repeatArch.ok, true);
  assert.equal(repeatArch.task.archivedAt, archRes.task.archivedAt);

  // Excluded from normal list
  const listRes = await listSoloTasks({ userId: 1 }, { dbOverride: db });
  assert.equal(listRes.tasks.some((t) => t.id === 101), false);

  // Mutations on archived task fail with 409 TASK_ARCHIVED
  const editArchived = await updateSoloTaskDetails(
    { userId: 1, taskId: 101, payload: { title: 'Updated' } },
    { dbOverride: db },
  );
  assert.equal(editArchived.status, 409);
  assert.equal(editArchived.code, 'TASK_ARCHIVED');

  const progArchived = await updateSoloTaskProgress(
    { userId: 1, taskId: 101, payload: { progress: 10 } },
    { dbOverride: db },
  );
  assert.equal(progArchived.status, 409);

  const compArchived = await completeSoloTask({ userId: 1, taskId: 101 }, { dbOverride: db });
  assert.equal(compArchived.status, 409);

  const reopenArchived = await reopenSoloTask(
    { userId: 1, taskId: 101, payload: { progress: 50, reason: 'Try reopen' } },
    { dbOverride: db },
  );
  assert.equal(reopenArchived.status, 409);
});

test('Solo Task lifecycle writes accurate task_audit_logs entries without changing event tables or API behavior', async () => {
  const db = createSeededDb();

  // 1. Creation -> 'created'
  const createdRes = await createSoloTask(
    {
      userId: 1,
      payload: {
        title: 'Audit Telemetry Task',
        description: 'Initial details',
        priority: 'medium',
        dueDate: '2026-12-20',
      },
    },
    { dbOverride: db },
  );
  assert.equal(createdRes.ok, true);
  const taskId = createdRes.task.id;

  const createLogs = db._state.task_audit_logs.filter(
    (row) => row.task_id === taskId,
  );
  assert.equal(createLogs.length, 1);
  assert.equal(createLogs[0].action_type, 'created');
  assert.equal(createLogs[0].actor_user_id, 1);
  assert.equal(createLogs[0].task_request_id, null);
  assert.equal(createLogs[0].before_json, null);
  assert.deepEqual(JSON.parse(createLogs[0].after_json), {
    scope_type: 'solo',
    solo_workspace_id: 10,
    title: 'Audit Telemetry Task',
    description: 'Initial details',
    priority: 'medium',
    workflow_status: 'pending',
    progress_percent: 0,
    due_date: '2026-12-20',
    is_archived: 0,
  });

  // 2. Details update -> 'details_updated'
  const updateRes = await updateSoloTaskDetails(
    {
      userId: 1,
      taskId,
      payload: {
        title: 'Audit Telemetry Task v2',
        description: 'Revised details',
        priority: 'high',
        dueDate: '2026-12-24',
      },
    },
    { dbOverride: db },
  );
  assert.equal(updateRes.ok, true);

  // 3. Progress update -> 'progress_updated'
  const progressRes = await updateSoloTaskProgress(
    { userId: 1, taskId, payload: { progress: 60 } },
    { dbOverride: db },
  );
  assert.equal(progressRes.ok, true);

  // 4. Completion -> 'completed' + task_completion_events
  const completeRes = await completeSoloTask({ userId: 1, taskId }, { dbOverride: db });
  assert.equal(completeRes.ok, true);
  assert.equal(completeRes.task.completionHistory.length, 1);

  // 5. Reopen -> 'reopened' + task_reopen_events (completion events preserved)
  const reopenRes = await reopenSoloTask(
    { userId: 1, taskId, payload: { progress: 45, reason: 'Needs QA check' } },
    { dbOverride: db },
  );
  assert.equal(reopenRes.ok, true);
  assert.equal(reopenRes.task.completionHistory.length, 1);
  assert.equal(reopenRes.task.reopenHistory.length, 1);

  // 6. Archive -> 'archived', and idempotent repeat archive creates no duplicate audit log
  const archiveRes1 = await archiveSoloTask({ userId: 1, taskId }, { dbOverride: db });
  assert.equal(archiveRes1.ok, true);
  const archiveRes2 = await archiveSoloTask({ userId: 1, taskId }, { dbOverride: db });
  assert.equal(archiveRes2.ok, true);

  const taskLogs = db._state.task_audit_logs.filter((row) => row.task_id === taskId);
  assert.deepEqual(
    taskLogs.map((row) => row.action_type),
    ['created', 'details_updated', 'progress_updated', 'completed', 'reopened', 'archived'],
  );

  const detailsLog = taskLogs[1];
  assert.deepEqual(JSON.parse(detailsLog.before_json), {
    title: 'Audit Telemetry Task',
    description: 'Initial details',
    priority: 'medium',
    due_date: '2026-12-20',
  });
  assert.deepEqual(JSON.parse(detailsLog.after_json), {
    title: 'Audit Telemetry Task v2',
    description: 'Revised details',
    priority: 'high',
    due_date: '2026-12-24',
  });

  const progressLog = taskLogs[2];
  assert.deepEqual(JSON.parse(progressLog.before_json), {
    workflow_status: 'pending',
    progress_percent: 0,
  });
  assert.deepEqual(JSON.parse(progressLog.after_json), {
    workflow_status: 'in_progress',
    progress_percent: 60,
  });

  const completedLog = taskLogs[3];
  assert.deepEqual(JSON.parse(completedLog.before_json), {
    workflow_status: 'in_progress',
    progress_percent: 60,
  });
  assert.deepEqual(JSON.parse(completedLog.after_json), {
    workflow_status: 'completed',
    progress_percent: 100,
    due_date: '2026-12-24',
  });

  const reopenedLog = taskLogs[4];
  assert.deepEqual(JSON.parse(reopenedLog.before_json), {
    workflow_status: 'completed',
    progress_percent: 100,
  });
  assert.deepEqual(JSON.parse(reopenedLog.after_json), {
    workflow_status: 'in_progress',
    progress_percent: 45,
    due_date: '2026-12-24',
    reason: 'Needs QA check',
  });

  const archivedLog = taskLogs[5];
  assert.deepEqual(JSON.parse(archivedLog.before_json), {
    is_archived: 0,
    workflow_status: 'in_progress',
    progress_percent: 45,
  });
  assert.deepEqual(JSON.parse(archivedLog.after_json), {
    is_archived: 1,
    workflow_status: 'in_progress',
    progress_percent: 45,
  });

  // Ensure no secrets or tokens leak into serialized audit logs
  const serializedLogs = JSON.stringify(taskLogs).toLowerCase();
  assert.equal(serializedLogs.includes('password'), false);
  assert.equal(serializedLogs.includes('token'), false);
});

test('Solo Task mutations roll back atomically when task_audit_logs insert fails', async () => {
  const db = createSeededDb({ failOnInsertTable: 'task_audit_logs' });
  const initialTaskCount = db._state.tasks.length;
  const initialTask101 = { ...db._state.tasks.find((t) => t.id === 101) };

  await assert.rejects(
    () =>
      createSoloTask(
        { userId: 1, payload: { title: 'Rollback Creation Test' } },
        { dbOverride: db },
      ),
    /Simulated insert failure on task_audit_logs/,
  );
  assert.equal(db._state.tasks.length, initialTaskCount);

  await assert.rejects(
    () =>
      updateSoloTaskDetails(
        { userId: 1, taskId: 101, payload: { title: 'Rollback Edit', priority: 'low' } },
        { dbOverride: db },
      ),
    /Simulated insert failure on task_audit_logs/,
  );
  assert.equal(db._state.tasks.find((t) => t.id === 101).title, initialTask101.title);
  assert.equal(db._state.tasks.find((t) => t.id === 101).priority, initialTask101.priority);

  await assert.rejects(
    () =>
      updateSoloTaskProgress(
        { userId: 1, taskId: 101, payload: { progress: 75 } },
        { dbOverride: db },
      ),
    /Simulated insert failure on task_audit_logs/,
  );
  assert.equal(db._state.tasks.find((t) => t.id === 101).progress_percent, 40);

  await assert.rejects(
    () => completeSoloTask({ userId: 1, taskId: 101 }, { dbOverride: db }),
    /Simulated insert failure on task_audit_logs/,
  );
  assert.equal(db._state.tasks.find((t) => t.id === 101).workflow_status, 'in_progress');
  assert.equal(db._state.task_completion_events.length, 0);

  await assert.rejects(
    () => archiveSoloTask({ userId: 1, taskId: 101 }, { dbOverride: db }),
    /Simulated insert failure on task_audit_logs/,
  );
  assert.equal(db._state.tasks.find((t) => t.id === 101).is_archived, 0);
  assert.equal(db._state.task_audit_logs.length, 0);

  // Also verify reopen rollback when a task is completed
  const completedTaskDb = createSeededDb({
    failOnInsertTable: 'task_audit_logs',
    tasks: [
      {
        id: 105,
        scope_type: 'solo',
        solo_workspace_id: 10,
        team_id: null,
        project_id: null,
        title: 'Completed Solo Task',
        description: null,
        priority: 'medium',
        workflow_status: 'completed',
        progress_percent: 100,
        due_date: '2026-12-20',
        created_by: 1,
        is_archived: 0,
        archived_at: null,
        archived_by: null,
        completed_at: new Date('2026-12-12T10:00:00Z'),
        completed_by: 1,
        created_at: new Date('2026-12-10T08:00:00Z'),
        updated_at: new Date('2026-12-12T10:00:00Z'),
      },
    ],
  });
  await assert.rejects(
    () =>
      reopenSoloTask(
        { userId: 1, taskId: 105, payload: { progress: 50, reason: 'Rollback reopen' } },
        { dbOverride: completedTaskDb },
      ),
    /Simulated insert failure on task_audit_logs/,
  );
  assert.equal(completedTaskDb._state.tasks.find((t) => t.id === 105).workflow_status, 'completed');
  assert.equal(completedTaskDb._state.tasks.find((t) => t.id === 105).progress_percent, 100);
  assert.equal(completedTaskDb._state.task_reopen_events.length, 0);
  assert.equal(completedTaskDb._state.task_audit_logs.length, 0);
});
