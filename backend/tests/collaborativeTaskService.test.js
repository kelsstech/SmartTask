const test = require('node:test');
const assert = require('node:assert/strict');

const { CANONICAL_LOCK_ORDER } = require('../src/services/authorizationService');
const {
  archiveCollaborativeTask,
  completeCollaborativeTask,
  createProjectTask,
  createTeamTask,
  getCollaborativeTaskById,
  listProjectTasks,
  listTeamTasks,
  reassignCollaborativeTask,
  reopenCollaborativeTask,
  restoreCollaborativeTask,
  updateCollaborativeTaskDetails,
  updateCollaborativeTaskProgress,
} = require('../src/services/collaborativeTaskService');

function cloneRow(row) {
  const copy = { ...row };
  for (const [key, val] of Object.entries(copy)) {
    if (val instanceof Date) {
      copy[key] = new Date(val.getTime());
    }
  }
  return copy;
}

function createFakeCollaborativeTaskDb({
  users = [],
  teams = [],
  teamMemberships = [],
  projects = [],
  projectMemberships = [],
  tasks = [],
  taskAssignments = [],
  taskDependencies = [],
  taskCompletionEvents = [],
  taskReopenEvents = [],
  taskRequests = [],
  approvalDecisions = [],
  taskAuditLogs = [],
  notifications = [],
  failOnInsertTable = null,
  failOnUpdateTable = null,
} = {}) {
  const state = {
    users: users.map(cloneRow),
    teams: teams.map(cloneRow),
    team_memberships: teamMemberships.map(cloneRow),
    projects: projects.map(cloneRow),
    project_memberships: projectMemberships.map(cloneRow),
    tasks: tasks.map(cloneRow),
    task_assignments: taskAssignments.map(cloneRow),
    task_dependencies: taskDependencies.map(cloneRow),
    task_completion_events: taskCompletionEvents.map(cloneRow),
    task_reopen_events: taskReopenEvents.map(cloneRow),
    task_requests: taskRequests.map(cloneRow),
    approval_decisions: approvalDecisions.map(cloneRow),
    task_audit_logs: taskAuditLogs.map(cloneRow),
    notifications: notifications.map(cloneRow),
    nextIds: {
      tasks: tasks.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      task_assignments:
        taskAssignments.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      task_dependencies:
        taskDependencies.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      task_completion_events:
        taskCompletionEvents.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      task_reopen_events:
        taskReopenEvents.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      task_audit_logs:
        taskAuditLogs.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      notifications:
        notifications.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
    },
  };

  const txForUpdateLogs = [];

  function cloneState(src) {
    return {
      users: src.users.map(cloneRow),
      teams: src.teams.map(cloneRow),
      team_memberships: src.team_memberships.map(cloneRow),
      projects: src.projects.map(cloneRow),
      project_memberships: src.project_memberships.map(cloneRow),
      tasks: src.tasks.map(cloneRow),
      task_assignments: src.task_assignments.map(cloneRow),
      task_dependencies: src.task_dependencies.map(cloneRow),
      task_completion_events: src.task_completion_events.map(cloneRow),
      task_reopen_events: src.task_reopen_events.map(cloneRow),
      task_requests: src.task_requests.map(cloneRow),
      approval_decisions: src.approval_decisions.map(cloneRow),
      task_audit_logs: src.task_audit_logs.map(cloneRow),
      notifications: src.notifications.map(cloneRow),
      nextIds: { ...src.nextIds },
    };
  }

  function commitState(nextState) {
    for (const key of Object.keys(nextState)) {
      if (key === 'nextIds') {
        state.nextIds = { ...nextState.nextIds };
      } else {
        state[key] = nextState[key].map(cloneRow);
      }
    }
  }

  function buildHandle(targetState, activeForUpdateLog = null) {
    function makeQuery(tableSpec) {
      const trimmedSpec = String(tableSpec).trim();
      const [baseTable] = trimmedSpec.split(/\s+as\s+/i);
      const alias = /\s+as\s+([^\s]+)$/i.exec(trimmedSpec)?.[1] || baseTable;
      const joins = [];
      const predicates = [];
      const orders = [];
      let selectedCols = null;

      function getColVal(row, colExpr) {
        if (colExpr in row) return row[colExpr];
        const short = String(colExpr).split('.').pop();
        return row[short];
      }

      function matches(row) {
        return predicates.every((p) => {
          if (p.type === 'eqObj') {
            return Object.entries(p.obj).every(([k, v]) => getColVal(row, k) === v);
          }
          if (p.type === 'eq') {
            return getColVal(row, p.col) === p.val;
          }
          if (p.type === 'in') {
            return p.values.includes(getColVal(row, p.col));
          }
          if (p.type === 'neq') {
            return getColVal(row, p.col) !== p.val;
          }
          return true;
        });
      }

      function projectRow(row) {
        if (!selectedCols || selectedCols.length === 0 || selectedCols.includes('*')) {
          return { ...row };
        }
        const out = {};
        for (const expr of selectedCols) {
          const clean = String(expr).trim();
          const asMatch = /^(.*?)\s+as\s+([^\s]+)$/i.exec(clean);
          if (asMatch) {
            out[asMatch[2]] = getColVal(row, asMatch[1].trim());
          } else {
            out[clean.split('.').pop()] = getColVal(row, clean);
          }
        }
        return out;
      }

      function runRows() {
        let rows = (targetState[baseTable] || []).map((r) => {
          const copy = { ...r };
          for (const [k, v] of Object.entries(r)) {
            copy[`${alias}.${k}`] = v;
          }
          return copy;
        });

        for (const j of joins) {
          const joinRows = targetState[j.tbl] || [];
          const readVal = (lRow, rRow, colExpr) => {
            if (colExpr.startsWith(`${j.alias}.`)) {
              return rRow[colExpr.slice(j.alias.length + 1)];
            }
            return lRow[colExpr] ?? lRow[colExpr.split('.').pop()];
          };
          const merged = [];
          for (const l of rows) {
            const matched = joinRows.filter(
              (r) => readVal(l, r, j.leftCol) === readVal(l, r, j.rightCol),
            );
            if (matched.length > 0) {
              for (const r of matched) {
                const row = { ...l };
                for (const [k, v] of Object.entries(r)) {
                  row[`${j.alias}.${k}`] = v;
                }
                merged.push(row);
              }
            } else if (j.type === 'left') {
              merged.push({ ...l });
            }
          }
          rows = merged;
        }

        const filtered = rows.filter(matches);
        for (const ord of orders) {
          filtered.sort((a, b) => {
            const av = getColVal(a, ord.col);
            const bv = getColVal(b, ord.col);
            if (av === bv) return 0;
            return ord.dir === 'desc' ? (av < bv ? 1 : -1) : av < bv ? -1 : 1;
          });
        }
        return filtered.map(projectRow);
      }

      const q = {
        select(...cols) {
          selectedCols = cols.flat();
          return q;
        },
        innerJoin(spec, leftCol, rightCol) {
          const [tbl] = String(spec).trim().split(/\s+as\s+/i);
          const jAlias = /\s+as\s+([^\s]+)$/i.exec(String(spec).trim())?.[1] || tbl;
          joins.push({ type: 'inner', tbl, alias: jAlias, leftCol, rightCol });
          return q;
        },
        leftJoin(spec, leftCol, rightCol) {
          const [tbl] = String(spec).trim().split(/\s+as\s+/i);
          const jAlias = /\s+as\s+([^\s]+)$/i.exec(String(spec).trim())?.[1] || tbl;
          joins.push({ type: 'left', tbl, alias: jAlias, leftCol, rightCol });
          return q;
        },
        where(arg1, arg2) {
          if (typeof arg1 === 'object' && arg1 !== null) {
            predicates.push({ type: 'eqObj', obj: arg1 });
          } else if (arguments.length >= 2) {
            predicates.push({ type: 'eq', col: arg1, val: arg2 });
          }
          return q;
        },
        whereIn(col, values) {
          predicates.push({ type: 'in', col, values });
          return q;
        },
        whereNot(col, val) {
          predicates.push({ type: 'neq', col, val });
          return q;
        },
        orderBy(col, dir = 'asc') {
          orders.push({ col, dir: String(dir).toLowerCase() });
          return q;
        },
        forUpdate() {
          if (activeForUpdateLog) {
            activeForUpdateLog.push(baseTable);
          }
          return q;
        },
        async first() {
          const rows = runRows();
          return rows[0];
        },
        async insert(payload) {
          if (failOnInsertTable && baseTable === failOnInsertTable) {
            const err = new Error(`Simulated insert failure on ${baseTable}`);
            err.code = 'SIMULATED_DB_FAILURE';
            throw err;
          }
          const now = new Date();
          const row = {};
          for (const [k, v] of Object.entries(payload)) {
            row[k] = v && v.__now ? now : v;
          }
          if (!('id' in row)) {
            const nextId = targetState.nextIds[baseTable] || 1;
            targetState.nextIds[baseTable] = nextId + 1;
            row.id = nextId;
          }
          if (baseTable === 'tasks') {
            row.created_at = row.created_at || now;
            row.updated_at = row.updated_at || now;
          } else if (baseTable === 'task_assignments') {
            row.assigned_at = row.assigned_at || now;
          } else if (baseTable === 'task_completion_events') {
            row.completed_at = row.completed_at || now;
          } else if (baseTable === 'task_reopen_events') {
            row.reopened_at = row.reopened_at || now;
          } else if (baseTable === 'task_audit_logs') {
            row.created_at = row.created_at || now;
          }

          // Enforce uq_task_current_assignment invariant
          if (baseTable === 'task_assignments' && Number(row.is_current) === 1) {
            const conflict = targetState.task_assignments.find(
              (a) =>
                Number(a.task_id) === Number(row.task_id) &&
                Number(a.is_current) === 1,
            );
            if (conflict) {
              const err = new Error('Duplicate uq_task_current_assignment');
              err.code = 'ER_DUP_ENTRY';
              throw err;
            }
          }

          targetState[baseTable].push(row);
          return [row.id];
        },
        async update(patch) {
          if (failOnUpdateTable && baseTable === failOnUpdateTable) {
            const err = new Error(`Simulated update failure on ${baseTable}`);
            err.code = 'SIMULATED_DB_FAILURE';
            throw err;
          }
          const now = new Date();
          const matchedRows = runRows();
          for (const r of matchedRows) {
            const target = targetState[baseTable].find((x) => x.id === r.id);
            if (!target) continue;
            for (const [k, v] of Object.entries(patch)) {
              target[k] = v && v.__now ? now : v;
            }
          }
          return matchedRows.length;
        },
        then(resolve, reject) {
          try {
            resolve(runRows());
          } catch (err) {
            if (reject) reject(err);
          }
        },
      };

      return q;
    }

    const handle = Object.assign((tbl) => makeQuery(tbl), {
      fn: { now: () => ({ __now: true }) },
      async raw() {
        return [[]];
      },
      async transaction(callback) {
        const txState = cloneState(targetState);
        const txForUpdate = [];
        const trx = buildHandle(txState, txForUpdate);
        try {
          const result = await callback(trx);
          commitState(txState);
          txForUpdateLogs.push(txForUpdate);
          return result;
        } catch (err) {
          throw err;
        }
      },
    });

    return handle;
  }

  const handle = buildHandle(state);
  handle._state = state;
  handle._txForUpdateLogs = txForUpdateLogs;
  return handle;
}

function buildSeedFixtures() {
  return {
    users: [
      { id: 1, username: 'owner', display_name: 'Owner User', account_status: 'active' },
      { id: 2, username: 'leader', display_name: 'Team Leader', account_status: 'active' },
      { id: 3, username: 'projlead', display_name: 'Project Leader', account_status: 'active' },
      { id: 4, username: 'alice', display_name: 'Alice Member', account_status: 'active' },
      { id: 5, username: 'bob', display_name: 'Bob Member', account_status: 'active' },
      { id: 6, username: 'outsider', display_name: 'Outsider', account_status: 'active' },
      { id: 9, username: 'sysadmin', display_name: 'System Admin', account_status: 'active' },
    ],
    teams: [
      {
        id: 10,
        name: 'Team Alpha',
        slug: 'team-alpha',
        owner_user_id: 1,
        timezone: 'America/New_York',
        status: 'active',
      },
      {
        id: 20,
        name: 'Team Beta',
        slug: 'team-beta',
        owner_user_id: 6,
        timezone: 'UTC',
        status: 'active',
      },
    ],
    teamMemberships: [
      { id: 21, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active' },
      { id: 22, team_id: 10, user_id: 2, team_role: 'team_leader', status: 'active' },
      { id: 23, team_id: 10, user_id: 3, team_role: 'team_member', status: 'active' },
      { id: 24, team_id: 10, user_id: 4, team_role: 'team_member', status: 'active' },
      { id: 25, team_id: 10, user_id: 5, team_role: 'team_member', status: 'active' },
      { id: 26, team_id: 20, user_id: 6, team_role: 'team_leader', status: 'active' },
    ],
    projects: [
      {
        id: 101,
        team_id: 10,
        name: 'Project Atlas',
        timezone: 'Asia/Manila',
        status: 'active',
      },
      {
        id: 102,
        team_id: 10,
        name: 'Project Inherit TZ',
        timezone: null,
        status: 'active',
      },
      {
        id: 201,
        team_id: 20,
        name: 'Beta Project',
        timezone: 'UTC',
        status: 'active',
      },
    ],
    projectMemberships: [
      {
        id: 301,
        project_id: 101,
        team_id: 10,
        team_membership_id: 23,
        user_id: 3,
        project_role: 'project_leader',
        status: 'active',
      },
      {
        id: 302,
        project_id: 101,
        team_id: 10,
        team_membership_id: 24,
        user_id: 4,
        project_role: 'project_member',
        status: 'active',
      },
      {
        id: 303,
        project_id: 102,
        team_id: 10,
        team_membership_id: 24,
        user_id: 4,
        project_role: 'project_member',
        status: 'active',
      },
      {
        id: 304,
        project_id: 201,
        team_id: 20,
        team_membership_id: 26,
        user_id: 6,
        project_role: 'project_leader',
        status: 'active',
      },
    ],
  };
}

function assertCanonicalLockOrder(txLockBatches) {
  const orderMap = new Map(CANONICAL_LOCK_ORDER.map((t, idx) => [t, idx]));
  assert.ok(
    Array.isArray(txLockBatches) && txLockBatches.length > 0,
    'Expected at least one locked transaction batch',
  );
  for (const tables of txLockBatches) {
    let maxIdx = -1;
    for (const tbl of tables) {
      const idx = orderMap.get(tbl);
      assert.notEqual(idx, undefined, `Locked table '${tbl}' must be in canonical order`);
      assert.ok(
        idx >= maxIdx,
        `Canonical lock order violation: '${tbl}' locked after index ${maxIdx} (${tables.join(' -> ')})`,
      );
      maxIdx = idx;
    }
  }
}

test('createTeamTask and createProjectTask enforce Team Leader authority, 120/500 bounds, assignee eligibility, and audit logging', async () => {
  const db = createFakeCollaborativeTaskDb(buildSeedFixtures());
  const teamLeader = { id: 2, accountRole: 'standard_user' };
  const teamOwnerMember = { id: 1, accountRole: 'standard_user' };
  const projectLeader = { id: 3, accountRole: 'standard_user' };
  const bob = { id: 5, accountRole: 'standard_user' };
  const sysAdmin = { id: 9, accountRole: 'system_admin' };

  // Unauthorized / non-leader denials
  const ownerDenied = await createTeamTask(
    { actorUser: teamOwnerMember, teamId: 10, payload: { title: 'Owner attempt' } },
    { dbOverride: db },
  );
  assert.equal(ownerDenied.ok, false);
  assert.equal(ownerDenied.status, 403);
  assert.equal(ownerDenied.code, 'TEAM_LEADER_REQUIRED');

  const projLeaderDenied = await createProjectTask(
    { actorUser: projectLeader, projectId: 101, payload: { title: 'PL attempt' } },
    { dbOverride: db },
  );
  assert.equal(projLeaderDenied.ok, false);
  assert.equal(projLeaderDenied.status, 403);
  assert.equal(projLeaderDenied.code, 'TEAM_LEADER_REQUIRED');

  const sysAdminDenied = await createProjectTask(
    { actorUser: sysAdmin, projectId: 101, payload: { title: 'SysAdmin attempt' } },
    { dbOverride: db },
  );
  assert.equal(sysAdminDenied.ok, false);
  assert.equal(sysAdminDenied.status, 403);

  // Validation: 120-char title and 500-char description preserved
  const longTitle = await createTeamTask(
    { actorUser: teamLeader, teamId: 10, payload: { title: 'a'.repeat(121) } },
    { dbOverride: db },
  );
  assert.equal(longTitle.status, 422);

  const longDesc = await createTeamTask(
    {
      actorUser: teamLeader,
      teamId: 10,
      payload: { title: 'Valid Title', description: 'b'.repeat(501) },
    },
    { dbOverride: db },
  );
  assert.equal(longDesc.status, 422);

  // Project task cannot assign a team member who is NOT a member of that project
  const ineligibleProjectAssignee = await createProjectTask(
    {
      actorUser: teamLeader,
      projectId: 101,
      payload: { title: 'Needs Project Member', assigneeUserId: 5 },
    },
    { dbOverride: db },
  );
  assert.equal(ineligibleProjectAssignee.ok, false);
  assert.equal(ineligibleProjectAssignee.status, 409);
  assert.equal(ineligibleProjectAssignee.code, 'INELIGIBLE_ASSIGNEE');

  // Valid Team task creation with initial assignee
  const teamCreated = await createTeamTask(
    {
      actorUser: teamLeader,
      teamId: 10,
      payload: {
        title: 'Team Task 1',
        description: 'Coordinate kickoff',
        priority: 'high',
        dueDate: '2026-12-20',
        assigneeUserId: 5,
        assignmentReason: 'Initial sprint owner',
      },
    },
    { dbOverride: db, now: new Date('2026-12-14T10:00:00.000Z') },
  );
  assert.equal(teamCreated.ok, true);
  assert.equal(teamCreated.status, 201);
  assert.equal(teamCreated.task.scopeType, 'team');
  assert.equal(teamCreated.task.teamId, 10);
  assert.equal(teamCreated.task.projectId, null);
  assert.equal(teamCreated.task.assignee.userId, 5);
  assert.equal(teamCreated.task.assignee.assignmentReason, 'Initial sprint owner');
  assert.equal(teamCreated.task.effectiveTimezone, 'America/New_York');
  assert.equal(teamCreated.task.auditHistory.length, 1);
  assert.equal(teamCreated.task.auditHistory[0].actionType, 'created');

  // Valid Project task creation unassigned
  const projectCreated = await createProjectTask(
    {
      actorUser: teamLeader,
      projectId: 101,
      payload: {
        title: 'Project Task Unassigned',
        dueDate: '2026-12-15',
      },
    },
    { dbOverride: db, now: new Date('2026-12-14T16:30:00.000Z') },
  );
  assert.equal(projectCreated.ok, true);
  assert.equal(projectCreated.status, 201);
  assert.equal(projectCreated.task.scopeType, 'project');
  assert.equal(projectCreated.task.projectId, 101);
  assert.equal(projectCreated.task.assignee, null);
  assert.equal(projectCreated.task.effectiveTimezone, 'Asia/Manila');

  assertCanonicalLockOrder(db._txForUpdateLogs);
  assert.equal(bob.id, 5);
});

test('scoped listing, timezone overdue boundary, filters, and Solo/cross-scope IDOR isolation', async () => {
  const seed = buildSeedFixtures();
  seed.tasks = [
    {
      id: 1,
      scope_type: 'solo',
      solo_workspace_id: 99,
      team_id: null,
      project_id: null,
      title: 'Private Solo Task',
      description: 'Should never appear',
      priority: 'high',
      workflow_status: 'pending',
      progress_percent: 0,
      due_date: '2026-12-10',
      created_by: 2,
      is_archived: 0,
    },
    {
      id: 2,
      scope_type: 'team',
      solo_workspace_id: null,
      team_id: 10,
      project_id: null,
      title: 'Team Urgent Overdue',
      description: 'Late team deliverable',
      priority: 'high',
      workflow_status: 'in_progress',
      progress_percent: 40,
      due_date: '2026-12-14',
      created_by: 2,
      is_archived: 0,
    },
    {
      id: 3,
      scope_type: 'project',
      solo_workspace_id: null,
      team_id: 10,
      project_id: 101,
      title: 'Atlas Due Today Manila',
      description: 'Timezone boundary check',
      priority: 'medium',
      workflow_status: 'pending',
      progress_percent: 0,
      // At 2026-12-14T16:30:00Z, Asia/Manila is 2026-12-15 while America/New_York is 2026-12-14!
      due_date: '2026-12-14',
      created_by: 2,
      is_archived: 0,
    },
    {
      id: 4,
      scope_type: 'project',
      solo_workspace_id: null,
      team_id: 10,
      project_id: 102,
      title: 'Inherit Team NY TZ',
      description: 'Uses COALESCE(project.timezone, team.timezone)',
      priority: 'low',
      workflow_status: 'pending',
      progress_percent: 0,
      due_date: '2026-12-14',
      created_by: 2,
      is_archived: 0,
    },
  ];
  seed.taskAssignments = [
    {
      id: 50,
      task_id: 3,
      task_scope_type: 'project',
      assignee_user_id: 4,
      assigned_by: 2,
      is_current: 1,
    },
  ];

  const db = createFakeCollaborativeTaskDb(seed);
  // 2026-12-14T16:30:00Z => 2026-12-14 in America/New_York, 2026-12-15 in Asia/Manila
  const now = new Date('2026-12-14T16:30:00.000Z');
  const teamMemberBob = { id: 5, accountRole: 'standard_user' };
  const alice = { id: 4, accountRole: 'standard_user' };
  const outsider = { id: 6, accountRole: 'standard_user' };

  // Team list excludes project & solo tasks, and due 2026-12-14 in NY is NOT overdue on 2026-12-14
  const teamList = await listTeamTasks(
    { actorUser: teamMemberBob, teamId: 10 },
    { dbOverride: db, now },
  );
  assert.equal(teamList.ok, true);
  assert.equal(teamList.tasks.length, 1);
  assert.equal(teamList.tasks[0].id, 2);
  assert.equal(teamList.tasks[0].isOverdue, false);
  assert.equal(teamList.scope.effectiveLocalDate, '2026-12-14');

  // Bob is NOT a member of Project 101 -> 403
  const bobDeniedProject = await listProjectTasks(
    { actorUser: teamMemberBob, projectId: 101 },
    { dbOverride: db, now },
  );
  assert.equal(bobDeniedProject.ok, false);
  assert.equal(bobDeniedProject.status, 403);

  // Project 101 (Asia/Manila = 2026-12-15) sees due 2026-12-14 as overdue!
  const atlasList = await listProjectTasks(
    { actorUser: alice, projectId: 101, query: { overdue: 'true', assigneeUserId: '4' } },
    { dbOverride: db, now },
  );
  assert.equal(atlasList.ok, true);
  assert.equal(atlasList.tasks.length, 1);
  assert.equal(atlasList.tasks[0].id, 3);
  assert.equal(atlasList.tasks[0].isOverdue, true);
  assert.equal(atlasList.scope.effectiveTimezone, 'Asia/Manila');
  assert.equal(atlasList.scope.effectiveLocalDate, '2026-12-15');

  // Project 102 (timezone NULL) inherits Team timezone America/New_York (2026-12-14) -> NOT overdue
  const inheritList = await listProjectTasks(
    { actorUser: alice, projectId: 102 },
    { dbOverride: db, now },
  );
  assert.equal(inheritList.ok, true);
  assert.equal(inheritList.tasks[0].effectiveTimezone, 'America/New_York');
  assert.equal(inheritList.tasks[0].isOverdue, false);

  // Solo task ID rejected as 404 TASK_NOT_FOUND
  const soloBlocked = await getCollaborativeTaskById(
    { actorUser: { id: 2 }, taskId: 1 },
    { dbOverride: db, now },
  );
  assert.equal(soloBlocked.ok, false);
  assert.equal(soloBlocked.status, 404);
  assert.equal(soloBlocked.code, 'TASK_NOT_FOUND');

  // Cross-team IDOR denied
  const crossTeamDenied = await getCollaborativeTaskById(
    { actorUser: outsider, taskId: 3 },
    { dbOverride: db, now },
  );
  assert.equal(crossTeamDenied.ok, false);
  assert.equal(crossTeamDenied.status, 403);
});

test('detail update, direct reassignment, progress (0-99%), completion with dependency guard & assignee_user_id_at_completion, and reopen preserving due_date', async () => {
  const seed = buildSeedFixtures();
  seed.tasks = [
    {
      id: 10,
      scope_type: 'project',
      solo_workspace_id: null,
      team_id: 10,
      project_id: 101,
      title: 'Prerequisite Task',
      description: null,
      priority: 'medium',
      workflow_status: 'in_progress',
      progress_percent: 50,
      due_date: '2026-12-18',
      created_by: 2,
      is_archived: 0,
    },
    {
      id: 11,
      scope_type: 'project',
      solo_workspace_id: null,
      team_id: 10,
      project_id: 101,
      title: 'Main Deliverable',
      description: 'Original',
      priority: 'medium',
      workflow_status: 'pending',
      progress_percent: 0,
      due_date: '2026-12-12',
      created_by: 2,
      is_archived: 0,
    },
  ];
  seed.taskDependencies = [
    { id: 1, task_id: 11, prerequisite_task_id: 10, created_by: 2 },
  ];

  const db = createFakeCollaborativeTaskDb(seed);
  const teamLeader = { id: 2 };
  const projectLeader = { id: 3 };
  const alice = { id: 4 };
  const now = new Date('2026-12-14T10:00:00.000Z');

  // Project Leader cannot edit details or directly reassign
  const plEditDenied = await updateCollaborativeTaskDetails(
    { actorUser: projectLeader, taskId: 11, payload: { title: 'PL Change' } },
    { dbOverride: db, now },
  );
  assert.equal(plEditDenied.status, 403);
  assert.equal(plEditDenied.code, 'TEAM_LEADER_REQUIRED');

  const plReassignDenied = await reassignCollaborativeTask(
    { actorUser: projectLeader, taskId: 11, payload: { assigneeUserId: 4 } },
    { dbOverride: db, now },
  );
  assert.equal(plReassignDenied.status, 403);
  assert.equal(plReassignDenied.code, 'DIRECT_REASSIGNMENT_FORBIDDEN');

  // Team Leader edits details & assigns to Project Leader first, then reassigns to Alice
  const updated = await updateCollaborativeTaskDetails(
    {
      actorUser: teamLeader,
      taskId: 11,
      payload: { title: 'Main Deliverable v2', priority: 'high' },
    },
    { dbOverride: db, now },
  );
  assert.equal(updated.ok, true);
  assert.equal(updated.task.title, 'Main Deliverable v2');
  assert.equal(updated.task.priority, 'high');

  const assigned1 = await reassignCollaborativeTask(
    {
      actorUser: teamLeader,
      taskId: 11,
      payload: { assigneeUserId: 3, reason: 'Start with PL' },
    },
    { dbOverride: db, now },
  );
  assert.equal(assigned1.ok, true);
  assert.equal(assigned1.task.assignee.userId, 3);

  const reassigned = await reassignCollaborativeTask(
    {
      actorUser: teamLeader,
      taskId: 11,
      payload: { assigneeUserId: 4, reason: 'Hand to Alice' },
    },
    { dbOverride: db, now },
  );
  assert.equal(reassigned.ok, true);
  assert.equal(reassigned.task.assignee.userId, 4);
  assert.equal(db._state.task_assignments.filter((a) => a.task_id === 11 && a.is_current === 1).length, 1);
  assert.equal(db._state.task_assignments.filter((a) => a.task_id === 11 && a.is_current === 0).length, 1);

  // Same-assignee reassignment returns 200 no-op without extra assignment or audit rows
  const auditCountBeforeNoop = db._state.task_audit_logs.length;
  const noopReassign = await reassignCollaborativeTask(
    { actorUser: teamLeader, taskId: 11, payload: { assigneeUserId: 4 } },
    { dbOverride: db, now },
  );
  assert.equal(noopReassign.ok, true);
  assert.equal(db._state.task_audit_logs.length, auditCountBeforeNoop);

  // Non-assignee Project Leader cannot update progress, complete, or reopen Alice's task
  const nonAssigneeProgress = await updateCollaborativeTaskProgress(
    { actorUser: projectLeader, taskId: 11, payload: { progress: 60 } },
    { dbOverride: db, now },
  );
  assert.equal(nonAssigneeProgress.status, 403);
  assert.equal(nonAssigneeProgress.code, 'TASK_ACTION_FORBIDDEN');

  // Progress 100 rejected; progress 75 updates workflow_status to in_progress
  const pct100Denied = await updateCollaborativeTaskProgress(
    { actorUser: alice, taskId: 11, payload: { progress: 100 } },
    { dbOverride: db, now },
  );
  assert.equal(pct100Denied.status, 422);

  const pct75 = await updateCollaborativeTaskProgress(
    { actorUser: alice, taskId: 11, payload: { progress: 75 } },
    { dbOverride: db, now },
  );
  assert.equal(pct75.ok, true);
  assert.equal(pct75.task.status, 'in_progress');
  assert.equal(pct75.task.progress, 75);

  // Explicit complete blocked by incomplete prerequisite Task 10
  const blockedComplete = await completeCollaborativeTask(
    { actorUser: alice, taskId: 11 },
    { dbOverride: db, now },
  );
  assert.equal(blockedComplete.ok, false);
  assert.equal(blockedComplete.status, 409);
  assert.equal(blockedComplete.code, 'DEPENDENCY_BLOCKED');

  // Complete prerequisite Task 10 (unassigned -> assigneeUserIdAtCompletion = null), then complete Task 11 as Team Leader
  const prereqComplete = await completeCollaborativeTask(
    { actorUser: teamLeader, taskId: 10 },
    { dbOverride: db, now },
  );
  assert.equal(prereqComplete.ok, true);
  assert.equal(prereqComplete.task.completionHistory[0].assigneeUserIdAtCompletion, null);
  assert.equal(prereqComplete.task.completionHistory[0].completedById, 2);

  const mainComplete = await completeCollaborativeTask(
    { actorUser: teamLeader, taskId: 11 },
    { dbOverride: db, now },
  );
  assert.equal(mainComplete.ok, true);
  assert.equal(mainComplete.task.status, 'completed');
  assert.equal(mainComplete.task.progress, 100);
  assert.equal(mainComplete.task.completedBy, 2);
  assert.equal(mainComplete.task.completionHistory[0].assigneeUserIdAtCompletion, 4);
  assert.equal(mainComplete.task.completionHistory[0].previousProgress, 75);

  // Reopen requires 1-99 and valid reason, preserves due_date ('2026-12-12') and restores overdue
  const badReopen = await reopenCollaborativeTask(
    { actorUser: alice, taskId: 11, payload: { progress: 0, reason: 'Need more tests' } },
    { dbOverride: db, now },
  );
  assert.equal(badReopen.status, 422);

  const reopened = await reopenCollaborativeTask(
    {
      actorUser: alice,
      taskId: 11,
      payload: { progress: 65, reason: 'Regression discovered in QA' },
    },
    { dbOverride: db, now },
  );
  assert.equal(reopened.ok, true);
  assert.equal(reopened.task.status, 'in_progress');
  assert.equal(reopened.task.progress, 65);
  assert.equal(reopened.task.dueDate, '2026-12-12');
  assert.equal(reopened.task.isOverdue, true);
  assert.equal(reopened.task.completionHistory.length, 1);
  assert.equal(reopened.task.reopenHistory.length, 1);
  assert.equal(reopened.task.reopenHistory[0].reason, 'Regression discovered in QA');

  assertCanonicalLockOrder(db._txForUpdateLogs);
});

test('archive cancels pending requests safely, restore checks parent & assignee eligibility with handover, and failures roll back', async () => {
  const seed = buildSeedFixtures();
  seed.tasks = [
    {
      id: 20,
      scope_type: 'project',
      solo_workspace_id: null,
      team_id: 10,
      project_id: 101,
      title: 'Archive & Restore Task',
      description: null,
      priority: 'medium',
      workflow_status: 'in_progress',
      progress_percent: 30,
      due_date: null,
      created_by: 2,
      is_archived: 0,
      archived_at: null,
      archived_by: null,
    },
  ];
  seed.taskAssignments = [
    {
      id: 60,
      task_id: 20,
      task_scope_type: 'project',
      assignee_user_id: 4,
      assigned_by: 2,
      is_current: 1,
    },
  ];
  seed.taskRequests = [
    {
      id: 801,
      request_type: 'deadline_priority_change',
      scope_type: 'project',
      team_id: 10,
      project_id: 101,
      task_id: 20,
      requester_id: 4,
      status: 'pending',
    },
  ];

  const db = createFakeCollaborativeTaskDb(seed);
  const teamLeader = { id: 2 };
  const projectLeader = { id: 3 };

  // Non-Team Leader cannot archive or restore
  const plArchiveDenied = await archiveCollaborativeTask(
    { actorUser: projectLeader, taskId: 20 },
    { dbOverride: db },
  );
  assert.equal(plArchiveDenied.status, 403);
  assert.equal(plArchiveDenied.code, 'TEAM_LEADER_REQUIRED');

  // Team Leader archives -> cancels pending task_requests with audit log, zero approval_decisions
  const archived = await archiveCollaborativeTask(
    { actorUser: teamLeader, taskId: 20 },
    { dbOverride: db },
  );
  assert.equal(archived.ok, true);
  assert.equal(archived.task.isArchived, true);
  assert.deepEqual(archived.cancelledRequestIds, [801]);
  assert.equal(db._state.task_requests[0].status, 'cancelled');
  assert.equal(db._state.approval_decisions.length, 0);
  assert.ok(
    db._state.task_audit_logs.some(
      (log) =>
        log.task_request_id === 801 &&
        log.action_type === 'request_cancelled_task_archived',
    ),
  );
  assert.ok(
    db._state.notifications.some(
      (n) =>
        n.recipient_user_id === 4 &&
        n.notification_type === 'task_request_cancelled' &&
        n.entity_type === 'task_request' &&
        n.entity_id === 801 &&
        n.idempotency_key === 'task_request_cancelled_archived:801:4',
    ),
  );

  // Idempotent archive no-op
  const auditBeforeSecondArchive = db._state.task_audit_logs.length;
  const archiveAgain = await archiveCollaborativeTask(
    { actorUser: teamLeader, taskId: 20 },
    { dbOverride: db },
  );
  assert.equal(archiveAgain.ok, true);
  assert.equal(db._state.task_audit_logs.length, auditBeforeSecondArchive);

  // Simulate Alice removed from project while task was archived -> restore requires handover
  db._state.project_memberships = db._state.project_memberships.map((m) =>
    Number(m.user_id) === 4 ? { ...m, status: 'removed' } : m,
  );

  const restoreNeedsHandover = await restoreCollaborativeTask(
    { actorUser: teamLeader, taskId: 20 },
    { dbOverride: db },
  );
  assert.equal(restoreNeedsHandover.ok, false);
  assert.equal(restoreNeedsHandover.status, 409);
  assert.equal(restoreNeedsHandover.code, 'ASSIGNEE_HANDOVER_REQUIRED');
  assert.equal(db._state.tasks[0].is_archived, 1);

  // Restore with replacementAssigneeUserId = Project Leader (user 3, active in team & project)
  const restored = await restoreCollaborativeTask(
    {
      actorUser: teamLeader,
      taskId: 20,
      payload: { replacementAssigneeUserId: 3, reason: 'Hand over on restore' },
    },
    { dbOverride: db },
  );
  assert.equal(restored.ok, true);
  assert.equal(restored.task.isArchived, false);
  assert.equal(restored.task.assignee.userId, 3);
  assert.equal(restored.task.assignee.assignmentReason, 'Hand over on restore');

  // Verify transaction rollback on DB failure during archive
  const rollbackSeed = buildSeedFixtures();
  rollbackSeed.tasks = [
    {
      id: 30,
      scope_type: 'team',
      solo_workspace_id: null,
      team_id: 10,
      project_id: null,
      title: 'Rollback Target',
      description: null,
      priority: 'medium',
      workflow_status: 'pending',
      progress_percent: 0,
      due_date: null,
      created_by: 2,
      is_archived: 0,
    },
  ];
  rollbackSeed.taskRequests = [
    {
      id: 901,
      request_type: 'task_deletion',
      scope_type: 'team',
      team_id: 10,
      project_id: null,
      task_id: 30,
      requester_id: 4,
      status: 'pending',
    },
  ];
  const rollbackDb = createFakeCollaborativeTaskDb({
    ...rollbackSeed,
    failOnInsertTable: 'task_audit_logs',
  });

  await assert.rejects(
    () => archiveCollaborativeTask({ actorUser: teamLeader, taskId: 30 }, { dbOverride: rollbackDb }),
    /Simulated insert failure on task_audit_logs/,
  );
  assert.equal(rollbackDb._state.tasks[0].is_archived, 0);
  assert.equal(rollbackDb._state.task_requests[0].status, 'pending');
  assert.equal(rollbackDb._state.task_audit_logs.length, 0);
});
