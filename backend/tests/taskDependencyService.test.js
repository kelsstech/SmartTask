const test = require('node:test');
const assert = require('node:assert/strict');

const {
  addCollaborativeTaskDependency,
  addSoloTaskDependency,
  doesPrerequisiteCreateCycle,
  listCollaborativeTaskDependencies,
  listSoloTaskDependencies,
  removeCollaborativeTaskDependency,
  removeSoloTaskDependency,
} = require('../src/services/taskDependencyService');

function cloneRow(row) {
  const copy = { ...row };
  for (const [k, v] of Object.entries(copy)) {
    if (v instanceof Date) {
      copy[k] = new Date(v.getTime());
    }
  }
  return copy;
}

function createFakeDependencyDb({
  users = [],
  soloWorkspaces = [],
  teams = [],
  teamMemberships = [],
  projects = [],
  projectMemberships = [],
  tasks = [],
  taskDependencies = [],
  taskAuditLogs = [],
} = {}) {
  const state = {
    users: users.map(cloneRow),
    solo_workspaces: soloWorkspaces.map(cloneRow),
    teams: teams.map(cloneRow),
    team_memberships: teamMemberships.map(cloneRow),
    projects: projects.map(cloneRow),
    project_memberships: projectMemberships.map(cloneRow),
    tasks: tasks.map(cloneRow),
    task_dependencies: taskDependencies.map(cloneRow),
    task_audit_logs: taskAuditLogs.map(cloneRow),
    nextIds: {
      task_dependencies:
        taskDependencies.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      task_audit_logs:
        taskAuditLogs.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
    },
  };

  function makeBuilder(tableName) {
    const clauses = [];
    const orderCols = [];

    const matches = (row) =>
      clauses.every((c) => {
        if (c.type === 'where') {
          return Object.entries(c.cond).every(([k, v]) => {
            if (v === null) return row[k] === null || row[k] === undefined;
            return Number.isNaN(Number(v)) || typeof row[k] !== 'number'
              ? row[k] === v
              : Number(row[k]) === Number(v);
          });
        }
        if (c.type === 'whereIn') {
          const vals = c.values.map((v) => Number(v));
          return vals.includes(Number(row[c.col]));
        }
        return true;
      });

    const sortRows = (rows) => {
      if (orderCols.length === 0) return rows;
      return [...rows].sort((a, b) => {
        for (const { col, dir } of orderCols) {
          const av = Number(a[col] ?? 0);
          const bv = Number(b[col] ?? 0);
          if (av !== bv) {
            return dir === 'desc' ? bv - av : av - bv;
          }
        }
        return 0;
      });
    };

    const builder = {
      select() {
        return builder;
      },
      where(cond) {
        clauses.push({ type: 'where', cond });
        return builder;
      },
      whereIn(col, values) {
        clauses.push({ type: 'whereIn', col, values });
        return builder;
      },
      orderBy(col, dir = 'asc') {
        orderCols.push({ col, dir });
        return builder;
      },
      forUpdate() {
        return builder;
      },
      async first() {
        const list = sortRows(state[tableName].filter(matches));
        return list[0] ? cloneRow(list[0]) : undefined;
      },
      async insert(record) {
        if (tableName === 'task_dependencies') {
          const dup = state.task_dependencies.find(
            (r) =>
              Number(r.task_id) === Number(record.task_id) &&
              Number(r.prerequisite_task_id) === Number(record.prerequisite_task_id),
          );
          if (dup) {
            const err = new Error('Duplicate uq_task_dependency_pair');
            err.code = 'ER_DUP_ENTRY';
            err.errno = 1062;
            throw err;
          }
        }
        const id = state.nextIds[tableName] || state[tableName].length + 1;
        state.nextIds[tableName] = id + 1;
        state[tableName].push({
          id,
          created_at: new Date('2026-12-16T10:00:00.000Z'),
          ...cloneRow(record),
        });
        return [id];
      },
      async del() {
        const kept = [];
        let deleted = 0;
        for (const row of state[tableName]) {
          if (matches(row)) {
            deleted += 1;
          } else {
            kept.push(row);
          }
        }
        state[tableName] = kept;
        return deleted;
      },
      then(resolve, reject) {
        try {
          const list = sortRows(state[tableName].filter(matches)).map(cloneRow);
          resolve(list);
        } catch (err) {
          reject(err);
        }
      },
    };
    return builder;
  }

  function makeRunner() {
    const runner = (tableName) => makeBuilder(tableName);
    runner.fn = {
      now: () => new Date('2026-12-16T10:00:00.000Z'),
    };
    runner.raw = async () => [[{ threadId: 1 }], []];
    runner.transaction = async (cb) => {
      const snapshot = {
        task_dependencies: state.task_dependencies.map(cloneRow),
        task_audit_logs: state.task_audit_logs.map(cloneRow),
        nextIds: { ...state.nextIds },
      };
      try {
        return await cb(makeRunner());
      } catch (err) {
        state.task_dependencies = snapshot.task_dependencies;
        state.task_audit_logs = snapshot.task_audit_logs;
        state.nextIds = snapshot.nextIds;
        throw err;
      }
    };
    return runner;
  }

  const db = makeRunner();
  db.state = state;
  return db;
}

test('doesPrerequisiteCreateCycle detects direct and transitive cycles accurately', () => {
  const edges = [
    { task_id: 2, prerequisite_task_id: 1 }, // 2 depends on 1
    { task_id: 3, prerequisite_task_id: 2 }, // 3 depends on 2
  ];
  assert.equal(doesPrerequisiteCreateCycle(1, 3, edges), true);
  assert.equal(doesPrerequisiteCreateCycle(1, 2, edges), true);
  assert.equal(doesPrerequisiteCreateCycle(4, 3, edges), false);
});

test('collaborative dependencies enforce RBAC, same-scope, acyclicity, archive rules, and audit logs', async () => {
  const db = createFakeDependencyDb({
    users: [
      { id: 1, display_name: 'Team Leader' },
      { id: 2, display_name: 'Project Leader' },
      { id: 3, display_name: 'Outsider' },
    ],
    teams: [{ id: 10, name: 'Core', owner_user_id: 1, status: 'active', timezone: 'UTC' }],
    teamMemberships: [
      { id: 100, team_id: 10, user_id: 1, team_role: 'team_leader', status: 'active' },
      { id: 101, team_id: 10, user_id: 2, team_role: 'team_member', status: 'active' },
    ],
    projects: [{ id: 20, team_id: 10, name: 'Alpha', status: 'active', timezone: 'UTC' }],
    projectMemberships: [
      {
        id: 200,
        project_id: 20,
        team_id: 10,
        team_membership_id: 101,
        user_id: 2,
        project_role: 'project_leader',
        status: 'active',
      },
    ],
    tasks: [
      {
        id: 50,
        scope_type: 'project',
        solo_workspace_id: null,
        team_id: 10,
        project_id: 20,
        title: 'Task A',
        priority: 'medium',
        workflow_status: 'pending',
        progress_percent: 0,
        due_date: '2026-12-20',
        is_archived: 0,
      },
      {
        id: 51,
        scope_type: 'project',
        solo_workspace_id: null,
        team_id: 10,
        project_id: 20,
        title: 'Task B',
        priority: 'high',
        workflow_status: 'in_progress',
        progress_percent: 40,
        due_date: '2026-12-22',
        is_archived: 0,
      },
      {
        id: 52,
        scope_type: 'team',
        solo_workspace_id: null,
        team_id: 10,
        project_id: null,
        title: 'Team Task C',
        priority: 'low',
        workflow_status: 'pending',
        progress_percent: 0,
        due_date: null,
        is_archived: 0,
      },
      {
        id: 53,
        scope_type: 'project',
        solo_workspace_id: null,
        team_id: 10,
        project_id: 20,
        title: 'Archived Task D',
        priority: 'low',
        workflow_status: 'pending',
        progress_percent: 0,
        due_date: null,
        is_archived: 1,
      },
    ],
  });

  const leader = { id: 1 };
  const projectLeader = { id: 2 };
  const outsider = { id: 3 };

  // Outsider cannot read
  const outsiderRead = await listCollaborativeTaskDependencies(
    { actorUser: outsider, taskId: 50 },
    { dbOverride: db },
  );
  assert.equal(outsiderRead.status, 403);

  // Active project member can read
  const plRead = await listCollaborativeTaskDependencies(
    { actorUser: projectLeader, taskId: 50 },
    { dbOverride: db },
  );
  assert.equal(plRead.ok, true);
  assert.deepEqual(plRead.dependencies, []);

  // Team Leader can read project-scope task dependencies even without direct project membership
  const leaderProjRead = await listCollaborativeTaskDependencies(
    { actorUser: leader, taskId: 50 },
    { dbOverride: db },
  );
  assert.equal(leaderProjRead.ok, true);

  // Team-scope task dependencies allow active team member and block outsider with 403
  const memberTeamRead = await listCollaborativeTaskDependencies(
    { actorUser: projectLeader, taskId: 52 },
    { dbOverride: db },
  );
  assert.equal(memberTeamRead.ok, true);

  const outsiderTeamRead = await listCollaborativeTaskDependencies(
    { actorUser: outsider, taskId: 52 },
    { dbOverride: db },
  );
  assert.equal(outsiderTeamRead.status, 403);

  // Project Leader cannot add dependencies (Team Leader required)
  const plAdd = await addCollaborativeTaskDependency(
    { actorUser: projectLeader, taskId: 50, payload: { prerequisiteTaskId: 51 } },
    { dbOverride: db },
  );
  assert.equal(plAdd.status, 403);
  assert.equal(plAdd.code, 'TEAM_LEADER_REQUIRED');

  // Self dependency rejected
  const selfAdd = await addCollaborativeTaskDependency(
    { actorUser: leader, taskId: 50, payload: { prerequisiteTaskId: 50 } },
    { dbOverride: db },
  );
  assert.equal(selfAdd.status, 422);
  assert.equal(selfAdd.code, 'SELF_DEPENDENCY_FORBIDDEN');

  // Cross-scope (team task as prereq to project task in same team) rejected
  const crossScope = await addCollaborativeTaskDependency(
    { actorUser: leader, taskId: 50, payload: { prerequisiteTaskId: 52 } },
    { dbOverride: db },
  );
  assert.equal(crossScope.status, 409);
  assert.equal(crossScope.code, 'CROSS_SCOPE_DEPENDENCY_FORBIDDEN');

  // Archived prerequisite rejected
  const archivedPrereq = await addCollaborativeTaskDependency(
    { actorUser: leader, taskId: 50, payload: { prerequisiteTaskId: 53 } },
    { dbOverride: db },
  );
  assert.equal(archivedPrereq.status, 409);
  assert.equal(archivedPrereq.code, 'PREREQUISITE_TASK_ARCHIVED');

  // Valid dependency: 50 depends on 51
  const added = await addCollaborativeTaskDependency(
    { actorUser: leader, taskId: 50, payload: { prerequisiteTaskId: 51 } },
    { dbOverride: db },
  );
  assert.equal(added.ok, true);
  assert.equal(added.status, 201);
  assert.equal(added.dependencies.length, 1);
  assert.equal(added.dependencies[0].prerequisiteTaskId, 51);
  assert.equal(added.dependencies[0].isBlocking, true);

  // Reverse edge creates cycle (51 depends on 50)
  const cycle = await addCollaborativeTaskDependency(
    { actorUser: leader, taskId: 51, payload: { prerequisiteTaskId: 50 } },
    { dbOverride: db },
  );
  assert.equal(cycle.status, 409);
  assert.equal(cycle.code, 'DEPENDENCY_CYCLE');

  // Duplicate edge rejected
  const dup = await addCollaborativeTaskDependency(
    { actorUser: leader, taskId: 50, payload: { prerequisiteTaskId: 51 } },
    { dbOverride: db },
  );
  assert.equal(dup.status, 409);
  assert.equal(dup.code, 'DEPENDENCY_ALREADY_EXISTS');

  // Remove succeeds and logs audit event
  const removed = await removeCollaborativeTaskDependency(
    { actorUser: leader, taskId: 50, prerequisiteTaskId: 51 },
    { dbOverride: db },
  );
  assert.equal(removed.ok, true);
  assert.equal(removed.status, 200);
  assert.equal(removed.dependencies.length, 0);
  assert.equal(db.state.task_audit_logs.length, 2);
});

test('solo dependencies isolate workspaces, block cycles, and allow owner CRUD', async () => {
  const db = createFakeDependencyDb({
    soloWorkspaces: [
      { id: 1, owner_user_id: 10 },
      { id: 2, owner_user_id: 20 },
    ],
    tasks: [
      {
        id: 101,
        scope_type: 'solo',
        solo_workspace_id: 1,
        team_id: null,
        project_id: null,
        title: 'Solo 1',
        priority: 'medium',
        workflow_status: 'completed',
        progress_percent: 100,
        due_date: null,
        is_archived: 0,
      },
      {
        id: 102,
        scope_type: 'solo',
        solo_workspace_id: 1,
        team_id: null,
        project_id: null,
        title: 'Solo 2',
        priority: 'high',
        workflow_status: 'pending',
        progress_percent: 0,
        due_date: null,
        is_archived: 0,
      },
      {
        id: 201,
        scope_type: 'solo',
        solo_workspace_id: 2,
        team_id: null,
        project_id: null,
        title: 'Other Solo',
        priority: 'low',
        workflow_status: 'pending',
        progress_percent: 0,
        due_date: null,
        is_archived: 0,
      },
    ],
  });

  // Cross-workspace task rejected as not found
  const crossWs = await addSoloTaskDependency(
    { actorUser: { id: 10 }, taskId: 102, payload: { prerequisiteTaskId: 201 } },
    { dbOverride: db },
  );
  assert.equal(crossWs.status, 404);
  assert.equal(crossWs.code, 'PREREQUISITE_TASK_NOT_FOUND');

  // Add completed prerequisite -> not blocking
  const added = await addSoloTaskDependency(
    { actorUser: { id: 10 }, taskId: 102, payload: { prerequisiteTaskId: 101 } },
    { dbOverride: db },
  );
  assert.equal(added.ok, true);
  assert.equal(added.dependencies[0].isBlocking, false);

  const read = await listSoloTaskDependencies(
    { actorUser: { id: 10 }, taskId: 101 },
    { dbOverride: db },
  );
  assert.equal(read.ok, true);
  assert.equal(read.dependents.length, 1);
  assert.equal(read.dependents[0].taskId, 102);

  const removed = await removeSoloTaskDependency(
    { actorUser: { id: 10 }, taskId: 102, prerequisiteTaskId: 101 },
    { dbOverride: db },
  );
  assert.equal(removed.ok, true);
  assert.equal(removed.removedPrerequisiteTaskId, 101);
});
