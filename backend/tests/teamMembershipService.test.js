const test = require('node:test');
const assert = require('node:assert/strict');

const {
  verifyProjectAccess,
  verifyTeamAccess,
} = require('../src/services/authorizationService');
const {
  changeTeamMemberRole,
  leaveTeam,
  removeTeamMember,
} = require('../src/services/teamMembershipService');

function cloneRow(row) {
  const copy = { ...row };
  for (const [key, val] of Object.entries(copy)) {
    if (val instanceof Date) {
      copy[key] = new Date(val.getTime());
    }
  }
  return copy;
}

function createFakePhase2BDb({
  users = [],
  teams = [],
  teamMemberships = [],
  teamMembershipEvents = [],
  coLeaderDelegations = [],
  coLeaderDelegationEvents = [],
  projects = [],
  projectMemberships = [],
  projectMembershipEvents = [],
  tasks = [],
  taskAssignments = [],
  taskRequests = [],
  taskAuditLogs = [],
  notifications = [],
  failOnInsertTable = null,
} = {}) {
  const state = {
    users: users.map(cloneRow),
    teams: teams.map(cloneRow),
    team_memberships: teamMemberships.map(cloneRow),
    team_membership_events: teamMembershipEvents.map(cloneRow),
    co_leader_delegations: coLeaderDelegations.map(cloneRow),
    co_leader_delegation_events: coLeaderDelegationEvents.map(cloneRow),
    projects: projects.map(cloneRow),
    project_memberships: projectMemberships.map(cloneRow),
    project_membership_events: projectMembershipEvents.map(cloneRow),
    tasks: tasks.map(cloneRow),
    task_assignments: taskAssignments.map(cloneRow),
    task_requests: taskRequests.map(cloneRow),
    task_audit_logs: taskAuditLogs.map(cloneRow),
    notifications: notifications.map(cloneRow),
    approval_decisions: [],
    nextIds: {
      teams: teams.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      team_memberships:
        teamMemberships.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      team_membership_events:
        teamMembershipEvents.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      co_leader_delegations:
        coLeaderDelegations.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      co_leader_delegation_events:
        coLeaderDelegationEvents.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) +
        1,
      projects: projects.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      project_memberships:
        projectMemberships.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      project_membership_events:
        projectMembershipEvents.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) +
        1,
      tasks: tasks.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      task_assignments:
        taskAssignments.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      task_requests:
        taskRequests.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      task_audit_logs:
        taskAuditLogs.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      notifications:
        notifications.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
    },
  };

  const forUpdateLog = [];

  function cloneState(src) {
    return {
      users: src.users.map(cloneRow),
      teams: src.teams.map(cloneRow),
      team_memberships: src.team_memberships.map(cloneRow),
      team_membership_events: src.team_membership_events.map(cloneRow),
      co_leader_delegations: src.co_leader_delegations.map(cloneRow),
      co_leader_delegation_events: src.co_leader_delegation_events.map(cloneRow),
      projects: src.projects.map(cloneRow),
      project_memberships: src.project_memberships.map(cloneRow),
      project_membership_events: src.project_membership_events.map(cloneRow),
      tasks: src.tasks.map(cloneRow),
      task_assignments: src.task_assignments.map(cloneRow),
      task_requests: src.task_requests.map(cloneRow),
      task_audit_logs: src.task_audit_logs.map(cloneRow),
      notifications: src.notifications.map(cloneRow),
      approval_decisions: src.approval_decisions.map(cloneRow),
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

  function assertTableInvariants(targetState, tableName) {
    if (tableName === 'project_memberships') {
      const leadersByProject = new Map();
      for (const row of targetState.project_memberships) {
        if (row.status === 'removed' && !row.removed_at) {
          throw new Error('chk_pm_status_removed_at violated');
        }
        if (row.status === 'active' && row.project_role === 'project_leader') {
          const count = (leadersByProject.get(Number(row.project_id)) || 0) + 1;
          leadersByProject.set(Number(row.project_id), count);
          if (count > 1) {
            const err = new Error('Duplicate entry for uq_pm_active_leader');
            err.code = 'ER_DUP_ENTRY';
            throw err;
          }
        }
      }
    }

    if (tableName === 'team_memberships') {
      for (const row of targetState.team_memberships) {
        if ((row.status === 'removed' || row.status === 'left') && !row.removed_at) {
          throw new Error('chk_tm_status_removed_at violated');
        }
      }
    }

    if (tableName === 'co_leader_delegations') {
      for (const row of targetState.co_leader_delegations) {
        if (row.status === 'revoked' && (!row.revoked_at || !row.revoked_by)) {
          throw new Error('chk_co_leader_delegations_state violated');
        }
      }
    }

    if (tableName === 'task_assignments') {
      const currentByTask = new Map();
      for (const row of targetState.task_assignments) {
        if (Number(row.is_current) === 0 && !row.unassigned_at) {
          throw new Error('chk_ta_current_unassigned_consistency violated (unassigned_at null)');
        }
        if (Number(row.is_current) === 1 && row.unassigned_at !== null && row.unassigned_at !== undefined) {
          throw new Error('chk_ta_current_unassigned_consistency violated (unassigned_at set)');
        }
        if (Number(row.is_current) === 1) {
          const count = (currentByTask.get(Number(row.task_id)) || 0) + 1;
          currentByTask.set(Number(row.task_id), count);
          if (count > 1) {
            const err = new Error('Duplicate entry for uq_task_current_assignment');
            err.code = 'ER_DUP_ENTRY';
            throw err;
          }
        }
      }
    }

    if (tableName === 'notifications') {
      const seen = new Set();
      for (const row of targetState.notifications) {
        const key = `${row.recipient_user_id}::${row.idempotency_key}`;
        if (seen.has(key)) {
          const err = new Error('Duplicate entry for uq_notifications_recipient_idempotency');
          err.code = 'ER_DUP_ENTRY';
          throw err;
        }
        seen.add(key);
      }
    }
  }

  function buildDbHandle(targetState, activeForUpdateLog = null) {
    function makeQuery(tableSpec) {
      const trimmedSpec = String(tableSpec).trim();
      const [baseTable] = trimmedSpec.split(/\s+as\s+/i);
      const alias = /\s+as\s+([^\s]+)$/i.exec(trimmedSpec)?.[1] || baseTable;
      const joins = [];
      const predicates = [];
      const orders = [];

      function getColVal(row, colExpr) {
        if (colExpr in row) return row[colExpr];
        const short = String(colExpr).split('.').pop();
        return row[short];
      }

      function matchesPredicates(row, preds) {
        return preds.every((p) => {
          if (p.type === 'eqObj') {
            return Object.entries(p.obj).every(
              ([k, v]) => getColVal(row, k) === v,
            );
          }
          if (p.type === 'cmp') {
            const actual = getColVal(row, p.col);
            if (p.op === '=') return actual === p.val;
            if (p.op === '!=' || p.op === '<>') return actual !== p.val;
            return actual === p.val;
          }
          if (p.type === 'in') {
            return p.values.includes(getColVal(row, p.col));
          }
          if (p.type === 'notObj') {
            return !Object.entries(p.obj).every(
              ([k, v]) => getColVal(row, k) === v,
            );
          }
          if (p.type === 'notCmp') {
            const actual = getColVal(row, p.col);
            return actual !== p.val;
          }
          if (p.type === 'null') {
            const actual = getColVal(row, p.col);
            return actual === null || actual === undefined;
          }
          if (p.type === 'notNull') {
            const actual = getColVal(row, p.col);
            return actual !== null && actual !== undefined;
          }
          return true;
        });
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
          const mergedRows = [];
          for (const l of rows) {
            const matches = joinRows.filter(
              (r) => readVal(l, r, j.leftCol) === readVal(l, r, j.rightCol),
            );
            for (const m of matches) {
              const merged = { ...l };
              for (const [k, v] of Object.entries(m)) {
                merged[`${j.alias}.${k}`] = v;
                if (!(k in merged)) {
                  merged[k] = v;
                }
              }
              mergedRows.push(merged);
            }
          }
          rows = mergedRows;
        }

        let filtered = rows.filter((row) => matchesPredicates(row, predicates));

        for (const ord of orders) {
          filtered = [...filtered].sort((a, b) => {
            const av = getColVal(a, ord.col);
            const bv = getColVal(b, ord.col);
            if (av === bv) return 0;
            if (ord.dir === 'desc') return av < bv ? 1 : -1;
            return av < bv ? -1 : 1;
          });
        }

        return filtered.map((r) => ({ ...r }));
      }

      const q = {
        select() {
          return q;
        },
        join(joinSpec, leftCol, rightCol) {
          const [tbl] = String(joinSpec).trim().split(/\s+as\s+/i);
          const jAlias =
            /\s+as\s+([^\s]+)$/i.exec(String(joinSpec).trim())?.[1] || tbl;
          joins.push({ tbl, alias: jAlias, leftCol, rightCol });
          return q;
        },
        where(arg1, arg2, arg3) {
          if (typeof arg1 === 'object' && arg1 !== null) {
            predicates.push({ type: 'eqObj', obj: arg1 });
          } else if (arguments.length === 2) {
            predicates.push({ type: 'cmp', col: arg1, op: '=', val: arg2 });
          } else if (arguments.length === 3) {
            predicates.push({ type: 'cmp', col: arg1, op: arg2, val: arg3 });
          }
          return q;
        },
        whereIn(col, values) {
          predicates.push({ type: 'in', col, values: [...values] });
          return q;
        },
        whereNot(arg1, arg2) {
          if (typeof arg1 === 'object' && arg1 !== null) {
            predicates.push({ type: 'notObj', obj: arg1 });
          } else {
            predicates.push({ type: 'notCmp', col: arg1, val: arg2 });
          }
          return q;
        },
        whereNull(col) {
          predicates.push({ type: 'null', col });
          return q;
        },
        whereNotNull(col) {
          predicates.push({ type: 'notNull', col });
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
          return rows[0] ? { ...rows[0] } : undefined;
        },
        async insert(payload) {
          if (failOnInsertTable && failOnInsertTable === baseTable) {
            throw new Error(`Simulated insert failure on ${baseTable}`);
          }
          const now = new Date();
          const rowsToInsert = Array.isArray(payload) ? payload : [payload];
          const insertedIds = [];

          for (const item of rowsToInsert) {
            const id =
              item.id !== undefined
                ? item.id
                : (targetState.nextIds[baseTable] =
                    (targetState.nextIds[baseTable] || 1) + 1) - 1;
            if (item.id !== undefined && targetState.nextIds[baseTable] <= Number(item.id)) {
              targetState.nextIds[baseTable] = Number(item.id) + 1;
            }
            const record = {
              ...item,
              id,
              created_at: item.created_at ?? now,
              updated_at: item.updated_at ?? now,
            };
            if (!targetState[baseTable]) {
              targetState[baseTable] = [];
            }
            targetState[baseTable].push(record);
            assertTableInvariants(targetState, baseTable);
            insertedIds.push(id);
          }
          return insertedIds;
        },
        async update(patch) {
          const now = new Date();
          let updated = 0;
          const rows = targetState[baseTable] || [];
          for (const row of rows) {
            if (matchesPredicates(row, predicates)) {
              Object.assign(row, patch);
              if (!('updated_at' in patch) && 'updated_at' in row) {
                row.updated_at = now;
              }
              updated += 1;
            }
          }
          assertTableInvariants(targetState, baseTable);
          return updated;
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

    const db = (spec) => makeQuery(spec);
    db.fn = { now: () => new Date() };
    db.raw = async () => [[{ threadId: 901 }]];
    db.transaction = async (work) => {
      const staged = cloneState(targetState);
      const trx = buildDbHandle(staged, forUpdateLog);
      const result = await work(trx);
      commitState(staged);
      return result;
    };
    return db;
  }

  return {
    db: buildDbHandle(state, forUpdateLog),
    state,
    forUpdateLog,
  };
}

function buildBaselineFixture(overrides = {}) {
  return createFakePhase2BDb({
    users: [
      { id: 1, username: 'owner', display_name: 'Owner Member', account_status: 'active' },
      { id: 2, username: 'leader', display_name: 'Primary Leader', account_status: 'active' },
      { id: 3, username: 'alice', display_name: 'Alice Member', account_status: 'active' },
      { id: 4, username: 'bob', display_name: 'Bob Member', account_status: 'active' },
      { id: 5, username: 'outsider', display_name: 'Outsider', account_status: 'active' },
      { id: 6, username: 'secondary', display_name: 'Secondary Leader', account_status: 'active' },
    ],
    teams: [
      {
        id: 10,
        name: 'Core Platform',
        slug: 'core-platform',
        owner_user_id: 1,
        timezone: 'UTC',
        status: 'active',
        created_by: 1,
      },
    ],
    teamMemberships: [
      { id: 21, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active', added_by: 1, removed_at: null },
      { id: 22, team_id: 10, user_id: 2, team_role: 'team_leader', status: 'active', added_by: 1, removed_at: null },
      { id: 23, team_id: 10, user_id: 3, team_role: 'team_member', status: 'active', added_by: 2, removed_at: null },
      { id: 24, team_id: 10, user_id: 4, team_role: 'team_member', status: 'active', added_by: 2, removed_at: null },
    ],
    ...overrides,
  });
}

const actorOwner = { id: 1, accountRole: 'standard_user', accountStatus: 'active' };
const actorLeader = { id: 2, accountRole: 'standard_user', accountStatus: 'active' };
const actorAlice = { id: 3, accountRole: 'standard_user', accountStatus: 'active' };
const actorBob = { id: 4, accountRole: 'standard_user', accountStatus: 'active' };
const actorOutsider = { id: 5, accountRole: 'standard_user', accountStatus: 'active' };
const actorSecondary = { id: 6, accountRole: 'standard_user', accountStatus: 'active' };

test('changeTeamMemberRole enforces Decision 1 (Team Leader required; Team Owner without team_leader denied) and protects last leader', async () => {
  const { db, state } = buildBaselineFixture();

  const outsiderDenied = await changeTeamMemberRole(
    {
      actorUser: actorOutsider,
      teamId: 10,
      targetUserId: 3,
      payload: { teamRole: 'team_leader' },
    },
    { dbOverride: db },
  );
  assert.equal(outsiderDenied.ok, false);
  assert.equal(outsiderDenied.status, 403);
  assert.equal(outsiderDenied.code, 'FORBIDDEN');

  const ownerDenied = await changeTeamMemberRole(
    {
      actorUser: actorOwner,
      teamId: 10,
      targetUserId: 3,
      payload: { teamRole: 'team_leader' },
    },
    { dbOverride: db },
  );
  assert.equal(ownerDenied.ok, false);
  assert.equal(ownerDenied.status, 403);
  assert.equal(ownerDenied.code, 'TEAM_LEADER_REQUIRED');

  const lastLeaderBlocked = await changeTeamMemberRole(
    {
      actorUser: actorLeader,
      teamId: 10,
      targetUserId: 2,
      payload: { teamRole: 'team_member', reason: 'Step down' },
    },
    { dbOverride: db },
  );
  assert.equal(lastLeaderBlocked.ok, false);
  assert.equal(lastLeaderBlocked.status, 409);
  assert.equal(lastLeaderBlocked.code, 'LAST_TEAM_LEADER');
  assert.equal(
    state.team_memberships.find((m) => m.user_id === 2).team_role,
    'team_leader',
  );
});

test('changeTeamMemberRole promotes member, atomically revokes active Co-Leader delegation (Decision 2), and allows demotion when >= 2 leaders exist', async () => {
  const { db, state, forUpdateLog } = buildBaselineFixture({
    coLeaderDelegations: [
      {
        id: 71,
        team_membership_id: 23,
        category: 'workload_redistribution',
        status: 'active',
        granted_by: 2,
        granted_at: new Date('2026-12-10T00:00:00.000Z'),
        revoked_by: null,
        revoked_at: null,
        revoke_reason: null,
      },
    ],
  });

  // Same-role no-op
  const noopRes = await changeTeamMemberRole(
    {
      actorUser: actorLeader,
      teamId: 10,
      targetUserId: 3,
      payload: { teamRole: 'team_member' },
    },
    { dbOverride: db },
  );
  assert.equal(noopRes.ok, true);
  assert.equal(noopRes.changed, false);
  assert.equal(state.team_membership_events.length, 0);

  // Promote Alice (user 3) -> revokes delegation 71
  const promoteRes = await changeTeamMemberRole(
    {
      actorUser: actorLeader,
      teamId: 10,
      targetUserId: 3,
      payload: { teamRole: 'team_leader', reason: 'Expanding leadership' },
    },
    { dbOverride: db },
  );
  assert.equal(promoteRes.ok, true);
  assert.equal(promoteRes.changed, true);
  assert.deepEqual(promoteRes.revokedDelegationIds, [71]);
  assert.equal(promoteRes.membership.teamRole, 'team_leader');

  const aliceMembership = state.team_memberships.find((m) => m.user_id === 3);
  assert.equal(aliceMembership.team_role, 'team_leader');

  const revokedDelegation = state.co_leader_delegations.find((d) => d.id === 71);
  assert.equal(revokedDelegation.status, 'revoked');
  assert.equal(revokedDelegation.revoked_by, 2);
  assert.ok(revokedDelegation.revoked_at instanceof Date);
  assert.equal(revokedDelegation.revoke_reason, 'promoted_to_team_leader');

  assert.equal(state.co_leader_delegation_events.length, 1);
  assert.equal(state.co_leader_delegation_events[0].event_type, 'revoked');
  assert.equal(state.co_leader_delegation_events[0].co_leader_delegation_id, 71);
  assert.equal(state.team_membership_events.length, 1);
  assert.equal(state.team_membership_events[0].event_type, 'role_changed');
  assert.ok(state.notifications.length >= 1);

  assert.ok(forUpdateLog.indexOf('teams') < forUpdateLog.indexOf('team_memberships'));
  assert.ok(
    forUpdateLog.indexOf('team_memberships') <
      forUpdateLog.indexOf('co_leader_delegations'),
  );

  // Now two active leaders exist (2 and 3): leader 2 can demote user 3
  const demoteRes = await changeTeamMemberRole(
    {
      actorUser: actorLeader,
      teamId: 10,
      targetUserId: 3,
      payload: { teamRole: 'team_member', reason: 'Rotating lead' },
    },
    { dbOverride: db },
  );
  assert.equal(demoteRes.ok, true);
  assert.equal(demoteRes.changed, true);
  assert.equal(state.team_memberships.find((m) => m.user_id === 3).team_role, 'team_member');
});

test('removeTeamMember rejects owner, self-removal, last leader, archived team, missing handovers, extra mappings, and ineligible replacements', async () => {
  const { db } = buildBaselineFixture({
    projects: [
      { id: 101, team_id: 10, name: 'Active Project', status: 'active' },
    ],
    projectMemberships: [
      { id: 201, project_id: 101, team_id: 10, user_id: 3, project_role: 'project_leader', status: 'active', removed_at: null },
      { id: 202, project_id: 101, team_id: 10, user_id: 4, project_role: 'project_member', status: 'active', removed_at: null },
    ],
    tasks: [
      { id: 301, scope_type: 'team', team_id: 10, project_id: null, title: 'Team T', workflow_status: 'in_progress', is_archived: 0 },
      { id: 302, scope_type: 'project', team_id: 10, project_id: 101, title: 'Proj T', workflow_status: 'pending', is_archived: 0 },
    ],
    taskAssignments: [
      { id: 401, task_id: 301, assignee_user_id: 3, assigned_by: 2, is_current: 1, unassigned_at: null },
      { id: 402, task_id: 302, assignee_user_id: 3, assigned_by: 2, is_current: 1, unassigned_at: null },
    ],
  });

  const selfRes = await removeTeamMember(
    { actorUser: actorLeader, teamId: 10, targetUserId: 2, payload: {} },
    { dbOverride: db },
  );
  assert.equal(selfRes.status, 409);
  assert.equal(selfRes.code, 'SELF_REMOVAL_USE_LEAVE');

  const ownerRes = await removeTeamMember(
    { actorUser: actorLeader, teamId: 10, targetUserId: 1, payload: {} },
    { dbOverride: db },
  );
  assert.equal(ownerRes.status, 409);
  assert.equal(ownerRes.code, 'TEAM_OWNER_CANNOT_BE_REMOVED');

  const missingLeaderRepl = await removeTeamMember(
    {
      actorUser: actorLeader,
      teamId: 10,
      targetUserId: 3,
      payload: { taskHandovers: { '301': 4, '302': 4 } },
    },
    { dbOverride: db },
  );
  assert.equal(missingLeaderRepl.status, 409);
  assert.equal(missingLeaderRepl.code, 'PROJECT_LEADER_REPLACEMENT_REQUIRED');

  const ineligibleLeaderRepl = await removeTeamMember(
    {
      actorUser: actorLeader,
      teamId: 10,
      targetUserId: 3,
      payload: {
        projectLeaderReplacements: { '101': 5 },
        taskHandovers: { '301': 4, '302': 4 },
      },
    },
    { dbOverride: db },
  );
  assert.equal(ineligibleLeaderRepl.status, 409);
  assert.equal(ineligibleLeaderRepl.code, 'INELIGIBLE_PROJECT_LEADER_REPLACEMENT');

  const missingTaskHandover = await removeTeamMember(
    {
      actorUser: actorLeader,
      teamId: 10,
      targetUserId: 3,
      payload: {
        projectLeaderReplacements: { '101': 4 },
      },
    },
    { dbOverride: db },
  );
  assert.equal(missingTaskHandover.status, 409);
  assert.equal(missingTaskHandover.code, 'TASK_HANDOVER_REQUIRED');

  // Task 302 belongs to project 101, and user 1 is not an active member of project 101 (and not becoming leader of 101)
  const ineligibleTaskRepl = await removeTeamMember(
    {
      actorUser: actorLeader,
      teamId: 10,
      targetUserId: 3,
      payload: {
        projectLeaderReplacements: { '101': 4 },
        taskHandovers: { '301': 4, '302': 1 },
      },
    },
    { dbOverride: db },
  );
  assert.equal(ineligibleTaskRepl.status, 409);
  assert.equal(ineligibleTaskRepl.code, 'INELIGIBLE_TASK_REPLACEMENT');

  // Extraneous unexpected task/project mapping key rejected cleanly
  const extraMapping = await removeTeamMember(
    {
      actorUser: actorLeader,
      teamId: 10,
      targetUserId: 3,
      payload: {
        projectLeaderReplacements: { '101': 4, '999': 4 },
        taskHandovers: { '301': 4, '302': 4 },
      },
    },
    { dbOverride: db },
  );
  assert.equal(extraMapping.status, 422);
  assert.equal(extraMapping.code, 'VALIDATION_ERROR');

  // Archived team rejected
  const archivedDb = buildBaselineFixture({
    teams: [
      { id: 10, name: 'Archived Team', slug: 'arch', owner_user_id: 1, timezone: 'UTC', status: 'archived', created_by: 1 },
    ],
  }).db;
  const archivedRes = await removeTeamMember(
    { actorUser: actorLeader, teamId: 10, targetUserId: 3, payload: {} },
    { dbOverride: archivedDb },
  );
  assert.equal(archivedRes.status, 409);
  assert.equal(archivedRes.code, 'TEAM_ARCHIVED');
});

test('removeTeamMember atomically handles multi-project leader handover, archived project cleanup (Decision 3), task reassignment, delegation revocation, pending requester cancellations (Decision 4), lock order, and immediate access denial', async () => {
  const { db, state, forUpdateLog } = buildBaselineFixture({
    coLeaderDelegations: [
      {
        id: 72,
        team_membership_id: 23,
        category: 'workload_redistribution',
        status: 'active',
        granted_by: 2,
        granted_at: new Date('2026-12-10T00:00:00.000Z'),
        revoked_by: null,
        revoked_at: null,
        revoke_reason: null,
      },
    ],
    projects: [
      // User 4 is already an active project_member in 101
      { id: 101, team_id: 10, name: 'Active Proj One', status: 'active' },
      // User 1 is already an active project_member in 102 (eligible replacement leader & assignee per Section 10.2)
      { id: 102, team_id: 10, name: 'Active Proj Two', status: 'active' },
      // Archived project 103: cleaned up without replacement!
      { id: 103, team_id: 10, name: 'Archived Proj', status: 'archived' },
    ],
    projectMemberships: [
      { id: 201, project_id: 101, team_id: 10, user_id: 3, project_role: 'project_leader', status: 'active', removed_at: null },
      { id: 202, project_id: 101, team_id: 10, user_id: 4, project_role: 'project_member', status: 'active', removed_at: null },
      { id: 203, project_id: 102, team_id: 10, user_id: 3, project_role: 'project_leader', status: 'active', removed_at: null },
      { id: 204, project_id: 103, team_id: 10, user_id: 3, project_role: 'project_leader', status: 'active', removed_at: null },
      { id: 205, project_id: 102, team_id: 10, user_id: 1, project_role: 'project_member', status: 'active', removed_at: null },
    ],
    tasks: [
      { id: 301, scope_type: 'team', team_id: 10, project_id: null, title: 'Open Team Task', workflow_status: 'in_progress', is_archived: 0 },
      { id: 302, scope_type: 'project', team_id: 10, project_id: 101, title: 'Open Proj 101 Task', workflow_status: 'pending', is_archived: 0 },
      // Completed task: should NOT require handover
      { id: 303, scope_type: 'team', team_id: 10, project_id: null, title: 'Done Task', workflow_status: 'completed', is_archived: 0 },
      // Project 102 task handed to user 1 who becomes project 102 leader in the same tx!
      { id: 304, scope_type: 'project', team_id: 10, project_id: 102, title: 'Open Proj 102 Task', workflow_status: 'pending', is_archived: 0 },
    ],
    taskAssignments: [
      { id: 401, task_id: 301, assignee_user_id: 3, assigned_by: 2, is_current: 1, unassigned_at: null },
      { id: 402, task_id: 302, assignee_user_id: 3, assigned_by: 2, is_current: 1, unassigned_at: null },
      { id: 403, task_id: 303, assignee_user_id: 3, assigned_by: 2, is_current: 1, unassigned_at: null },
      { id: 404, task_id: 304, assignee_user_id: 3, assigned_by: 2, is_current: 1, unassigned_at: null },
    ],
    taskRequests: [
      // Pending requester requests in team 10 by user 3 -> cancelled
      { id: 501, scope_type: 'team', team_id: 10, project_id: null, task_id: 301, request_type: 'task_reassignment', requester_id: 3, status: 'pending', payload_json: '{bad-or-opaque-json', resolved_at: null },
      { id: 502, scope_type: 'project', team_id: 10, project_id: 101, task_id: 302, request_type: 'task_details_change', requester_id: 3, status: 'pending', payload_json: '{"title":"x"}', resolved_at: null },
      // Creation request with null task_id by user 3 -> cancelled
      { id: 503, scope_type: 'team', team_id: 10, project_id: null, task_id: null, request_type: 'task_creation', requester_id: 3, status: 'pending', payload_json: '{"title":"New"}', resolved_at: null },
      // Other requester's pending request -> MUST stay pending
      { id: 504, scope_type: 'team', team_id: 10, project_id: null, task_id: 301, request_type: 'task_details_change', requester_id: 4, status: 'pending', payload_json: '{"title":"Keep"}', resolved_at: null },
      // Already approved request by user 3 -> MUST stay approved
      { id: 505, scope_type: 'team', team_id: 10, project_id: null, task_id: 301, request_type: 'task_details_change', requester_id: 3, status: 'approved', payload_json: '{}', resolved_at: new Date('2026-12-01T00:00:00.000Z') },
    ],
  });

  const res = await removeTeamMember(
    {
      actorUser: actorLeader,
      teamId: 10,
      targetUserId: 3,
      payload: {
        reason: 'Left organization',
        projectLeaderReplacements: {
          '101': 4,
          '102': 1,
        },
        taskHandovers: {
          '301': 2,
          '302': 4,
          '304': 1,
        },
      },
    },
    { dbOverride: db },
  );

  assert.equal(res.ok, true);
  assert.equal(res.removedUserId, 3);
  assert.deepEqual(res.replacedProjectLeaderProjectIds, [101, 102]);
  assert.deepEqual(res.reassignedTaskIds, [301, 302, 304]);
  assert.deepEqual(res.revokedDelegationIds, [72]);
  assert.deepEqual(res.removedProjectMembershipIds, [201, 203, 204]);
  assert.deepEqual(res.cancelledRequestIds, [501, 502, 503]);

  // Verify team membership & event
  const tmAlice = state.team_memberships.find((m) => m.id === 23);
  assert.equal(tmAlice.status, 'removed');
  assert.equal(tmAlice.removed_by, 2);
  assert.ok(tmAlice.removed_at instanceof Date);
  assert.ok(
    state.team_membership_events.some(
      (e) => e.event_type === 'removed' && e.user_id === 3,
    ),
  );

  // Verify project 101 replacement (user 4 promoted), 102 replacement (user 1 promoted), 103 archived cleanup
  assert.equal(state.project_memberships.find((m) => m.id === 201).status, 'removed');
  assert.equal(state.project_memberships.find((m) => m.id === 202).project_role, 'project_leader');
  assert.equal(state.project_memberships.find((m) => m.id === 203).status, 'removed');
  assert.equal(state.project_memberships.find((m) => m.id === 204).status, 'removed');
  assert.ok(
    state.project_memberships.some(
      (m) => m.project_id === 102 && m.user_id === 1 && m.project_role === 'project_leader' && m.status === 'active',
    ),
  );

  // Verify open task assignments updated and completed task untouched
  assert.equal(state.task_assignments.find((a) => a.id === 401).is_current, 0);
  assert.equal(state.task_assignments.find((a) => a.id === 403).is_current, 1);
  assert.ok(
    state.task_assignments.some(
      (a) => a.task_id === 304 && a.assignee_user_id === 1 && a.is_current === 1,
    ),
  );

  // Decision 4: pending requests cancelled + audit logs, 0 approval_decisions
  assert.equal(state.task_requests.find((r) => r.id === 501).status, 'cancelled');
  assert.equal(state.task_requests.find((r) => r.id === 502).status, 'cancelled');
  assert.equal(state.task_requests.find((r) => r.id === 503).status, 'cancelled');
  assert.equal(state.task_requests.find((r) => r.id === 504).status, 'pending');
  assert.equal(state.task_requests.find((r) => r.id === 505).status, 'approved');
  assert.equal(state.approval_decisions.length, 0);
  const cancelAudits = state.task_audit_logs.filter(
    (log) => log.action_type === 'request_cancelled_member_removed',
  );
  assert.equal(cancelAudits.length, 3);

  // Verify canonical lock order strictly monotonic
  const canonicalOrder = [
    'teams',
    'team_memberships',
    'co_leader_delegations',
    'projects',
    'project_memberships',
    'tasks',
    'task_assignments',
    'task_requests',
  ];
  let lastIdx = -1;
  for (const tbl of forUpdateLog) {
    const idx = canonicalOrder.indexOf(tbl);
    assert.ok(idx >= lastIdx, `Lock order violated at ${tbl}: ${forUpdateLog.join(' -> ')}`);
    lastIdx = idx;
  }

  // Immediate access denial for removed member (Alice, user 3)
  const teamAccessAfter = await verifyTeamAccess(db, {
    actorUser: actorAlice,
    teamId: 10,
  });
  assert.equal(teamAccessAfter.ok, false);
  assert.equal(teamAccessAfter.status, 403);

  const projAccessAfter = await verifyProjectAccess(db, {
    actorUser: actorAlice,
    projectId: 101,
  });
  assert.equal(projAccessAfter.ok, false);
  assert.equal(projAccessAfter.status, 403);
});

test('removeTeamMember rolls back all writes atomically on mid-transaction failure', async () => {
  const { db, state } = buildBaselineFixture({
    projects: [{ id: 101, team_id: 10, name: 'P1', status: 'active' }],
    projectMemberships: [
      { id: 201, project_id: 101, team_id: 10, user_id: 3, project_role: 'project_leader', status: 'active', removed_at: null },
      { id: 202, project_id: 101, team_id: 10, user_id: 4, project_role: 'project_member', status: 'active', removed_at: null },
    ],
    tasks: [
      { id: 301, scope_type: 'team', team_id: 10, project_id: null, title: 'T1', workflow_status: 'in_progress', is_archived: 0 },
    ],
    taskAssignments: [
      { id: 401, task_id: 301, assignee_user_id: 3, assigned_by: 2, is_current: 1, unassigned_at: null },
    ],
    taskRequests: [
      { id: 501, scope_type: 'team', team_id: 10, project_id: null, task_id: 301, request_type: 'task_reassignment', requester_id: 3, status: 'pending', payload_json: '{}', resolved_at: null },
    ],
    failOnInsertTable: 'notifications',
  });

  await assert.rejects(() =>
    removeTeamMember(
      {
        actorUser: actorLeader,
        teamId: 10,
        targetUserId: 3,
        payload: {
          projectLeaderReplacements: { '101': 4 },
          taskHandovers: { '301': 4 },
        },
      },
      { dbOverride: db },
    ),
  );

  assert.equal(state.team_memberships.find((m) => m.id === 23).status, 'active');
  assert.equal(state.project_memberships.find((m) => m.id === 201).status, 'active');
  assert.equal(state.project_memberships.find((m) => m.id === 202).project_role, 'project_member');
  assert.equal(state.task_assignments.filter((a) => a.task_id === 301).length, 1);
  assert.equal(state.task_assignments[0].is_current, 1);
  assert.equal(state.task_requests[0].status, 'pending');
  assert.equal(state.task_audit_logs.length, 0);
});

test('leaveTeam blocks owner and last leader, enforces HANDOVER_REQUIRED, and allows clean departure + secondary leader handover leave', async () => {
  const { db, state } = buildBaselineFixture({
    teamMemberships: [
      { id: 21, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active', added_by: 1, removed_at: null },
      { id: 22, team_id: 10, user_id: 2, team_role: 'team_leader', status: 'active', added_by: 1, removed_at: null },
      { id: 23, team_id: 10, user_id: 3, team_role: 'team_member', status: 'active', added_by: 2, removed_at: null },
      { id: 24, team_id: 10, user_id: 4, team_role: 'team_member', status: 'active', added_by: 2, removed_at: null },
      { id: 26, team_id: 10, user_id: 6, team_role: 'team_leader', status: 'active', added_by: 2, removed_at: null },
    ],
    projects: [
      { id: 101, team_id: 10, name: 'Active P', status: 'active' },
      { id: 102, team_id: 10, name: 'Archived P', status: 'archived' },
    ],
    projectMemberships: [
      { id: 201, project_id: 101, team_id: 10, user_id: 6, project_role: 'project_leader', status: 'active', removed_at: null },
      { id: 202, project_id: 101, team_id: 10, user_id: 4, project_role: 'project_member', status: 'active', removed_at: null },
      { id: 203, project_id: 102, team_id: 10, user_id: 6, project_role: 'project_member', status: 'active', removed_at: null },
    ],
    tasks: [
      { id: 301, scope_type: 'team', team_id: 10, project_id: null, title: 'Secondary Lead Task', workflow_status: 'pending', is_archived: 0 },
    ],
    taskAssignments: [
      { id: 401, task_id: 301, assignee_user_id: 6, assigned_by: 2, is_current: 1, unassigned_at: null },
    ],
    taskRequests: [
      { id: 501, scope_type: 'team', team_id: 10, project_id: null, task_id: 301, request_type: 'task_deadline_priority_change', requester_id: 6, status: 'pending', payload_json: '{}', resolved_at: null },
    ],
  });

  // Owner cannot leave
  const ownerLeave = await leaveTeam(
    { actorUser: actorOwner, teamId: 10, payload: {} },
    { dbOverride: db },
  );
  assert.equal(ownerLeave.status, 409);
  assert.equal(ownerLeave.code, 'TEAM_OWNER_CANNOT_LEAVE');

  // Alice has zero active project_leader / task blockers -> can leave cleanly
  const aliceLeave = await leaveTeam(
    { actorUser: actorAlice, teamId: 10, payload: { reason: 'Moving teams' } },
    { dbOverride: db },
  );
  assert.equal(aliceLeave.ok, true);
  assert.equal(aliceLeave.membershipStatus, 'left');
  assert.equal(state.team_memberships.find((m) => m.id === 23).status, 'left');

  // Secondary leader (user 6) without handover -> HANDOVER_REQUIRED (even if inline handover maps are sent)
  const blockedLeave = await leaveTeam(
    {
      actorUser: actorSecondary,
      teamId: 10,
      payload: {
        projectLeaderReplacements: { '101': 4 },
        taskHandovers: { '301': 2 },
      },
    },
    { dbOverride: db },
  );
  assert.equal(blockedLeave.ok, false);
  assert.equal(blockedLeave.status, 409);
  assert.equal(blockedLeave.code, 'HANDOVER_REQUIRED');

  // Team Leader completes prerequisite handover of Project 101 leader and Task 301 beforehand
  state.project_memberships.find((m) => m.id === 201).project_role = 'project_member';
  state.project_memberships.find((m) => m.id === 202).project_role = 'project_leader';
  state.task_assignments[0].is_current = 0;
  state.task_assignments[0].unassigned_at = new Date();
  state.task_assignments[0].unassigned_by = 2;

  // Now secondary leader can leave cleanly; archived project 102 cleanup (201 + 203) & pending request 501 cancellation still run atomically
  const secondaryLeave = await leaveTeam(
    {
      actorUser: actorSecondary,
      teamId: 10,
      payload: {
        reason: 'Handing over cleanly',
      },
    },
    { dbOverride: db },
  );
  assert.equal(secondaryLeave.ok, true);
  assert.equal(secondaryLeave.membershipStatus, 'left');
  assert.deepEqual(secondaryLeave.replacedProjectLeaderProjectIds, []);
  assert.deepEqual(secondaryLeave.reassignedTaskIds, []);
  assert.deepEqual(secondaryLeave.removedProjectMembershipIds, [201, 203]);
  assert.deepEqual(secondaryLeave.cancelledRequestIds, [501]);

  assert.ok(
    state.task_audit_logs.some(
      (log) =>
        log.task_request_id === 501 &&
        log.action_type === 'request_cancelled_member_left',
    ),
  );

  // Immediate access revocation
  const accessAfterLeave = await verifyTeamAccess(db, {
    actorUser: actorSecondary,
    teamId: 10,
  });
  assert.equal(accessAfterLeave.ok, false);
  assert.equal(accessAfterLeave.status, 403);

  // Now only user 2 remains as active team_leader -> cannot leave!
  const lastLeaderLeave = await leaveTeam(
    { actorUser: actorLeader, teamId: 10, payload: {} },
    { dbOverride: db },
  );
  assert.equal(lastLeaderLeave.ok, false);
  assert.equal(lastLeaderLeave.status, 409);
  assert.equal(lastLeaderLeave.code, 'LAST_TEAM_LEADER');
});

test('removeTeamMember rejects non-member actor (FORBIDDEN) and Bob removing someone as team_member (TEAM_LEADER_REQUIRED)', async () => {
  const { db } = buildBaselineFixture();

  const outsiderDenied = await removeTeamMember(
    { actorUser: actorOutsider, teamId: 10, targetUserId: 3, payload: {} },
    { dbOverride: db },
  );
  assert.equal(outsiderDenied.ok, false);
  assert.equal(outsiderDenied.status, 403);
  assert.equal(outsiderDenied.code, 'FORBIDDEN');

  const memberDenied = await removeTeamMember(
    { actorUser: actorBob, teamId: 10, targetUserId: 3, payload: {} },
    { dbOverride: db },
  );
  assert.equal(memberDenied.ok, false);
  assert.equal(memberDenied.status, 403);
  assert.equal(memberDenied.code, 'TEAM_LEADER_REQUIRED');
});

test('changeTeamMemberRole protects Team Owner from demotion/role changes even with multiple active Team Leaders and rolls back on injected failure', async () => {
  // 1. Multiple active leaders: Owner (user 1) has team_leader alongside Primary Leader (user 2)
  const { db, state } = buildBaselineFixture({
    teamMemberships: [
      { id: 21, team_id: 10, user_id: 1, team_role: 'team_leader', status: 'active', added_by: 1, removed_at: null },
      { id: 22, team_id: 10, user_id: 2, team_role: 'team_leader', status: 'active', added_by: 1, removed_at: null },
      { id: 23, team_id: 10, user_id: 3, team_role: 'team_member', status: 'active', added_by: 2, removed_at: null },
      { id: 24, team_id: 10, user_id: 4, team_role: 'team_member', status: 'active', added_by: 2, removed_at: null },
    ],
  });

  // Leader attempting to demote Team Owner -> 409 TEAM_OWNER_ROLE_PROTECTED
  const leaderDemoteOwner = await changeTeamMemberRole(
    {
      actorUser: actorLeader,
      teamId: 10,
      targetUserId: 1,
      payload: { teamRole: 'team_member', reason: 'Demote owner' },
    },
    { dbOverride: db },
  );
  assert.equal(leaderDemoteOwner.ok, false);
  assert.equal(leaderDemoteOwner.status, 409);
  assert.equal(leaderDemoteOwner.code, 'TEAM_OWNER_ROLE_PROTECTED');
  assert.equal(state.team_memberships.find((m) => m.user_id === 1).team_role, 'team_leader');

  // Team Owner (holding team_leader) attempting to change own membership role -> 409 TEAM_OWNER_ROLE_PROTECTED
  const ownerSelfDemote = await changeTeamMemberRole(
    {
      actorUser: actorOwner,
      teamId: 10,
      targetUserId: 1,
      payload: { teamRole: 'team_member', reason: 'Self demote' },
    },
    { dbOverride: db },
  );
  assert.equal(ownerSelfDemote.ok, false);
  assert.equal(ownerSelfDemote.status, 409);
  assert.equal(ownerSelfDemote.code, 'TEAM_OWNER_ROLE_PROTECTED');
  assert.equal(state.team_membership_events.length, 0);

  // Ordinary member promotion and demotion still work while Owner stays protected
  const promoteAlice = await changeTeamMemberRole(
    {
      actorUser: actorLeader,
      teamId: 10,
      targetUserId: 3,
      payload: { teamRole: 'team_leader', reason: 'Promote Alice' },
    },
    { dbOverride: db },
  );
  assert.equal(promoteAlice.ok, true);
  assert.equal(promoteAlice.membership.teamRole, 'team_leader');

  const demoteAlice = await changeTeamMemberRole(
    {
      actorUser: actorLeader,
      teamId: 10,
      targetUserId: 3,
      payload: { teamRole: 'team_member', reason: 'Demote Alice' },
    },
    { dbOverride: db },
  );
  assert.equal(demoteAlice.ok, true);
  assert.equal(demoteAlice.membership.teamRole, 'team_member');

  // 2. Non-leader Team Owner attempting to change own role or another member's role -> 403 TEAM_LEADER_REQUIRED;
  // Team Leader attempting to promote/change non-leader Team Owner -> 409 TEAM_OWNER_ROLE_PROTECTED
  const plainOwnerFixture = buildBaselineFixture();
  const nonLeaderOwnerSelf = await changeTeamMemberRole(
    {
      actorUser: actorOwner,
      teamId: 10,
      targetUserId: 1,
      payload: { teamRole: 'team_leader' },
    },
    { dbOverride: plainOwnerFixture.db },
  );
  assert.equal(nonLeaderOwnerSelf.ok, false);
  assert.equal(nonLeaderOwnerSelf.status, 403);
  assert.equal(nonLeaderOwnerSelf.code, 'TEAM_LEADER_REQUIRED');

  const leaderPromoteOwner = await changeTeamMemberRole(
    {
      actorUser: actorLeader,
      teamId: 10,
      targetUserId: 1,
      payload: { teamRole: 'team_leader' },
    },
    { dbOverride: plainOwnerFixture.db },
  );
  assert.equal(leaderPromoteOwner.ok, false);
  assert.equal(leaderPromoteOwner.status, 409);
  assert.equal(leaderPromoteOwner.code, 'TEAM_OWNER_ROLE_PROTECTED');

  // 3. Transaction rollback on injected notifications failure during changeTeamMemberRole
  const rollbackFixture = buildBaselineFixture({
    coLeaderDelegations: [
      {
        id: 81,
        team_membership_id: 23,
        category: 'workload_redistribution',
        status: 'active',
        granted_by: 2,
        granted_at: new Date('2026-12-10T00:00:00.000Z'),
        revoked_by: null,
        revoked_at: null,
        revoke_reason: null,
      },
    ],
    failOnInsertTable: 'notifications',
  });

  await assert.rejects(
    () =>
      changeTeamMemberRole(
        {
          actorUser: actorLeader,
          teamId: 10,
          targetUserId: 3,
          payload: { teamRole: 'team_leader', reason: 'Rollback check' },
        },
        { dbOverride: rollbackFixture.db },
      ),
    /Simulated insert failure on notifications/,
  );

  assert.equal(rollbackFixture.state.team_memberships.find((m) => m.user_id === 3).team_role, 'team_member');
  assert.equal(rollbackFixture.state.co_leader_delegations[0].status, 'active');
  assert.equal(rollbackFixture.state.co_leader_delegation_events.length, 0);
  assert.equal(rollbackFixture.state.team_membership_events.length, 0);
});
