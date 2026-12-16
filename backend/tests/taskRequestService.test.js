const test = require('node:test');
const assert = require('node:assert/strict');

const { CANONICAL_LOCK_ORDER } = require('../src/services/authorizationService');
const {
  approveTaskRequest,
  cancelTaskRequest,
  getTaskRequestById,
  listProjectTaskRequests,
  listTeamTaskRequests,
  rejectTaskRequest,
  submitProjectTaskRequest,
  submitTeamTaskRequest,
} = require('../src/services/taskRequestService');

function cloneRow(row) {
  const copy = { ...row };
  for (const [k, v] of Object.entries(copy)) {
    if (v instanceof Date) {
      copy[k] = new Date(v.getTime());
    }
  }
  return copy;
}

function createFakeTaskRequestDb({
  users = [],
  teams = [],
  teamMemberships = [],
  coLeaderDelegations = [],
  projects = [],
  projectMemberships = [],
  tasks = [],
  taskAssignments = [],
  taskCompletionEvents = [],
  taskReopenEvents = [],
  taskRequests = [],
  approvalDecisions = [],
  taskAuditLogs = [],
  notifications = [],
  failOnInsertTable = null,
  simulateLockSerialization = false,
} = {}) {
  const state = {
    users: users.map(cloneRow),
    teams: teams.map(cloneRow),
    team_memberships: teamMemberships.map(cloneRow),
    co_leader_delegations: coLeaderDelegations.map(cloneRow),
    projects: projects.map(cloneRow),
    project_memberships: projectMemberships.map(cloneRow),
    tasks: tasks.map(cloneRow),
    task_assignments: taskAssignments.map(cloneRow),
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
      task_requests:
        taskRequests.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      approval_decisions:
        approvalDecisions.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      task_audit_logs:
        taskAuditLogs.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      notifications:
        notifications.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
    },
  };

  const txForUpdateLogs = [];
  let txQueue = Promise.resolve();

  function cloneState(src) {
    const out = { nextIds: { ...src.nextIds } };
    for (const key of Object.keys(src)) {
      if (key !== 'nextIds') {
        out[key] = src[key].map(cloneRow);
      }
    }
    return out;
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

      function evaluatePredicate(row, p) {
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
        if (p.type === 'orGroup') {
          return p.branches.some((branch) =>
            branch.every((sub) => evaluatePredicate(row, sub)),
          );
        }
        return true;
      }

      function matches(row) {
        return predicates.every((p) => evaluatePredicate(row, p));
      }

      function projectRow(row) {
        if (
          !selectedCols ||
          selectedCols.length === 0 ||
          selectedCols.includes('*')
        ) {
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
          const jAlias =
            /\s+as\s+([^\s]+)$/i.exec(String(spec).trim())?.[1] || tbl;
          joins.push({ type: 'inner', tbl, alias: jAlias, leftCol, rightCol });
          return q;
        },
        leftJoin(spec, leftCol, rightCol) {
          const [tbl] = String(spec).trim().split(/\s+as\s+/i);
          const jAlias =
            /\s+as\s+([^\s]+)$/i.exec(String(spec).trim())?.[1] || tbl;
          joins.push({ type: 'left', tbl, alias: jAlias, leftCol, rightCol });
          return q;
        },
        where(arg1, arg2) {
          if (typeof arg1 === 'function') {
            const branches = [[]];
            const subBuilder = {
              where(objOrCol, val) {
                if (typeof objOrCol === 'object' && objOrCol !== null) {
                  branches[branches.length - 1].push({
                    type: 'eqObj',
                    obj: objOrCol,
                  });
                } else {
                  branches[branches.length - 1].push({
                    type: 'eq',
                    col: objOrCol,
                    val,
                  });
                }
                return subBuilder;
              },
              orWhere(objOrCol, val) {
                const newBranch = [];
                if (typeof objOrCol === 'object' && objOrCol !== null) {
                  newBranch.push({ type: 'eqObj', obj: objOrCol });
                } else {
                  newBranch.push({ type: 'eq', col: objOrCol, val });
                }
                branches.push(newBranch);
                return subBuilder;
              },
            };
            arg1.call(subBuilder);
            predicates.push({ type: 'orGroup', branches });
          } else if (typeof arg1 === 'object' && arg1 !== null) {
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
          if (
            baseTable === 'tasks' ||
            baseTable === 'task_requests' ||
            baseTable === 'task_audit_logs' ||
            baseTable === 'notifications'
          ) {
            row.created_at = row.created_at || now;
          }
          if (baseTable === 'tasks') {
            row.updated_at = row.updated_at || now;
          }
          if (baseTable === 'approval_decisions') {
            row.decided_at = row.decided_at || now;
            const conflict = targetState.approval_decisions.find(
              (d) => Number(d.task_request_id) === Number(row.task_request_id),
            );
            if (conflict) {
              const err = new Error('Duplicate uq_approval_task_request');
              err.code = 'ER_DUP_ENTRY';
              err.errno = 1062;
              throw err;
            }
          }
          if (baseTable === 'task_assignments' && Number(row.is_current) === 1) {
            const conflict = targetState.task_assignments.find(
              (a) =>
                Number(a.task_id) === Number(row.task_id) &&
                Number(a.is_current) === 1,
            );
            if (conflict) {
              const err = new Error('Duplicate uq_task_current_assignment');
              err.code = 'ER_DUP_ENTRY';
              err.errno = 1062;
              throw err;
            }
          }
          if (baseTable === 'notifications') {
            const conflict = targetState.notifications.find(
              (n) =>
                Number(n.recipient_user_id) === Number(row.recipient_user_id) &&
                n.idempotency_key === row.idempotency_key,
            );
            if (conflict) {
              const err = new Error(
                'Duplicate uq_notifications_recipient_idempotency',
              );
              err.code = 'ER_DUP_ENTRY';
              err.errno = 1062;
              err.sqlMessage =
                "Duplicate entry for key 'uq_notifications_recipient_idempotency'";
              throw err;
            }
          }

          targetState[baseTable].push(row);
          return [row.id];
        },
        async update(patch) {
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
        const execTx = async () => {
          const txState = cloneState(targetState);
          const txForUpdate = [];
          const trx = buildHandle(txState, txForUpdate);
          const result = await callback(trx);
          commitState(txState);
          txForUpdateLogs.push(txForUpdate);
          return result;
        };

        if (!simulateLockSerialization) {
          return execTx();
        }

        const next = txQueue.then(execTx, execTx);
        txQueue = next.catch(() => {});
        return next;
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
      { id: 1, username: 'owner', display_name: 'Owner Member', account_status: 'active' },
      { id: 2, username: 'leader', display_name: 'Team Leader', account_status: 'active' },
      { id: 3, username: 'projlead', display_name: 'Project Leader', account_status: 'active' },
      { id: 4, username: 'alice', display_name: 'Alice Member', account_status: 'active' },
      { id: 5, username: 'colead', display_name: 'Co-Leader Reyes', account_status: 'active' },
      { id: 6, username: 'outsider', display_name: 'Outsider', account_status: 'active' },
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
    coLeaderDelegations: [
      {
        id: 31,
        team_membership_id: 25,
        category: 'workload_redistribution',
        status: 'active',
        granted_by: 2,
      },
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
        name: 'Project Beacon',
        timezone: 'UTC',
        status: 'active',
      },
    ],
    projectMemberships: [
      {
        id: 201,
        project_id: 101,
        team_id: 10,
        team_membership_id: 23,
        user_id: 3,
        project_role: 'project_leader',
        status: 'active',
      },
      {
        id: 202,
        project_id: 101,
        team_id: 10,
        team_membership_id: 24,
        user_id: 4,
        project_role: 'project_member',
        status: 'active',
      },
      {
        id: 203,
        project_id: 101,
        team_id: 10,
        team_membership_id: 25,
        user_id: 5,
        project_role: 'project_member',
        status: 'active',
      },
      // Note: Co-Leader (user 5) is NOT a member of Project 102!
      {
        id: 204,
        project_id: 102,
        team_id: 10,
        team_membership_id: 24,
        user_id: 4,
        project_role: 'project_member',
        status: 'active',
      },
      {
        id: 205,
        project_id: 102,
        team_id: 10,
        team_membership_id: 21,
        user_id: 1,
        project_role: 'project_member',
        status: 'active',
      },
    ],
    tasks: [
      {
        id: 500,
        scope_type: 'team',
        solo_workspace_id: null,
        team_id: 10,
        project_id: null,
        title: 'Team Ops Checklist',
        description: null,
        priority: 'medium',
        workflow_status: 'in_progress',
        progress_percent: 40,
        due_date: '2026-12-20',
        created_by: 2,
        source_request_id: null,
        is_archived: 0,
        archived_at: null,
        archived_by: null,
      },
      {
        id: 501,
        scope_type: 'project',
        solo_workspace_id: null,
        team_id: 10,
        project_id: 101,
        title: 'Atlas Schema Migration',
        description: 'Review indexes',
        priority: 'low',
        workflow_status: 'in_progress',
        progress_percent: 30,
        due_date: '2026-12-24',
        created_by: 2,
        source_request_id: null,
        is_archived: 0,
        archived_at: null,
        archived_by: null,
      },
      {
        id: 502,
        scope_type: 'project',
        solo_workspace_id: null,
        team_id: 10,
        project_id: 102,
        title: 'Beacon Security Check',
        description: null,
        priority: 'medium',
        workflow_status: 'pending',
        progress_percent: 0,
        due_date: '2026-12-26',
        created_by: 2,
        source_request_id: null,
        is_archived: 0,
        archived_at: null,
        archived_by: null,
      },
    ],
    taskAssignments: [
      { id: 1, task_id: 500, task_scope_type: 'team', assignee_user_id: 4, assigned_by: 2, is_current: 1 },
      { id: 2, task_id: 501, task_scope_type: 'project', assignee_user_id: 4, assigned_by: 2, is_current: 1 },
      { id: 3, task_id: 502, task_scope_type: 'project', assignee_user_id: 4, assigned_by: 2, is_current: 1 },
    ],
  };
}

function actor(id) {
  return {
    id,
    accountRole: 'standard_user',
    accountStatus: 'active',
    emailVerified: true,
    timezone: 'UTC',
  };
}

test('Validation rejects missing/whitespace requesterReason, invalid payloads, and invalid taskId rules', async () => {
  const db = createFakeTaskRequestDb(buildSeedFixtures());

  const blankReason = await submitTeamTaskRequest(
    {
      actorUser: actor(4),
      teamId: 10,
      payload: {
        requestType: 'task_creation',
        requesterReason: '   ',
        payload: { title: 'Valid Title' },
      },
    },
    { dbOverride: db },
  );
  assert.equal(blankReason.ok, false);
  assert.equal(blankReason.status, 422);

  const taskIdOnCreate = await submitTeamTaskRequest(
    {
      actorUser: actor(4),
      teamId: 10,
      payload: {
        requestType: 'task_creation',
        taskId: 500,
        requesterReason: 'Needs work',
        payload: { title: 'Valid Title' },
      },
    },
    { dbOverride: db },
  );
  assert.equal(taskIdOnCreate.ok, false);
  assert.equal(taskIdOnCreate.status, 422);

  const emptyChange = await submitTeamTaskRequest(
    {
      actorUser: actor(4),
      teamId: 10,
      payload: {
        requestType: 'deadline_priority_change',
        taskId: 500,
        requesterReason: 'Needs more time',
        payload: {},
      },
    },
    { dbOverride: db },
  );
  assert.equal(emptyChange.ok, false);
  assert.equal(emptyChange.status, 422);
});

test('task_creation request workflow: submit, self-approval block, Project Leader approval, resulting task + notifications', async () => {
  const db = createFakeTaskRequestDb(buildSeedFixtures());

  // Alice submits task_creation request in Project 101 without explicit assignee -> defaults to Alice on approval
  const submitted = await submitProjectTaskRequest(
    {
      actorUser: actor(4),
      projectId: 101,
      payload: {
        requestType: 'task_creation',
        requesterReason: 'Need dedicated QA checklist task for Project Atlas.',
        payload: {
          title: 'Atlas QA Verification',
          description: 'Cover edge cases',
          priority: 'high',
          dueDate: '2026-12-28',
        },
      },
    },
    { dbOverride: db },
  );
  assert.equal(submitted.ok, true);
  assert.equal(submitted.status, 201);
  assert.equal(submitted.request.status, 'pending');
  assert.equal(submitted.request.resultingTaskId, null);
  assert.equal(submitted.request.auditHistory[0].actionType, 'request_submitted');

  // Notifications sent to Team Leader (2) and Project Leader (3), deduplicated, NOT Alice (4) or non-approver Co-Leader (5)
  const recipientIds = db._state.notifications
    .map((n) => n.recipient_user_id)
    .sort((a, b) => a - b);
  assert.deepEqual(recipientIds, [2, 3]);

  // Self-approval blocked
  const selfApprove = await approveTaskRequest(
    {
      actorUser: actor(4),
      requestId: submitted.request.id,
      payload: {},
    },
    { dbOverride: db },
  );
  assert.equal(selfApprove.ok, false);
  assert.equal(selfApprove.code, 'SELF_APPROVAL_FORBIDDEN');

  // Co-Leader cannot approve task_creation
  const coLeaderApprove = await approveTaskRequest(
    {
      actorUser: actor(5),
      requestId: submitted.request.id,
      payload: {},
    },
    { dbOverride: db },
  );
  assert.equal(coLeaderApprove.ok, false);
  assert.equal(coLeaderApprove.code, 'INSUFFICIENT_AUTHORITY');

  // Project Leader approves
  const approved = await approveTaskRequest(
    {
      actorUser: actor(3),
      requestId: submitted.request.id,
      payload: { decisionNotes: 'Approved for QA sprint' },
    },
    { dbOverride: db },
  );
  assert.equal(approved.ok, true);
  assert.equal(approved.request.status, 'approved');
  assert.ok(approved.request.resultingTaskId > 0);
  assert.equal(approved.request.approvalDecision.authoritySource, 'project_leader');
  assert.equal(approved.request.approvalDecision.decision, 'approved');
  assert.equal(approved.task.id, approved.request.resultingTaskId);
  assert.equal(approved.task.sourceRequestId, submitted.request.id);
  assert.equal(approved.task.assignee.userId, 4);

  // Duplicate approval blocked with 409 REQUEST_NOT_PENDING
  const doubleApprove = await approveTaskRequest(
    {
      actorUser: actor(2),
      requestId: submitted.request.id,
      payload: {},
    },
    { dbOverride: db },
  );
  assert.equal(doubleApprove.ok, false);
  assert.equal(doubleApprove.status, 409);
  assert.equal(doubleApprove.code, 'REQUEST_NOT_PENDING');
});

test('deadline_priority_change partial update & task_deletion archival with sibling cancellation', async () => {
  const db = createFakeTaskRequestDb(buildSeedFixtures());

  // 1. Alice requests ONLY priority change on task 501 (preserving dueDate)
  const prioReq = await submitProjectTaskRequest(
    {
      actorUser: actor(4),
      projectId: 101,
      payload: {
        requestType: 'deadline_priority_change',
        taskId: 501,
        requesterReason: 'Escalate due to upstream blocker.',
        payload: { priority: 'high' },
      },
    },
    { dbOverride: db },
  );
  assert.equal(prioReq.ok, true);

  const prioApproved = await approveTaskRequest(
    {
      actorUser: actor(3),
      requestId: prioReq.request.id,
      payload: {},
    },
    { dbOverride: db },
  );
  assert.equal(prioApproved.ok, true);
  assert.equal(prioApproved.task.priority, 'high');
  assert.equal(prioApproved.task.dueDate, '2026-12-24');

  // 2. Submit two concurrent-in-lifecycle requests on task 501: one deadline change + one task_deletion
  const dlReq = await submitProjectTaskRequest(
    {
      actorUser: actor(4),
      projectId: 101,
      payload: {
        requestType: 'deadline_priority_change',
        taskId: 501,
        requesterReason: 'Extend by 2 days',
        payload: { dueDate: '2026-12-30' },
      },
    },
    { dbOverride: db },
  );
  const delReq = await submitProjectTaskRequest(
    {
      actorUser: actor(4),
      projectId: 101,
      payload: {
        requestType: 'task_deletion',
        taskId: 501,
        requesterReason: 'Superseded by new module.',
        payload: {},
      },
    },
    { dbOverride: db },
  );
  assert.equal(dlReq.ok, true);
  assert.equal(delReq.ok, true);

  // Team Leader approves task_deletion -> soft-archives task 501 & cancels dlReq without approval_decisions row for dlReq
  const delApproved = await approveTaskRequest(
    {
      actorUser: actor(2),
      requestId: delReq.request.id,
      payload: { decisionNotes: 'Confirmed duplicate scope' },
    },
    { dbOverride: db },
  );
  assert.equal(delApproved.ok, true);
  assert.equal(delApproved.task.isArchived, true);
  assert.deepEqual(delApproved.cancelledRequestIds, [dlReq.request.id]);

  const siblingRow = db._state.task_requests.find(
    (r) => r.id === dlReq.request.id,
  );
  assert.equal(siblingRow.status, 'cancelled');
  const siblingDecision = db._state.approval_decisions.find(
    (d) => d.task_request_id === dlReq.request.id,
  );
  assert.equal(siblingDecision, undefined);

  const cancelAudit = db._state.task_audit_logs.find(
    (a) =>
      a.task_request_id === dlReq.request.id &&
      a.action_type === 'request_cancelled_task_archived',
  );
  assert.ok(cancelAudit);
});

test('task_reassignment: Co-Leader project-membership isolation, assignment continuity, and concurrent duplicate request lock', async () => {
  const db = createFakeTaskRequestDb({
    ...buildSeedFixtures(),
    simulateLockSerialization: true,
  });

  // Concurrent duplicate submission on same task 501 + task_reassignment -> exactly 1 succeeds, 1 returns 409 PENDING_REQUEST_EXISTS
  const [r1, r2] = await Promise.all([
    submitProjectTaskRequest(
      {
        actorUser: actor(4),
        projectId: 101,
        payload: {
          requestType: 'task_reassignment',
          taskId: 501,
          requesterReason: 'Shift load to Co-Leader',
          payload: { assigneeUserId: 5 },
        },
      },
      { dbOverride: db },
    ),
    submitProjectTaskRequest(
      {
        actorUser: actor(4),
        projectId: 101,
        payload: {
          requestType: 'task_reassignment',
          taskId: 501,
          requesterReason: 'Duplicate submit',
          payload: { assigneeUserId: 5 },
        },
      },
      { dbOverride: db },
    ),
  ]);
  const successes = [r1, r2].filter((r) => r.ok);
  const conflicts = [r1, r2].filter((r) => !r.ok);
  assert.equal(successes.length, 1);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].status, 409);
  assert.equal(conflicts[0].code, 'PENDING_REQUEST_EXISTS');

  // Co-Leader (user 5) IS member of project 101 -> can approve reassignment for task 501
  const coLeaderApproved = await approveTaskRequest(
    {
      actorUser: actor(5),
      requestId: successes[0].request.id,
      payload: { decisionNotes: 'Taking over per delegation' },
    },
    { dbOverride: db },
  );
  assert.equal(coLeaderApproved.ok, true);
  assert.equal(
    coLeaderApproved.request.approvalDecision.authoritySource,
    'co_leader_delegation',
  );
  assert.equal(coLeaderApproved.task.assignee.userId, 5);
  assert.equal(
    db._state.task_assignments.filter(
      (a) => a.task_id === 501 && a.is_current === 1,
    ).length,
    1,
  );
  assert.equal(
    db._state.task_assignments.filter(
      (a) => a.task_id === 501 && a.is_current === 0,
    ).length,
    1,
  );

  // Co-Leader (user 5) is NOT member of project 102 -> denied approving task 502 reassignment
  const req502 = await submitProjectTaskRequest(
    {
      actorUser: actor(4),
      projectId: 102,
      payload: {
        requestType: 'task_reassignment',
        taskId: 502,
        requesterReason: 'Reassign to Owner',
        payload: { assigneeUserId: 1 },
      },
    },
    { dbOverride: db },
  );
  assert.equal(req502.ok, true);

  const coLeaderDenied502 = await approveTaskRequest(
    {
      actorUser: actor(5),
      requestId: req502.request.id,
      payload: {},
    },
    { dbOverride: db },
  );
  assert.equal(coLeaderDenied502.ok, false);
  assert.equal(coLeaderDenied502.status, 403);

  // Team member outside Project 102 (e.g., user 5) cannot be target assignee in Project 102
  const ineligibleAssigneeReq = await submitProjectTaskRequest(
    {
      actorUser: actor(4),
      projectId: 102,
      payload: {
        requestType: 'task_reassignment',
        taskId: 502,
        requesterReason: 'Attempt reassignment to non-project member',
        payload: { assigneeUserId: 5 },
      },
    },
    { dbOverride: db },
  );
  assert.equal(ineligibleAssigneeReq.ok, false);
  assert.equal(ineligibleAssigneeReq.status, 409);
  assert.equal(ineligibleAssigneeReq.code, 'INELIGIBLE_ASSIGNEE');
});

test('rejection allows resubmission & requester cancellation creates no approval_decisions', async () => {
  const db = createFakeTaskRequestDb(buildSeedFixtures());

  const firstSubmit = await submitTeamTaskRequest(
    {
      actorUser: actor(4),
      teamId: 10,
      payload: {
        requestType: 'deadline_priority_change',
        taskId: 500,
        requesterReason: 'Extend deadline',
        payload: { dueDate: '2026-12-25' },
      },
    },
    { dbOverride: db },
  );
  assert.equal(firstSubmit.ok, true);

  const rejected = await rejectTaskRequest(
    {
      actorUser: actor(2),
      requestId: firstSubmit.request.id,
      payload: { decisionNotes: 'Must keep sprint date' },
    },
    { dbOverride: db },
  );
  assert.equal(rejected.ok, true);
  assert.equal(rejected.request.status, 'rejected');
  assert.equal(rejected.request.approvalDecision.decision, 'rejected');

  // Resubmission creates a new row after rejection
  const secondSubmit = await submitTeamTaskRequest(
    {
      actorUser: actor(4),
      teamId: 10,
      payload: {
        requestType: 'deadline_priority_change',
        taskId: 500,
        requesterReason: 'Revised request with narrower extension',
        payload: { dueDate: '2026-12-22' },
      },
    },
    { dbOverride: db },
  );
  assert.equal(secondSubmit.ok, true);
  assert.notEqual(secondSubmit.request.id, firstSubmit.request.id);

  // Non-requester cancel rejected with 403
  const leaderCancel = await cancelTaskRequest(
    {
      actorUser: actor(2),
      requestId: secondSubmit.request.id,
      payload: {},
    },
    { dbOverride: db },
  );
  assert.equal(leaderCancel.ok, false);
  assert.equal(leaderCancel.status, 403);

  // Requester cancels pending request -> zero approval_decisions row added
  const decisionCountBefore = db._state.approval_decisions.length;
  const cancelled = await cancelTaskRequest(
    {
      actorUser: actor(4),
      requestId: secondSubmit.request.id,
      payload: { reason: 'No longer needed' },
    },
    { dbOverride: db },
  );
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.request.status, 'cancelled');
  assert.equal(cancelled.request.approvalDecision, null);
  assert.equal(db._state.approval_decisions.length, decisionCountBefore);
});

test('list & get enforce scope visibility and canonical lock ordering & rollback integrity hold', async () => {
  const db = createFakeTaskRequestDb({
    ...buildSeedFixtures(),
    taskRequests: [
      {
        id: 800,
        request_type: 'task_creation',
        scope_type: 'team',
        team_id: 10,
        project_id: null,
        task_id: null,
        resulting_task_id: null,
        requester_id: 1,
        status: 'pending',
        payload_json: JSON.stringify({ title: 'Owner Team Request', priority: 'low' }),
        requester_reason: 'Team task idea',
        created_at: new Date(),
        resolved_at: null,
      },
      {
        id: 801,
        request_type: 'task_reassignment',
        scope_type: 'project',
        team_id: 10,
        project_id: 101,
        task_id: 501,
        resulting_task_id: null,
        requester_id: 4,
        status: 'pending',
        payload_json: JSON.stringify({ assigneeUserId: 5 }),
        requester_reason: 'Reassign 501',
        created_at: new Date(),
        resolved_at: null,
      },
      {
        id: 802,
        request_type: 'task_reassignment',
        scope_type: 'project',
        team_id: 10,
        project_id: 102,
        task_id: 502,
        resulting_task_id: null,
        requester_id: 4,
        status: 'pending',
        payload_json: JSON.stringify({ assigneeUserId: 1 }),
        requester_reason: 'Reassign 502',
        created_at: new Date(),
        resolved_at: null,
      },
    ],
  });

  // Team Leader sees all 3 requests
  const leaderList = await listTeamTaskRequests(
    { actorUser: actor(2), teamId: 10, query: {} },
    { dbOverride: db },
  );
  assert.equal(leaderList.ok, true);
  assert.equal(leaderList.requests.length, 3);

  // Co-Leader sees ONLY 801 (project 101 reassignment), NOT 800 (team task_creation) or 802 (project 102 without membership)
  const coLeaderList = await listTeamTaskRequests(
    { actorUser: actor(5), teamId: 10, query: {} },
    { dbOverride: db },
  );
  assert.equal(coLeaderList.ok, true);
  assert.deepEqual(
    coLeaderList.requests.map((r) => r.id),
    [801],
  );

  // Owner (team_member only) sees ONLY own 800
  const ownerList = await listTeamTaskRequests(
    { actorUser: actor(1), teamId: 10, query: {} },
    { dbOverride: db },
  );
  assert.deepEqual(
    ownerList.requests.map((r) => r.id),
    [800],
  );

  // Project Leader (user 3) lists project 101
  const plList = await listProjectTaskRequests(
    { actorUser: actor(3), projectId: 101, query: {} },
    { dbOverride: db },
  );
  assert.deepEqual(
    plList.requests.map((r) => r.id),
    [801],
  );

  // Co-Leader cannot view 800 via getTaskRequestById
  const coLeaderGet800 = await getTaskRequestById(
    { actorUser: actor(5), requestId: 800 },
    { dbOverride: db },
  );
  assert.equal(coLeaderGet800.ok, false);
  assert.equal(coLeaderGet800.status, 403);

  // Approve 801 and verify CANONICAL_LOCK_ORDER
  const approved801 = await approveTaskRequest(
    { actorUser: actor(5), requestId: 801, payload: {} },
    { dbOverride: db },
  );
  assert.equal(approved801.ok, true);
  const locks = db._txForUpdateLogs[db._txForUpdateLogs.length - 1];
  for (let i = 1; i < locks.length; i += 1) {
    assert.ok(
      CANONICAL_LOCK_ORDER.indexOf(locks[i]) >=
        CANONICAL_LOCK_ORDER.indexOf(locks[i - 1]),
      `Lock order violated: ${locks.join(' -> ')}`,
    );
  }

  // Simulated mid-transaction failure rolls back atomically
  const failingDb = createFakeTaskRequestDb({
    ...buildSeedFixtures(),
    taskRequests: db._state.task_requests.filter((r) => r.id === 802),
    failOnInsertTable: 'approval_decisions',
  });
  await assert.rejects(
    () =>
      approveTaskRequest(
        { actorUser: actor(2), requestId: 802, payload: {} },
        { dbOverride: failingDb },
      ),
    (err) => err.code === 'SIMULATED_DB_FAILURE',
  );
  // Request 802 remains pending & assignee remains 4
  assert.equal(failingDb._state.task_requests[0].status, 'pending');
  assert.equal(
    failingDb._state.task_assignments.find(
      (a) => a.task_id === 502 && a.is_current === 1,
    ).assignee_user_id,
    4,
  );
});

test('removed project requester loses visibility to historical project requests across listTeamTaskRequests, listProjectTaskRequests, and getTaskRequestById while Team Leader & team-scoped requesters retain visibility', async () => {
  const seed = buildSeedFixtures();
  seed.taskRequests = [
    {
      id: 900,
      request_type: 'deadline_priority_change',
      scope_type: 'project',
      team_id: 10,
      project_id: 101,
      task_id: 501,
      resulting_task_id: null,
      requester_id: 4,
      status: 'approved',
      payload_json: JSON.stringify({ dueDate: '2026-12-29' }),
      requester_reason: 'Need extra QA time',
      created_at: new Date('2026-12-10T00:00:00.000Z'),
      resolved_at: new Date('2026-12-11T00:00:00.000Z'),
    },
    {
      id: 901,
      request_type: 'task_creation',
      scope_type: 'team',
      team_id: 10,
      project_id: null,
      task_id: null,
      resulting_task_id: null,
      requester_id: 4,
      status: 'pending',
      payload_json: JSON.stringify({ title: 'Team Ops Sync', priority: 'medium' }),
      requester_reason: 'Keep team request visible',
      created_at: new Date('2026-12-12T00:00:00.000Z'),
      resolved_at: null,
    },
  ];
  const db = createFakeTaskRequestDb(seed);

  // 1. While Alice (user 4) is active in Project 101, she can view both her project request (900) and team request (901)
  const activeAliceTeamList = await listTeamTaskRequests(
    { actorUser: actor(4), teamId: 10, query: {} },
    { dbOverride: db },
  );
  assert.equal(activeAliceTeamList.ok, true);
  assert.deepEqual(
    activeAliceTeamList.requests.map((r) => r.id).sort((a, b) => a - b),
    [900, 901],
  );

  // Simulate Alice being removed from Project 101 while remaining an active member of Team 10
  for (const pm of db._state.project_memberships) {
    if (pm.project_id === 101 && pm.user_id === 4) {
      pm.status = 'removed';
    }
  }

  // 2. Removed project requester cannot view historical project request 900 via listTeamTaskRequests,
  //    but retains visibility to team-scoped request 901
  const removedAliceTeamList = await listTeamTaskRequests(
    { actorUser: actor(4), teamId: 10, query: {} },
    { dbOverride: db },
  );
  assert.equal(removedAliceTeamList.ok, true);
  assert.deepEqual(
    removedAliceTeamList.requests.map((r) => r.id),
    [901],
  );
  assert.equal(
    removedAliceTeamList.requests.some((r) => r.id === 900 || r.targetTask?.id === 501),
    false,
  );

  // 3. Removed project requester is denied direct retrieval & project listing with 403 FORBIDDEN
  const removedAliceDirectGet = await getTaskRequestById(
    { actorUser: actor(4), requestId: 900 },
    { dbOverride: db },
  );
  assert.equal(removedAliceDirectGet.ok, false);
  assert.equal(removedAliceDirectGet.status, 403);

  const removedAliceProjectList = await listProjectTaskRequests(
    { actorUser: actor(4), projectId: 101, query: {} },
    { dbOverride: db },
  );
  assert.equal(removedAliceProjectList.ok, false);
  assert.equal(removedAliceProjectList.status, 403);

  // 4. Authorized Team Leader (user 2) retains full visibility to both 900 and 901
  const leaderList = await listTeamTaskRequests(
    { actorUser: actor(2), teamId: 10, query: {} },
    { dbOverride: db },
  );
  assert.equal(leaderList.ok, true);
  assert.deepEqual(
    leaderList.requests.map((r) => r.id).sort((a, b) => a - b),
    [900, 901],
  );
});
