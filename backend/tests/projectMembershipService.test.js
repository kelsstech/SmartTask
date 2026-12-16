const test = require('node:test');
const assert = require('node:assert/strict');

const {
  verifyProjectAccess,
  verifyTeamAccess,
} = require('../src/services/authorizationService');
const {
  addProjectMember,
  changeProjectMemberRole,
  listProjectMembers,
  removeProjectMember,
} = require('../src/services/projectMembershipService');

function cloneRow(row) {
  const copy = { ...row };
  for (const [k, v] of Object.entries(copy)) {
    if (v instanceof Date) {
      copy[k] = new Date(v.getTime());
    }
  }
  return copy;
}

function createFakePhase3BDb({
  users = [],
  teams = [],
  teamMemberships = [],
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
      projects: projects.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      project_memberships:
        projectMemberships.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      project_membership_events:
        projectMembershipEvents.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) +
        1,
      task_assignments:
        taskAssignments.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      task_audit_logs:
        taskAuditLogs.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      notifications:
        notifications.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
    },
  };

  const forUpdateLog = [];
  let lockTail = Promise.resolve();

  function cloneState(src) {
    return Object.fromEntries(
      Object.entries(src).map(([k, v]) =>
        k === 'nextIds' ? [k, { ...v }] : [k, v.map(cloneRow)],
      ),
    );
  }

  function commitState(nextState) {
    for (const [k, v] of Object.entries(nextState)) {
      state[k] = k === 'nextIds' ? { ...v } : v.map(cloneRow);
    }
  }

  function assertInvariants(targetState, tableName) {
    if (tableName === 'project_memberships') {
      const activeMemberKeys = new Set();
      const activeLeaderByProject = new Map();
      const tmById = new Map(
        targetState.team_memberships.map((tm) => [Number(tm.id), tm]),
      );

      for (const pm of targetState.project_memberships) {
        if (pm.status === 'removed' && !pm.removed_at) {
          throw new Error('chk_pm_status_removed_at violated');
        }
        if (pm.status === 'active' && pm.removed_at !== null && pm.removed_at !== undefined) {
          throw new Error('chk_pm_status_removed_at violated (active with removed_at)');
        }
        const tm = tmById.get(Number(pm.team_membership_id));
        if (
          !tm ||
          Number(tm.team_id) !== Number(pm.team_id) ||
          Number(tm.user_id) !== Number(pm.user_id)
        ) {
          throw new Error('fk_pm_team_membership violated');
        }
        if (pm.status === 'active') {
          const memberKey = `${pm.project_id}:${pm.user_id}`;
          if (activeMemberKeys.has(memberKey)) {
            const err = new Error('Duplicate entry for uq_pm_active_member');
            err.code = 'ER_DUP_ENTRY';
            throw err;
          }
          activeMemberKeys.add(memberKey);

          if (pm.project_role === 'project_leader') {
            const count = (activeLeaderByProject.get(Number(pm.project_id)) || 0) + 1;
            activeLeaderByProject.set(Number(pm.project_id), count);
            if (count > 1) {
              const err = new Error('Duplicate entry for uq_pm_active_leader');
              err.code = 'ER_DUP_ENTRY';
              throw err;
            }
          }
        }
      }
    }

    if (tableName === 'task_assignments') {
      const currentByTask = new Map();
      for (const ta of targetState.task_assignments) {
        if (Number(ta.is_current) === 0 && (!ta.unassigned_at || !ta.unassigned_by)) {
          throw new Error('chk_ta_current_unassigned_consistency violated');
        }
        if (Number(ta.is_current) === 1 && (ta.unassigned_at !== null || ta.unassigned_by !== null)) {
          throw new Error('chk_ta_current_unassigned_consistency violated');
        }
        if (Number(ta.is_current) === 1) {
          const c = (currentByTask.get(Number(ta.task_id)) || 0) + 1;
          currentByTask.set(Number(ta.task_id), c);
          if (c > 1) {
            const err = new Error('Duplicate entry for uq_task_current_assignment');
            err.code = 'ER_DUP_ENTRY';
            throw err;
          }
        }
      }
    }

    if (tableName === 'notifications') {
      const keys = new Set();
      for (const n of targetState.notifications) {
        const key = `${n.recipient_user_id}::${n.idempotency_key}`;
        if (keys.has(key)) {
          const err = new Error('Duplicate entry for uq_notifications_recipient_idempotency');
          err.code = 'ER_DUP_ENTRY';
          throw err;
        }
        keys.add(key);
      }
    }
  }

  function buildHandle(targetState, activeForUpdateLog = null, lockCtrl = null) {
    function makeQuery(tableSpec) {
      const trimmedSpec = String(tableSpec).trim();
      const [baseTable] = trimmedSpec.split(/\s+as\s+/i);
      const alias = /\s+as\s+([^\s]+)$/i.exec(trimmedSpec)?.[1] || baseTable;
      const joins = [];
      const predicates = [];
      const orders = [];
      let selectedCols = null;
      let isLockingRead = false;

      function getVal(row, colExpr) {
        if (colExpr in row) return row[colExpr];
        return row[String(colExpr).split('.').pop()];
      }

      function matches(row) {
        return predicates.every((p) => {
          if (p.type === 'eqObj') {
            return Object.entries(p.obj).every(([k, v]) => getVal(row, k) === v);
          }
          if (p.type === 'in') {
            return p.values.includes(getVal(row, p.col));
          }
          if (p.type === 'notCmp') {
            return getVal(row, p.col) !== p.val;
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
            out[asMatch[2]] = getVal(row, asMatch[1].trim());
          } else {
            out[clean.split('.').pop()] = getVal(row, clean);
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
          const mergedRows = [];
          for (const l of rows) {
            for (const r of joinRows) {
              if (readVal(l, r, j.leftCol) === readVal(l, r, j.rightCol)) {
                const merged = { ...l };
                for (const [k, v] of Object.entries(r)) {
                  merged[`${j.alias}.${k}`] = v;
                  if (!(k in merged)) merged[k] = v;
                }
                mergedRows.push(merged);
              }
            }
          }
          rows = mergedRows;
        }

        const filtered = rows.filter(matches);
        for (const ord of orders) {
          filtered.sort((a, b) => {
            const av = getVal(a, ord.col);
            const bv = getVal(b, ord.col);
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
        innerJoin(joinSpec, leftCol, rightCol) {
          const [tbl] = String(joinSpec).trim().split(/\s+as\s+/i);
          const jAlias = /\s+as\s+([^\s]+)$/i.exec(String(joinSpec).trim())?.[1] || tbl;
          joins.push({ tbl, alias: jAlias, leftCol, rightCol });
          return q;
        },
        where(arg1, arg2) {
          if (typeof arg1 === 'object' && arg1 !== null) {
            predicates.push({ type: 'eqObj', obj: arg1 });
          } else if (arguments.length === 2) {
            predicates.push({ type: 'eqObj', obj: { [arg1]: arg2 } });
          }
          return q;
        },
        whereIn(col, values) {
          predicates.push({ type: 'in', col, values: [...values] });
          return q;
        },
        whereNot(col, val) {
          predicates.push({ type: 'notCmp', col, val });
          return q;
        },
        orderBy(col, dir = 'asc') {
          orders.push({ col, dir: String(dir).toLowerCase() });
          return q;
        },
        forUpdate() {
          isLockingRead = true;
          return q;
        },
        async first() {
          if (isLockingRead) {
            if (lockCtrl) {
              await lockCtrl.ensureLockedAndRefresh(targetState);
            }
            if (activeForUpdateLog) {
              activeForUpdateLog.push(baseTable);
            }
          }
          const rows = runRows();
          return rows[0] ? { ...rows[0] } : undefined;
        },
        async insert(payload) {
          if (failOnInsertTable && failOnInsertTable === baseTable) {
            throw new Error(`Simulated insert failure on ${baseTable}`);
          }
          if (lockCtrl) {
            lockCtrl.markWritten();
          }
          const now = new Date();
          const items = Array.isArray(payload) ? payload : [payload];
          const ids = [];
          for (const item of items) {
            const id = (targetState.nextIds[baseTable] =
              (targetState.nextIds[baseTable] || 1) + 1) - 1;
            if (!targetState[baseTable]) targetState[baseTable] = [];
            targetState[baseTable].push({
              ...item,
              id,
              joined_at: item.joined_at ?? now,
              created_at: item.created_at ?? now,
              updated_at: item.updated_at ?? now,
            });
            assertInvariants(targetState, baseTable);
            ids.push(id);
          }
          return ids;
        },
        async update(patch) {
          if (lockCtrl) {
            lockCtrl.markWritten();
          }
          let updated = 0;
          for (const row of targetState[baseTable] || []) {
            if (matches(row)) {
              Object.assign(row, patch);
              updated += 1;
            }
          }
          assertInvariants(targetState, baseTable);
          return updated;
        },
        then(resolve, reject) {
          Promise.resolve()
            .then(async () => {
              if (isLockingRead) {
                if (lockCtrl) {
                  await lockCtrl.ensureLockedAndRefresh(targetState);
                }
                if (activeForUpdateLog) {
                  activeForUpdateLog.push(baseTable);
                }
              }
              return runRows();
            })
            .then(resolve, reject);
        },
      };
      return q;
    }

    const db = (spec) => makeQuery(spec);
    db.fn = { now: () => new Date() };
    db.raw = async () => [[{ threadId: 777 }]];
    db.transaction = async (work) => {
      if (lockCtrl) {
        // Nested savepoint inside an already-locked transaction
        const staged = cloneState(targetState);
        const savepointTrx = buildHandle(staged, forUpdateLog, lockCtrl);
        const result = await work(savepointTrx);
        for (const [k, v] of Object.entries(staged)) {
          targetState[k] = k === 'nextIds' ? { ...v } : v.map(cloneRow);
        }
        return result;
      }

      const staged = cloneState(targetState);
      let hasLock = false;
      let hasWritten = false;
      let releaseLock = null;

      const trxLockCtrl = {
        markWritten() {
          hasWritten = true;
        },
        async ensureLockedAndRefresh(currentStaged) {
          if (hasLock) {
            return;
          }
          let resolvePrev;
          const prevTail = lockTail;
          lockTail = new Promise((res) => {
            resolvePrev = res;
          });
          await prevTail;
          hasLock = true;
          releaseLock = resolvePrev;
          if (!hasWritten) {
            // Mirror InnoDB FOR UPDATE current read after acquiring row lock
            const fresh = cloneState(state);
            for (const [k, v] of Object.entries(fresh)) {
              currentStaged[k] = k === 'nextIds' ? { ...v } : v.map(cloneRow);
            }
          }
        },
      };

      const trx = buildHandle(staged, forUpdateLog, trxLockCtrl);
      try {
        const result = await work(trx);
        commitState(staged);
        return result;
      } finally {
        if (releaseLock) {
          releaseLock();
        }
      }
    };
    return db;
  }

  return {
    db: buildHandle(state, forUpdateLog),
    state,
    forUpdateLog,
  };
}

function buildBaselineFixture(overrides = {}) {
  return createFakePhase3BDb({
    users: [
      { id: 1, username: 'owner', display_name: 'Owner', account_status: 'active' },
      { id: 2, username: 'leader', display_name: 'Team Leader', account_status: 'active' },
      { id: 3, username: 'alice', display_name: 'Alice Lead', account_status: 'active' },
      { id: 4, username: 'bob', display_name: 'Bob Member', account_status: 'active' },
      { id: 5, username: 'carol', display_name: 'Carol TeamPeer', account_status: 'active' },
      { id: 6, username: 'outsider', display_name: 'Outsider', account_status: 'active' },
      { id: 7, username: 'removed_tm', display_name: 'Removed TM', account_status: 'active' },
      { id: 9, username: 'sysadmin', display_name: 'Sys Admin', account_status: 'active' },
    ],
    teams: [
      { id: 10, name: 'Engineering', slug: 'eng', owner_user_id: 1, timezone: 'UTC', status: 'active' },
      { id: 11, name: 'Archived Team', slug: 'arch-team', owner_user_id: 1, timezone: 'UTC', status: 'archived' },
    ],
    teamMemberships: [
      { id: 21, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active' },
      { id: 22, team_id: 10, user_id: 2, team_role: 'team_leader', status: 'active' },
      { id: 23, team_id: 10, user_id: 3, team_role: 'team_member', status: 'active' },
      { id: 24, team_id: 10, user_id: 4, team_role: 'team_member', status: 'active' },
      { id: 25, team_id: 10, user_id: 5, team_role: 'team_member', status: 'active' },
      { id: 26, team_id: 10, user_id: 7, team_role: 'team_member', status: 'removed' },
      { id: 27, team_id: 11, user_id: 2, team_role: 'team_leader', status: 'active' },
    ],
    projects: [
      { id: 101, team_id: 10, name: 'Core API', status: 'active' },
      { id: 102, team_id: 10, name: 'Unled Project', status: 'active' },
      { id: 103, team_id: 10, name: 'Archived Project', status: 'archived' },
      { id: 104, team_id: 11, name: 'Archived Team Proj', status: 'active' },
    ],
    projectMemberships: [
      { id: 201, project_id: 101, team_id: 10, team_membership_id: 23, user_id: 3, project_role: 'project_leader', status: 'active', removed_at: null, joined_at: new Date('2026-12-10T00:00:00.000Z') },
      { id: 202, project_id: 101, team_id: 10, team_membership_id: 24, user_id: 4, project_role: 'project_member', status: 'active', removed_at: null, joined_at: new Date('2026-12-11T00:00:00.000Z') },
      // Archived project membership
      { id: 203, project_id: 103, team_id: 10, team_membership_id: 23, user_id: 3, project_role: 'project_leader', status: 'active', removed_at: null, joined_at: new Date('2026-12-01T00:00:00.000Z') },
    ],
    ...overrides,
  });
}

const actorOwner = { id: 1, accountRole: 'standard_user', accountStatus: 'active' };
const actorLeader = { id: 2, accountRole: 'standard_user', accountStatus: 'active' };
const actorAlice = { id: 3, accountRole: 'standard_user', accountStatus: 'active' };
const actorBob = { id: 4, accountRole: 'standard_user', accountStatus: 'active' };
const actorCarol = { id: 5, accountRole: 'standard_user', accountStatus: 'active' };
const actorOutsider = { id: 6, accountRole: 'standard_user', accountStatus: 'active' };
const actorAdmin = { id: 9, accountRole: 'system_admin', accountStatus: 'active' };

test('listProjectMembers enforces authorization matrix, orders project_leader first, and excludes inactive memberships', async () => {
  const { db } = buildBaselineFixture();

  const aliceList = await listProjectMembers(
    { actorUser: actorAlice, projectId: 101 },
    { dbOverride: db },
  );
  assert.equal(aliceList.ok, true);
  assert.deepEqual(
    aliceList.members.map((m) => [m.userId, m.projectRole]),
    [
      [3, 'project_leader'],
      [4, 'project_member'],
    ],
  );

  // Team Leader can list even without project membership
  const leaderList = await listProjectMembers(
    { actorUser: actorLeader, projectId: 102 },
    { dbOverride: db },
  );
  assert.equal(leaderList.ok, true);
  assert.deepEqual(leaderList.members, []);

  // Team Owner not in project, outsider, and System Admin denied (403 FORBIDDEN)
  for (const deniedActor of [actorOwner, actorCarol, actorOutsider, actorAdmin]) {
    const res = await listProjectMembers(
      { actorUser: deniedActor, projectId: 101 },
      { dbOverride: db },
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 403);
    assert.equal(res.code, 'FORBIDDEN');
  }
});

test('addProjectMember enforces Project Leader vs Team Leader roles, parent-team checks, duplicate blocks, re-addition history, and archived rejection', async () => {
  const { db, state, forUpdateLog } = buildBaselineFixture({
    projectMemberships: [
      { id: 201, project_id: 101, team_id: 10, team_membership_id: 23, user_id: 3, project_role: 'project_leader', status: 'active', removed_at: null, joined_at: new Date('2026-12-10T00:00:00.000Z') },
      { id: 202, project_id: 101, team_id: 10, team_membership_id: 24, user_id: 4, project_role: 'project_member', status: 'active', removed_at: null, joined_at: new Date('2026-12-11T00:00:00.000Z') },
      // Carol (user 5) was previously removed from project 101
      { id: 209, project_id: 101, team_id: 10, team_membership_id: 25, user_id: 5, project_role: 'project_member', status: 'removed', removed_at: new Date('2026-12-05T00:00:00.000Z'), joined_at: new Date('2026-12-01T00:00:00.000Z') },
    ],
  });

  // Regular project_member (Bob) cannot add members
  const bobDenied = await addProjectMember(
    { actorUser: actorBob, projectId: 101, payload: { userId: 1 } },
    { dbOverride: db },
  );
  assert.equal(bobDenied.status, 403);
  assert.equal(bobDenied.code, 'PROJECT_LEADER_REQUIRED');

  // Team Owner not in project cannot add members
  const ownerDenied = await addProjectMember(
    { actorUser: actorOwner, projectId: 101, payload: { userId: 5 } },
    { dbOverride: db },
  );
  assert.equal(ownerDenied.status, 403);
  assert.equal(ownerDenied.code, 'FORBIDDEN');

  // Project Leader Alice CANNOT add as project_leader
  const aliceLeaderRoleDenied = await addProjectMember(
    {
      actorUser: actorAlice,
      projectId: 101,
      payload: { userId: 5, projectRole: 'project_leader' },
    },
    { dbOverride: db },
  );
  assert.equal(aliceLeaderRoleDenied.status, 403);
  assert.equal(aliceLeaderRoleDenied.code, 'TEAM_LEADER_REQUIRED');

  // Outsider or removed team member cannot join project
  for (const badUserId of [6, 7]) {
    const nonTeamRes = await addProjectMember(
      { actorUser: actorAlice, projectId: 101, payload: { userId: badUserId } },
      { dbOverride: db },
    );
    assert.equal(nonTeamRes.status, 409);
    assert.equal(nonTeamRes.code, 'TEAM_MEMBERSHIP_REQUIRED');
  }

  // Duplicate active membership rejected
  const dupRes = await addProjectMember(
    { actorUser: actorAlice, projectId: 101, payload: { userId: 4 } },
    { dbOverride: db },
  );
  assert.equal(dupRes.status, 409);
  assert.equal(dupRes.code, 'ALREADY_PROJECT_MEMBER');

  // Project Leader Alice re-adds Carol (user 5) as project_member -> new row + 'readded' event while keeping historical row 209!
  const readdRes = await addProjectMember(
    {
      actorUser: actorAlice,
      projectId: 101,
      payload: { userId: 5, reason: 'Returning contributor' },
    },
    { dbOverride: db },
  );
  assert.equal(readdRes.ok, true);
  assert.equal(readdRes.status, 201);
  assert.equal(readdRes.readded, true);
  assert.equal(readdRes.membership.projectRole, 'project_member');
  assert.equal(state.project_memberships.find((m) => m.id === 209).status, 'removed');
  const readdEvt = state.project_membership_events.find(
    (e) => e.user_id === 5 && e.event_type === 'readded',
  );
  assert.ok(readdEvt);
  assert.equal(readdEvt.previous_status, 'removed');
  assert.equal(readdEvt.new_status, 'active');

  // Team Leader cannot add second project_leader when Alice is active leader on 101
  const conflictLeaderAdd = await addProjectMember(
    {
      actorUser: actorLeader,
      projectId: 101,
      payload: { userId: 1, projectRole: 'project_leader' },
    },
    { dbOverride: db },
  );
  assert.equal(conflictLeaderAdd.status, 409);
  assert.equal(conflictLeaderAdd.code, 'PROJECT_LEADER_ALREADY_EXISTS');

  // Team Leader CAN add active team member directly as project_leader on unled project 102
  forUpdateLog.length = 0;
  const addLeaderRes = await addProjectMember(
    {
      actorUser: actorLeader,
      projectId: 102,
      payload: { userId: 3, projectRole: 'project_leader' },
    },
    { dbOverride: db },
  );
  assert.equal(addLeaderRes.ok, true);
  assert.equal(addLeaderRes.status, 201);
  assert.equal(addLeaderRes.readded, false);
  assert.equal(addLeaderRes.membership.isProjectLeader, true);
  assert.deepEqual(forUpdateLog, [
    'teams',
    'team_memberships',
    'projects',
    'project_memberships',
  ]);

  // Archived project / archived team mutations rejected (409)
  const archivedProjRes = await addProjectMember(
    { actorUser: actorLeader, projectId: 103, payload: { userId: 4 } },
    { dbOverride: db },
  );
  assert.equal(archivedProjRes.status, 409);
  assert.equal(archivedProjRes.code, 'PROJECT_ARCHIVED');

  const archivedTeamRes = await addProjectMember(
    { actorUser: actorLeader, projectId: 104, payload: { userId: 2 } },
    { dbOverride: db },
  );
  assert.equal(archivedTeamRes.status, 409);
  assert.equal(archivedTeamRes.code, 'TEAM_ARCHIVED');
});

test('changeProjectMemberRole restricts to Team Leader, replaces incumbent leader in uq_pm_active_leader-safe order, and allows unled demotion', async () => {
  const { db, state } = buildBaselineFixture();

  // Project Leader Alice, Team Owner, and System Admin cannot change roles
  const aliceDenied = await changeProjectMemberRole(
    {
      actorUser: actorAlice,
      projectId: 101,
      targetUserId: 4,
      payload: { projectRole: 'project_leader' },
    },
    { dbOverride: db },
  );
  assert.equal(aliceDenied.status, 403);
  assert.equal(aliceDenied.code, 'TEAM_LEADER_REQUIRED');

  const ownerDenied = await changeProjectMemberRole(
    {
      actorUser: actorOwner,
      projectId: 101,
      targetUserId: 4,
      payload: { projectRole: 'project_leader' },
    },
    { dbOverride: db },
  );
  assert.equal(ownerDenied.status, 403);
  assert.equal(ownerDenied.code, 'TEAM_LEADER_REQUIRED');

  const adminDenied = await changeProjectMemberRole(
    {
      actorUser: actorAdmin,
      projectId: 101,
      targetUserId: 4,
      payload: { projectRole: 'project_leader' },
    },
    { dbOverride: db },
  );
  assert.equal(adminDenied.status, 403);
  assert.equal(adminDenied.code, 'FORBIDDEN');

  // Same-role no-op
  const noopRes = await changeProjectMemberRole(
    {
      actorUser: actorLeader,
      projectId: 101,
      targetUserId: 4,
      payload: { projectRole: 'project_member' },
    },
    { dbOverride: db },
  );
  assert.equal(noopRes.ok, true);
  assert.equal(noopRes.changed, false);
  assert.equal(state.project_membership_events.length, 0);

  // Team Leader promotes Bob (4) -> atomically demotes Alice (3) FIRST without uq_pm_active_leader violation
  const replaceRes = await changeProjectMemberRole(
    {
      actorUser: actorLeader,
      projectId: 101,
      targetUserId: 4,
      payload: { projectRole: 'project_leader', reason: 'Rotation' },
    },
    { dbOverride: db },
  );
  assert.equal(replaceRes.ok, true);
  assert.equal(replaceRes.changed, true);
  assert.equal(replaceRes.replacedLeaderUserId, 3);
  assert.equal(replaceRes.membership.projectRole, 'project_leader');
  assert.equal(
    state.project_memberships.find((m) => m.id === 201).project_role,
    'project_member',
  );
  assert.equal(
    state.project_memberships.find((m) => m.id === 202).project_role,
    'project_leader',
  );
  assert.equal(state.project_membership_events.length, 2);

  // Team Leader demotes Bob (4) -> leaves project 101 cleanly with zero active Project Leaders
  const demoteRes = await changeProjectMemberRole(
    {
      actorUser: actorLeader,
      projectId: 101,
      targetUserId: 4,
      payload: { projectRole: 'project_member', reason: 'Temporary pause' },
    },
    { dbOverride: db },
  );
  assert.equal(demoteRes.ok, true);
  assert.equal(demoteRes.changed, true);
  assert.equal(
    state.project_memberships.filter(
      (m) => m.project_id === 101 && m.status === 'active' && m.project_role === 'project_leader',
    ).length,
    0,
  );
});

test('removeProjectMember enforces Workflow A handovers, cancels pending project requests with audit, preserves parent team membership, verifies lock order and immediate revocation', async () => {
  const { db, state, forUpdateLog } = buildBaselineFixture({
    tasks: [
      { id: 301, scope_type: 'project', team_id: 10, project_id: 101, title: 'Open Proj Task', workflow_status: 'in_progress', is_archived: 0 },
      { id: 302, scope_type: 'project', team_id: 10, project_id: 101, title: 'Done Proj Task', workflow_status: 'completed', is_archived: 0 },
      { id: 303, scope_type: 'team', team_id: 10, project_id: null, title: 'Team Task', workflow_status: 'in_progress', is_archived: 0 },
    ],
    taskAssignments: [
      { id: 401, task_id: 301, task_scope_type: 'project', assignee_user_id: 3, assigned_by: 2, is_current: 1, unassigned_at: null, unassigned_by: null },
      { id: 402, task_id: 302, task_scope_type: 'project', assignee_user_id: 3, assigned_by: 2, is_current: 1, unassigned_at: null, unassigned_by: null },
      { id: 403, task_id: 303, task_scope_type: 'team', assignee_user_id: 3, assigned_by: 2, is_current: 1, unassigned_at: null, unassigned_by: null },
    ],
    taskRequests: [
      // Pending project request by Alice on 101 -> cancelled
      { id: 501, scope_type: 'project', team_id: 10, project_id: 101, task_id: 301, request_type: 'task_reassignment', requester_id: 3, status: 'pending', resolved_at: null },
      // Pending team request by Alice -> untouched
      { id: 502, scope_type: 'team', team_id: 10, project_id: null, task_id: 303, request_type: 'task_details_change', requester_id: 3, status: 'pending', resolved_at: null },
      // Pending project request by Bob -> untouched
      { id: 503, scope_type: 'project', team_id: 10, project_id: 101, task_id: 301, request_type: 'task_details_change', requester_id: 4, status: 'pending', resolved_at: null },
    ],
  });

  // Project Leader Alice cannot remove Bob
  const aliceRemoveDenied = await removeProjectMember(
    { actorUser: actorAlice, projectId: 101, targetUserId: 4, payload: {} },
    { dbOverride: db },
  );
  assert.equal(aliceRemoveDenied.status, 403);
  assert.equal(aliceRemoveDenied.code, 'TEAM_LEADER_REQUIRED');

  // Removing Project Leader Alice without replacement -> 409 PROJECT_LEADER_REPLACEMENT_REQUIRED
  const missingLeaderRepl = await removeProjectMember(
    {
      actorUser: actorLeader,
      projectId: 101,
      targetUserId: 3,
      payload: { taskHandovers: { '301': 4 } },
    },
    { dbOverride: db },
  );
  assert.equal(missingLeaderRepl.status, 409);
  assert.equal(missingLeaderRepl.code, 'PROJECT_LEADER_REPLACEMENT_REQUIRED');

  // Replacement leader not in project (Carol = 5) -> 409 INELIGIBLE_PROJECT_LEADER_REPLACEMENT
  const ineligibleLeaderRepl = await removeProjectMember(
    {
      actorUser: actorLeader,
      projectId: 101,
      targetUserId: 3,
      payload: { replacementLeaderUserId: 5, taskHandovers: { '301': 4 } },
    },
    { dbOverride: db },
  );
  assert.equal(ineligibleLeaderRepl.status, 409);
  assert.equal(ineligibleLeaderRepl.code, 'INELIGIBLE_PROJECT_LEADER_REPLACEMENT');

  // Missing task handover -> 409 TASK_HANDOVER_REQUIRED
  const missingTaskHandover = await removeProjectMember(
    {
      actorUser: actorLeader,
      projectId: 101,
      targetUserId: 3,
      payload: { replacementLeaderUserId: 4 },
    },
    { dbOverride: db },
  );
  assert.equal(missingTaskHandover.status, 409);
  assert.equal(missingTaskHandover.code, 'TASK_HANDOVER_REQUIRED');

  // Handover target not in project (Carol = 5) -> 409 INELIGIBLE_TASK_REPLACEMENT
  const ineligibleTaskHandover = await removeProjectMember(
    {
      actorUser: actorLeader,
      projectId: 101,
      targetUserId: 3,
      payload: { replacementLeaderUserId: 4, taskHandovers: { '301': 5 } },
    },
    { dbOverride: db },
  );
  assert.equal(ineligibleTaskHandover.status, 409);
  assert.equal(ineligibleTaskHandover.code, 'INELIGIBLE_TASK_REPLACEMENT');

  // Unexpected task mapping (completed task 302) -> 422 VALIDATION_ERROR
  const unexpectedTaskMapping = await removeProjectMember(
    {
      actorUser: actorLeader,
      projectId: 101,
      targetUserId: 3,
      payload: {
        replacementLeaderUserId: 4,
        taskHandovers: { '301': 4, '302': 4 },
      },
    },
    { dbOverride: db },
  );
  assert.equal(unexpectedTaskMapping.status, 422);
  assert.equal(unexpectedTaskMapping.code, 'VALIDATION_ERROR');

  // Happy-path Workflow A removal of Alice with Bob (4) as replacement leader + task assignee
  forUpdateLog.length = 0;
  const removed = await removeProjectMember(
    {
      actorUser: actorLeader,
      projectId: 101,
      targetUserId: 3,
      payload: {
        reason: 'Reassigned to another squad',
        replacementLeaderUserId: 4,
        taskHandovers: { '301': 4 },
      },
    },
    { dbOverride: db },
  );
  assert.equal(removed.ok, true);
  assert.equal(removed.status, 200);
  assert.equal(removed.removedUserId, 3);
  assert.equal(removed.replacedLeaderUserId, 4);
  assert.deepEqual(removed.reassignedTaskIds, [301]);
  assert.deepEqual(removed.cancelledRequestIds, [501]);

  // Verify uq_pm_active_leader-safe result & events
  assert.equal(state.project_memberships.find((m) => m.id === 201).status, 'removed');
  assert.equal(
    state.project_memberships.find((m) => m.id === 202).project_role,
    'project_leader',
  );

  // Verify parent team membership is preserved!
  assert.equal(
    state.team_memberships.find((m) => m.user_id === 3 && m.team_id === 10).status,
    'active',
  );

  // Verify task 301 reassigned, team task 303 untouched
  assert.equal(state.task_assignments.find((a) => a.id === 401).is_current, 0);
  assert.ok(
    state.task_assignments.some(
      (a) => a.task_id === 301 && a.assignee_user_id === 4 && a.is_current === 1,
    ),
  );
  assert.equal(state.task_assignments.find((a) => a.id === 403).is_current, 1);

  // Verify only request 501 cancelled + audit log, 0 approval_decisions
  assert.equal(state.task_requests.find((r) => r.id === 501).status, 'cancelled');
  assert.equal(state.task_requests.find((r) => r.id === 502).status, 'pending');
  assert.equal(state.task_requests.find((r) => r.id === 503).status, 'pending');
  assert.equal(state.approval_decisions.length, 0);
  assert.ok(
    state.task_audit_logs.some(
      (log) =>
        log.task_request_id === 501 &&
        log.action_type === 'request_cancelled_project_member_removed',
    ),
  );

  // Verify canonical lock order
  assert.deepEqual(forUpdateLog, [
    'teams',
    'team_memberships',
    'projects',
    'project_memberships',
    'tasks',
    'task_assignments',
    'task_requests',
  ]);

  // Immediate project access denial for Alice, while team access remains allowed
  const projectAccessAfter = await verifyProjectAccess(db, {
    actorUser: actorAlice,
    projectId: 101,
  });
  assert.equal(projectAccessAfter.ok, false);
  assert.equal(projectAccessAfter.status, 403);

  const teamAccessAfter = await verifyTeamAccess(db, {
    actorUser: actorAlice,
    teamId: 10,
  });
  assert.equal(teamAccessAfter.ok, true);

  // Removing sole remaining Project Leader/member (Bob = 4) while incomplete Task 301 is assigned must fail
  const blockedSoleRemove = await removeProjectMember(
    {
      actorUser: actorLeader,
      projectId: 101,
      targetUserId: 4,
      payload: { reason: 'Project wrapping up' },
    },
    { dbOverride: db },
  );
  assert.equal(blockedSoleRemove.ok, false);
  assert.equal(blockedSoleRemove.status, 409);
  assert.equal(blockedSoleRemove.code, 'TASK_HANDOVER_REQUIRED');

  // Mark Task 301 completed so Bob has no incomplete assigned project tasks
  const task301 = state.tasks.find((t) => t.id === 301);
  task301.workflow_status = 'completed';
  task301.progress_percent = 100;

  // Now removing sole remaining Project Leader/member (Bob = 4) without replacement succeeds cleanly
  const soleRemove = await removeProjectMember(
    {
      actorUser: actorLeader,
      projectId: 101,
      targetUserId: 4,
      payload: { reason: 'Project wrapping up' },
    },
    { dbOverride: db },
  );
  assert.equal(soleRemove.ok, true);
  assert.equal(soleRemove.status, 200);
  assert.equal(soleRemove.replacedLeaderUserId, null);
  assert.equal(
    state.project_memberships.filter(
      (m) => m.project_id === 101 && m.status === 'active',
    ).length,
    0,
  );
});

test('removeProjectMember rolls back all handovers, cancellations, and membership writes on mid-transaction failure', async () => {
  const { db, state } = buildBaselineFixture({
    tasks: [
      { id: 301, scope_type: 'project', team_id: 10, project_id: 101, title: 'T1', workflow_status: 'in_progress', is_archived: 0 },
    ],
    taskAssignments: [
      { id: 401, task_id: 301, task_scope_type: 'project', assignee_user_id: 3, assigned_by: 2, is_current: 1, unassigned_at: null, unassigned_by: null },
    ],
    taskRequests: [
      { id: 501, scope_type: 'project', team_id: 10, project_id: 101, task_id: 301, request_type: 'task_reassignment', requester_id: 3, status: 'pending', resolved_at: null },
    ],
    failOnInsertTable: 'notifications',
  });

  await assert.rejects(() =>
    removeProjectMember(
      {
        actorUser: actorLeader,
        projectId: 101,
        targetUserId: 3,
        payload: {
          replacementLeaderUserId: 4,
          taskHandovers: { '301': 4 },
        },
      },
      { dbOverride: db },
    ),
  );

  assert.equal(state.project_memberships.find((m) => m.id === 201).status, 'active');
  assert.equal(state.project_memberships.find((m) => m.id === 201).project_role, 'project_leader');
  assert.equal(state.project_memberships.find((m) => m.id === 202).project_role, 'project_member');
  assert.equal(state.task_assignments.filter((a) => a.task_id === 301).length, 1);
  assert.equal(state.task_assignments[0].is_current, 1);
  assert.equal(state.task_requests[0].status, 'pending');
  assert.equal(state.task_audit_logs.length, 0);
  assert.equal(state.project_membership_events.length, 0);
});

test('removeProjectMember ignores archived and cross-project tasks while rejecting unexpected handovers and invalid inputs', async () => {
  const { db, state } = buildBaselineFixture({
    projectMemberships: [
      { id: 201, project_id: 101, team_id: 10, team_membership_id: 23, user_id: 3, project_role: 'project_leader', status: 'active', removed_at: null, joined_at: new Date('2026-12-10T00:00:00.000Z') },
      { id: 202, project_id: 101, team_id: 10, team_membership_id: 24, user_id: 4, project_role: 'project_member', status: 'active', removed_at: null, joined_at: new Date('2026-12-11T00:00:00.000Z') },
      { id: 204, project_id: 102, team_id: 10, team_membership_id: 23, user_id: 3, project_role: 'project_member', status: 'active', removed_at: null, joined_at: new Date('2026-12-11T00:00:00.000Z') },
    ],
    tasks: [
      // Archived project 101 task assigned to Alice -> must NOT require handover or change
      { id: 310, scope_type: 'project', team_id: 10, project_id: 101, title: 'Archived Proj Task', workflow_status: 'in_progress', is_archived: 1 },
      // Open task on another project (102) assigned to Alice -> must NOT leak into project 101 removal
      { id: 311, scope_type: 'project', team_id: 10, project_id: 102, title: 'Other Project Task', workflow_status: 'in_progress', is_archived: 0 },
    ],
    taskAssignments: [
      { id: 410, task_id: 310, task_scope_type: 'project', assignee_user_id: 3, assigned_by: 2, is_current: 1, unassigned_at: null, unassigned_by: null },
      { id: 411, task_id: 311, task_scope_type: 'project', assignee_user_id: 3, assigned_by: 2, is_current: 1, unassigned_at: null, unassigned_by: null },
    ],
  });

  // Malformed projectId / userId / payloads rejected fail-closed
  assert.equal((await addProjectMember({ actorUser: actorLeader, projectId: 'abc', payload: { userId: 5 } }, { dbOverride: db })).status, 400);
  assert.equal((await addProjectMember({ actorUser: actorLeader, projectId: 101, payload: { userId: 5, reason: 'x'.repeat(501) } }, { dbOverride: db })).status, 422);
  assert.equal((await changeProjectMemberRole({ actorUser: actorLeader, projectId: 101, targetUserId: 999, payload: { projectRole: 'project_member' } }, { dbOverride: db })).status, 404);
  assert.equal((await removeProjectMember({ actorUser: actorLeader, projectId: 101, targetUserId: 4, payload: { replacementLeaderUserId: 3 } }, { dbOverride: db })).status, 422);
  assert.equal((await removeProjectMember({ actorUser: actorLeader, projectId: 101, targetUserId: 3, payload: { replacementLeaderUserId: 4, taskHandovers: { '310': 4 } } }, { dbOverride: db })).status, 422);
  assert.equal((await removeProjectMember({ actorUser: actorLeader, projectId: 101, targetUserId: 3, payload: { replacementLeaderUserId: 4, taskHandovers: { '311': 4 } } }, { dbOverride: db })).status, 422);

  // Removing Alice from project 101 requires only replacementLeaderUserId (no taskHandovers for archived 310 or cross-project 311)
  const res = await removeProjectMember(
    {
      actorUser: actorLeader,
      projectId: 101,
      targetUserId: 3,
      payload: { replacementLeaderUserId: 4 },
    },
    { dbOverride: db },
  );
  assert.equal(res.ok, true);
  assert.deepEqual(res.reassignedTaskIds, []);
  assert.equal(state.task_assignments.find((a) => a.id === 410).is_current, 1);
  assert.equal(Number(state.task_assignments.find((a) => a.id === 410).assignee_user_id), 3);
  assert.equal(state.task_assignments.find((a) => a.id === 411).is_current, 1);
  assert.equal(Number(state.task_assignments.find((a) => a.id === 411).assignee_user_id), 3);
  assert.equal(state.project_memberships.find((m) => m.id === 204).status, 'active');
});

test('archived project/team reject listProjectMembers, changeProjectMemberRole, and removeProjectMember; concurrent leader adds uphold uq_pm_active_leader', async () => {
  const { db, state } = buildBaselineFixture();

  assert.equal((await listProjectMembers({ actorUser: actorLeader, projectId: 103 }, { dbOverride: db })).code, 'PROJECT_ARCHIVED');
  assert.equal((await listProjectMembers({ actorUser: actorLeader, projectId: 104 }, { dbOverride: db })).code, 'TEAM_ARCHIVED');
  assert.equal((await changeProjectMemberRole({ actorUser: actorLeader, projectId: 103, targetUserId: 3, payload: { projectRole: 'project_member' } }, { dbOverride: db })).code, 'PROJECT_ARCHIVED');
  assert.equal((await changeProjectMemberRole({ actorUser: actorLeader, projectId: 104, targetUserId: 3, payload: { projectRole: 'project_member' } }, { dbOverride: db })).code, 'TEAM_ARCHIVED');
  assert.equal((await removeProjectMember({ actorUser: actorLeader, projectId: 103, targetUserId: 3, payload: {} }, { dbOverride: db })).code, 'PROJECT_ARCHIVED');
  assert.equal((await removeProjectMember({ actorUser: actorLeader, projectId: 104, targetUserId: 3, payload: {} }, { dbOverride: db })).code, 'TEAM_ARCHIVED');

  // Serialized/concurrent addProjectMember as project_leader on unled project 102 cannot create two active leaders
  const [r1, r2] = await Promise.all([
    addProjectMember({ actorUser: actorLeader, projectId: 102, payload: { userId: 3, projectRole: 'project_leader' } }, { dbOverride: db }),
    addProjectMember({ actorUser: actorLeader, projectId: 102, payload: { userId: 4, projectRole: 'project_leader' } }, { dbOverride: db }),
  ]);
  const results = [r1, r2];
  assert.equal(results.filter((r) => r.ok === true).length, 1);
  assert.equal(results.filter((r) => r.ok === false && r.code === 'PROJECT_LEADER_ALREADY_EXISTS').length, 1);

  const activeLeadersOn102 = state.project_memberships.filter(
    (m) => m.project_id === 102 && m.status === 'active' && m.project_role === 'project_leader',
  );
  assert.equal(activeLeadersOn102.length, 1);

  // Concurrent duplicate member additions for the same user (user 5) allow only one active membership
  const [dupA, dupB] = await Promise.all([
    addProjectMember({ actorUser: actorLeader, projectId: 102, payload: { userId: 5, projectRole: 'project_member' } }, { dbOverride: db }),
    addProjectMember({ actorUser: actorLeader, projectId: 102, payload: { userId: 5, projectRole: 'project_member' } }, { dbOverride: db }),
  ]);
  const dupResults = [dupA, dupB];
  assert.equal(dupResults.filter((r) => r.ok === true).length, 1);
  assert.equal(dupResults.filter((r) => r.ok === false && r.code === 'ALREADY_PROJECT_MEMBER').length, 1);
  assert.equal(
    state.project_memberships.filter(
      (m) => m.project_id === 102 && m.user_id === 5 && m.status === 'active',
    ).length,
    1,
  );
});
