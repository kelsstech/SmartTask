const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const { cookiePreParserMiddleware } = require('../src/middleware/cookiePreParserMiddleware');
const { createRequireAuth } = require('../src/middleware/authMiddleware');
const { createRequireCsrf } = require('../src/middleware/csrfMiddleware');
const { buildSessionSubject, issueCsrfToken } = require('../src/services/csrfService');
const { createTeamController } = require('../src/controllers/teamController');
const { createTeamRouter } = require('../src/routes/teamRoutes');
const {
  createTeam,
  getTeamDetails,
  listTeamMembers,
  listTeams,
} = require('../src/services/teamService');
const {
  appointInitialTeamLeader,
  issueTeamInvitation,
  listTeamInvitations,
  revokeTeamInvitation,
} = require('../src/services/teamInvitationService');
const {
  changeTeamMemberRole,
  leaveTeam,
  removeTeamMember,
} = require('../src/services/teamMembershipService');
const { createSoloTaskController } = require('../src/controllers/soloTaskController');
const { createSoloTaskRouter } = require('../src/routes/soloTaskRoutes');
const { listSoloTasks } = require('../src/services/soloTaskService');

const TEST_ORIGIN = 'http://localhost:5173';
const TEST_SECURITY_CONFIG = Object.freeze({
  csrfHmacKeys: Object.freeze({
    1: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  }),
  csrfActiveKeyVersion: '1',
  anonCsrfTtlSeconds: 3600,
  sessionCsrfTtlSeconds: 3600,
  pendingSignupTtlMs: 600_000,
});

function cloneRow(row) {
  const copy = { ...row };
  for (const [k, v] of Object.entries(copy)) {
    if (v instanceof Date) {
      copy[k] = new Date(v.getTime());
    }
  }
  return copy;
}

function createRouteTestDb() {
  const state = {
    users: [
      { id: 1, username: 'owner', display_name: 'Team Owner', timezone: 'UTC', account_status: 'active' },
      { id: 2, username: 'leader', display_name: 'Team Leader', timezone: 'UTC', account_status: 'active' },
      { id: 3, username: 'alice', display_name: 'Alice', timezone: 'UTC', account_status: 'active' },
      { id: 4, username: 'bob', display_name: 'Bob', timezone: 'UTC', account_status: 'active' },
      { id: 9, username: 'sysadmin', display_name: 'Sys Admin', timezone: 'UTC', account_status: 'active' },
    ],
    solo_workspaces: [{ id: 100, owner_user_id: 1, name: 'Personal', timezone: 'UTC' }],
    tasks: [
      {
        id: 500,
        scope_type: 'solo',
        solo_workspace_id: 100,
        team_id: null,
        project_id: null,
        title: 'Solo Task',
        description: null,
        priority: 'medium',
        workflow_status: 'pending',
        progress_percent: 0,
        due_date: null,
        created_by: 1,
        is_archived: 0,
        archived_at: null,
        completed_at: null,
        completed_by: null,
      },
      {
        id: 301,
        scope_type: 'team',
        solo_workspace_id: null,
        team_id: 10,
        project_id: null,
        title: 'Team Handover Task',
        description: null,
        priority: 'high',
        workflow_status: 'in_progress',
        progress_percent: 25,
        due_date: null,
        created_by: 2,
        is_archived: 0,
        archived_at: null,
      },
    ],
    task_assignments: [
      {
        id: 401,
        task_id: 301,
        assignee_user_id: 3,
        assigned_by: 2,
        is_current: 1,
        unassigned_at: null,
      },
    ],
    task_requests: [
      {
        id: 601,
        scope_type: 'team',
        team_id: 10,
        project_id: null,
        task_id: 301,
        request_type: 'task_details_change',
        requester_id: 3,
        status: 'pending',
        payload_json: '{}',
        resolved_at: null,
      },
    ],
    task_audit_logs: [],
    task_completion_events: [],
    task_reopen_events: [],
    teams: [
      {
        id: 10,
        name: 'Team Alpha',
        slug: 'team-alpha',
        owner_user_id: 1,
        timezone: 'UTC',
        status: 'active',
        created_by: 1,
        archived_at: null,
      },
    ],
    team_memberships: [
      { id: 21, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active', added_by: 1, removed_at: null },
      { id: 22, team_id: 10, user_id: 2, team_role: 'team_leader', status: 'active', added_by: 1, removed_at: null },
      { id: 23, team_id: 10, user_id: 3, team_role: 'team_member', status: 'active', added_by: 2, removed_at: null },
      { id: 24, team_id: 10, user_id: 4, team_role: 'team_member', status: 'active', added_by: 2, removed_at: null },
    ],
    team_membership_events: [],
    co_leader_delegations: [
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
    co_leader_delegation_events: [],
    projects: [],
    project_memberships: [],
    project_membership_events: [],
    notifications: [],
    nextIds: {
      teams: 11,
      team_memberships: 25,
      team_membership_events: 1,
      co_leader_delegations: 72,
      co_leader_delegation_events: 1,
      projects: 1,
      project_memberships: 1,
      project_membership_events: 1,
      task_assignments: 402,
      task_audit_logs: 1,
      notifications: 1,
    },
  };

  function buildHandle(targetState) {
    function makeQuery(tableSpec) {
      const trimmedSpec = String(tableSpec).trim();
      const [baseTable] = trimmedSpec.split(/\s+as\s+/i);
      const alias = /\s+as\s+([^\s]+)$/i.exec(trimmedSpec)?.[1] || baseTable;
      const joins = [];
      const predicates = [];
      const orders = [];

      function getVal(row, col) {
        if (col in row) return row[col];
        return row[String(col).split('.').pop()];
      }

      function matches(row) {
        return predicates.every((p) => {
          if (p.type === 'eqObj') {
            return Object.entries(p.obj).every(([k, v]) => getVal(row, k) === v);
          }
          if (p.type === 'cmp') {
            const actual = getVal(row, p.col);
            return p.op === '!=' || p.op === '<>' ? actual !== p.val : actual === p.val;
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
            for (const r of joinRows) {
              if (readVal(l, r, j.leftCol) === readVal(l, r, j.rightCol)) {
                const row = { ...l };
                for (const [k, v] of Object.entries(r)) {
                  row[`${j.alias}.${k}`] = v;
                  if (!(k in row)) row[k] = v;
                }
                merged.push(row);
              }
            }
          }
          rows = merged;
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
        return filtered.map((r) => ({ ...r }));
      }

      const q = {
        select() {
          return q;
        },
        join(joinSpec, leftCol, rightCol) {
          const [tbl] = String(joinSpec).trim().split(/\s+as\s+/i);
          const jAlias = /\s+as\s+([^\s]+)$/i.exec(String(joinSpec).trim())?.[1] || tbl;
          joins.push({ tbl, alias: jAlias, leftCol, rightCol });
          return q;
        },
        innerJoin(joinSpec, leftCol, rightCol) {
          return q.join(joinSpec, leftCol, rightCol);
        },
        leftJoin() {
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
        whereNot(col, val) {
          predicates.push({ type: 'notCmp', col, val });
          return q;
        },
        orderBy(col, dir = 'asc') {
          orders.push({ col, dir: String(dir).toLowerCase() });
          return q;
        },
        forUpdate() {
          return q;
        },
        async first() {
          const rows = runRows();
          return rows[0] ? { ...rows[0] } : undefined;
        },
        async insert(payload) {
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
              created_at: item.created_at ?? now,
              updated_at: item.updated_at ?? now,
            });
            ids.push(id);
          }
          return ids;
        },
        async update(patch) {
          let count = 0;
          for (const row of targetState[baseTable] || []) {
            if (matches(row)) {
              Object.assign(row, patch);
              count += 1;
            }
          }
          return count;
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
    db.raw = async () => [[{ threadId: 808 }]];
    db.transaction = async (work) => {
      const staged = Object.fromEntries(
        Object.entries(targetState).map(([k, v]) =>
          k === 'nextIds' ? [k, { ...v }] : [k, v.map(cloneRow)],
        ),
      );
      const trx = buildHandle(staged);
      const result = await work(trx);
      for (const [k, v] of Object.entries(staged)) {
        targetState[k] = k === 'nextIds' ? { ...v } : v.map(cloneRow);
      }
      return result;
    };
    return db;
  }

  return { db: buildHandle(state), state };
}

function buildTestApp(db, activeUsersByCookie) {
  const resolveSessionFn = async (req) => {
    const rawCookie = req.cookies?.st_session;
    const entry = rawCookie ? activeUsersByCookie[rawCookie] : null;
    if (!entry) return { status: 'missing', session: null, user: null };
    return { status: 'active', session: entry.session, user: entry.user };
  };

  const controller = createTeamController(
    {
      createTeam: (params) => createTeam(params, { dbOverride: db }),
      listTeams: (params) => listTeams(params, { dbOverride: db }),
      getTeamDetails: (params) => getTeamDetails(params, { dbOverride: db }),
      listTeamMembers: (params) => listTeamMembers(params, { dbOverride: db }),
    },
    {
      appointInitialTeamLeader: (params) =>
        appointInitialTeamLeader(params, { dbOverride: db }),
      issueTeamInvitation: (params) =>
        issueTeamInvitation(params, { dbOverride: db }),
      listTeamInvitations: (params) =>
        listTeamInvitations(params, { dbOverride: db }),
      revokeTeamInvitation: (params) =>
        revokeTeamInvitation(params, { dbOverride: db }),
    },
    {
      changeTeamMemberRole: (params) =>
        changeTeamMemberRole(params, { dbOverride: db }),
      removeTeamMember: (params) =>
        removeTeamMember(params, { dbOverride: db }),
      leaveTeam: (params) => leaveTeam(params, { dbOverride: db }),
    },
  );

  const teamRouter = createTeamRouter({
    controller,
    requireAuthFn: () => createRequireAuth(resolveSessionFn),
    requireCsrfFn: (ctx) =>
      createRequireCsrf(ctx, { resolveSessionFn, securityConfig: TEST_SECURITY_CONFIG }),
  });

  const soloRouter = createSoloTaskRouter({
    controller: createSoloTaskController({
      listSoloTasks: (params) => listSoloTasks(params, { dbOverride: db }),
    }),
    requireAuthFn: () => createRequireAuth(resolveSessionFn),
    requireCsrfFn: (ctx) =>
      createRequireCsrf(ctx, { resolveSessionFn, securityConfig: TEST_SECURITY_CONFIG }),
  });

  const app = express();
  app.use(cookiePreParserMiddleware({ isProduction: false }));
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/teams', teamRouter);
  app.use('/api/solo-tasks', soloRouter);
  return app;
}

test('Phase 2B Team Membership HTTP routes enforce auth, CSRF, session-derived actors, handovers, immediate revocation, and preserve Solo routes', async () => {
  const { db, state } = createRouteTestDb();

  const cookieOwner = 'A'.repeat(43);
  const cookieLeader = 'B'.repeat(43);
  const cookieAlice = 'C'.repeat(43);
  const cookieBob = 'D'.repeat(43);
  const cookieAdmin = 'E'.repeat(43);

  const sessOwner = { id: 101, tokenHash: 'h-owner', expiresAtMs: Date.now() + 60000 };
  const sessLeader = { id: 102, tokenHash: 'h-leader', expiresAtMs: Date.now() + 60000 };
  const sessAlice = { id: 103, tokenHash: 'h-alice', expiresAtMs: Date.now() + 60000 };
  const sessBob = { id: 104, tokenHash: 'h-bob', expiresAtMs: Date.now() + 60000 };
  const sessAdmin = { id: 109, tokenHash: 'h-admin', expiresAtMs: Date.now() + 60000 };

  const activeUsersByCookie = {
    [cookieOwner]: { session: sessOwner, user: { id: 1, accountRole: 'standard_user', accountStatus: 'active', timezone: 'UTC' } },
    [cookieLeader]: { session: sessLeader, user: { id: 2, accountRole: 'standard_user', accountStatus: 'active', timezone: 'UTC' } },
    [cookieAlice]: { session: sessAlice, user: { id: 3, accountRole: 'standard_user', accountStatus: 'active', timezone: 'UTC' } },
    [cookieBob]: { session: sessBob, user: { id: 4, accountRole: 'standard_user', accountStatus: 'active', timezone: 'UTC' } },
    [cookieAdmin]: { session: sessAdmin, user: { id: 9, accountRole: 'system_admin', accountStatus: 'active', timezone: 'UTC' } },
  };

  const makeCsrf = (sess) =>
    issueCsrfToken(
      { context: 'sess', serverBoundSubject: buildSessionSubject(sess.id, sess.tokenHash) },
      TEST_SECURITY_CONFIG,
    ).token;

  const csrfOwner = makeCsrf(sessOwner);
  const csrfLeader = makeCsrf(sessLeader);
  const csrfBob = makeCsrf(sessBob);
  const csrfAdmin = makeCsrf(sessAdmin);

  const app = buildTestApp(db, activeUsersByCookie);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    // 1. Unauthenticated requests rejected (401)
    for (const [method, url] of [
      ['PATCH', `${baseUrl}/api/teams/10/members/3/role`],
      ['POST', `${baseUrl}/api/teams/10/members/3/remove`],
      ['POST', `${baseUrl}/api/teams/10/leave`],
    ]) {
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN },
        body: JSON.stringify({}),
      });
      assert.equal(res.status, 401);
    }

    // 2. Missing CSRF rejected (403 CSRF_INVALID — emits expected csrf_sess_rejected warning)
    for (const [method, url, body] of [
      ['PATCH', `${baseUrl}/api/teams/10/members/3/role`, { teamRole: 'team_leader' }],
      ['POST', `${baseUrl}/api/teams/10/members/3/remove`, {}],
      ['POST', `${baseUrl}/api/teams/10/leave`, {}],
    ]) {
      const res = await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Origin: TEST_ORIGIN,
          Cookie: `st_session=${cookieLeader}`,
        },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 403);
      assert.equal((await res.json()).code, 'CSRF_INVALID');
    }

    // 3. Invalid params (400) & invalid payload (422)
    assert.equal(
      (
        await fetch(`${baseUrl}/api/teams/abc/members/3/role`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Origin: TEST_ORIGIN,
            Cookie: `st_session=${cookieLeader}`,
            'X-CSRF-Token': csrfLeader,
          },
          body: JSON.stringify({ teamRole: 'team_leader' }),
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/teams/10/members/3/role`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Origin: TEST_ORIGIN,
            Cookie: `st_session=${cookieLeader}`,
            'X-CSRF-Token': csrfLeader,
          },
          body: JSON.stringify({ teamRole: 'invalid_role' }),
        })
      ).status,
      422,
    );

    // 4. Decision 1 & System Admin restrictions: Team Owner (without team_leader) & non-member System Admin denied (403) even with forged actor body fields
    const ownerRoleAttempt = await fetch(`${baseUrl}/api/teams/10/members/3/role`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieOwner}`,
        'X-CSRF-Token': csrfOwner,
      },
      body: JSON.stringify({ actorUserId: 2, teamRole: 'team_leader' }),
    });
    assert.equal(ownerRoleAttempt.status, 403);
    assert.equal((await ownerRoleAttempt.json()).code, 'TEAM_LEADER_REQUIRED');

    const adminRemoveAttempt = await fetch(`${baseUrl}/api/teams/10/members/3/remove`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieAdmin}`,
        'X-CSRF-Token': csrfAdmin,
      },
      body: JSON.stringify({ actorUserId: 2 }),
    });
    assert.equal(adminRemoveAttempt.status, 403);
    assert.equal((await adminRemoveAttempt.json()).code, 'FORBIDDEN');

    // 5. Promote Alice (user 3) via active leader (user 2) -> 200 and revokes delegation 71
    const promoteRes = await fetch(`${baseUrl}/api/teams/10/members/3/role`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieLeader}`,
        'X-CSRF-Token': csrfLeader,
      },
      body: JSON.stringify({ teamRole: 'team_leader', reason: 'HTTP promotion' }),
    });
    assert.equal(promoteRes.status, 200);
    const promoteBody = await promoteRes.json();
    assert.equal(promoteBody.ok, true);
    assert.equal(promoteBody.changed, true);
    assert.deepEqual(promoteBody.revokedDelegationIds, [71]);
    assert.equal(promoteBody.membership.teamRole, 'team_leader');

    // 6. Remove Alice without handover -> 409 TASK_HANDOVER_REQUIRED
    const blockedRemove = await fetch(`${baseUrl}/api/teams/10/members/3/remove`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieLeader}`,
        'X-CSRF-Token': csrfLeader,
      },
      body: JSON.stringify({ reason: 'Offboarding' }),
    });
    assert.equal(blockedRemove.status, 409);
    assert.equal((await blockedRemove.json()).code, 'TASK_HANDOVER_REQUIRED');

    // 7. Remove Alice WITH taskHandovers -> 200, cancels pending task_request 601, immediate team denial
    const removeRes = await fetch(`${baseUrl}/api/teams/10/members/3/remove`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieLeader}`,
        'X-CSRF-Token': csrfLeader,
      },
      body: JSON.stringify({
        reason: 'Offboarding complete',
        taskHandovers: { '301': 4 },
      }),
    });
    assert.equal(removeRes.status, 200);
    const removeBody = await removeRes.json();
    assert.equal(removeBody.removedUserId, 3);
    assert.deepEqual(removeBody.reassignedTaskIds, [301]);
    assert.deepEqual(removeBody.cancelledRequestIds, [601]);

    const aliceAfterRemoval = await fetch(`${baseUrl}/api/teams/10`, {
      headers: { Cookie: `st_session=${cookieAlice}` },
    });
    assert.equal(aliceAfterRemoval.status, 403);

    // 8. Bob (user 4) calling POST /leave while assigned open task 301 -> 409 HANDOVER_REQUIRED (even with forged taskHandovers)
    const bobBlockedLeave = await fetch(`${baseUrl}/api/teams/10/leave`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieBob}`,
        'X-CSRF-Token': csrfBob,
      },
      body: JSON.stringify({ userId: 1, taskHandovers: { '301': 2 } }),
    });
    assert.equal(bobBlockedLeave.status, 409);
    assert.equal((await bobBlockedLeave.json()).code, 'HANDOVER_REQUIRED');

    // Team Leader hands over task 301 from Bob (user 4) to Leader (user 2) prior to Bob leaving
    const bobCurrentAssignment = state.task_assignments.find(
      (a) => a.task_id === 301 && a.is_current === 1,
    );
    bobCurrentAssignment.is_current = 0;
    bobCurrentAssignment.unassigned_at = new Date();
    bobCurrentAssignment.unassigned_by = 2;
    state.task_assignments.push({
      id: state.nextIds.task_assignments++,
      task_id: 301,
      task_scope_type: 'team',
      assignee_user_id: 2,
      assigned_by: 2,
      is_current: 1,
      unassigned_at: null,
      unassigned_by: null,
    });

    // 9. Bob calling POST /leave cleanly (ignores forged userId: 1, leaves as user 4) -> 200 & immediate team denial
    const bobLeave = await fetch(`${baseUrl}/api/teams/10/leave`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieBob}`,
        'X-CSRF-Token': csrfBob,
      },
      body: JSON.stringify({
        userId: 1,
        reason: 'Switching squads',
      }),
    });
    assert.equal(bobLeave.status, 200);
    const bobLeaveBody = await bobLeave.json();
    assert.equal(bobLeaveBody.userId, 4);
    assert.equal(bobLeaveBody.membershipStatus, 'left');
    assert.equal(state.team_memberships.find((m) => m.user_id === 1).status, 'active');

    const bobAfterLeave = await fetch(`${baseUrl}/api/teams/10`, {
      headers: { Cookie: `st_session=${cookieBob}` },
    });
    assert.equal(bobAfterLeave.status, 403);

    // 10. Solo task routes remain intact (200)
    const soloRes = await fetch(`${baseUrl}/api/solo-tasks`, {
      headers: { Cookie: `st_session=${cookieOwner}` },
    });
    assert.equal(soloRes.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Phase 1C-6C2B1 HTTP routes protect Team Owner from role demotion/changes while preserving member role management and last-leader checks', async () => {
  const { db, state } = createRouteTestDb();
  // Grant user 1 (Team Owner) team_leader alongside user 2 (Leader) so multiple active leaders exist
  const ownerMembership = state.team_memberships.find((m) => m.user_id === 1);
  ownerMembership.team_role = 'team_leader';

  const cookieOwner = 'A'.repeat(43);
  const cookieLeader = 'B'.repeat(43);
  const cookieAdmin = 'E'.repeat(43);

  const sessOwner = { id: 201, tokenHash: 'h-own-2', expiresAtMs: Date.now() + 60000 };
  const sessLeader = { id: 202, tokenHash: 'h-lead-2', expiresAtMs: Date.now() + 60000 };
  const sessAdmin = { id: 209, tokenHash: 'h-adm-2', expiresAtMs: Date.now() + 60000 };

  const activeUsersByCookie = {
    [cookieOwner]: { session: sessOwner, user: { id: 1, accountRole: 'standard_user', accountStatus: 'active', timezone: 'UTC' } },
    [cookieLeader]: { session: sessLeader, user: { id: 2, accountRole: 'standard_user', accountStatus: 'active', timezone: 'UTC' } },
    [cookieAdmin]: { session: sessAdmin, user: { id: 9, accountRole: 'system_admin', accountStatus: 'active', timezone: 'UTC' } },
  };

  const makeCsrf = (sess) =>
    issueCsrfToken(
      { context: 'sess', serverBoundSubject: buildSessionSubject(sess.id, sess.tokenHash) },
      TEST_SECURITY_CONFIG,
    ).token;

  const csrfOwner = makeCsrf(sessOwner);
  const csrfLeader = makeCsrf(sessLeader);
  const csrfAdmin = makeCsrf(sessAdmin);

  const app = buildTestApp(db, activeUsersByCookie);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    // 1. Leader attempting to demote Team Owner -> 409 TEAM_OWNER_ROLE_PROTECTED
    const leaderDemoteOwner = await fetch(`${baseUrl}/api/teams/10/members/1/role`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieLeader}`,
        'X-CSRF-Token': csrfLeader,
      },
      body: JSON.stringify({ teamRole: 'team_member', reason: 'Attempt demotion' }),
    });
    assert.equal(leaderDemoteOwner.status, 409);
    assert.equal((await leaderDemoteOwner.json()).code, 'TEAM_OWNER_ROLE_PROTECTED');

    // 2. Team Owner (holding team_leader) attempting to change own role -> 409 TEAM_OWNER_ROLE_PROTECTED
    const ownerSelfDemote = await fetch(`${baseUrl}/api/teams/10/members/1/role`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieOwner}`,
        'X-CSRF-Token': csrfOwner,
      },
      body: JSON.stringify({ teamRole: 'team_member', reason: 'Self demote' }),
    });
    assert.equal(ownerSelfDemote.status, 409);
    assert.equal((await ownerSelfDemote.json()).code, 'TEAM_OWNER_ROLE_PROTECTED');

    // 3. Cross-team / unauthorized non-member denied (403 FORBIDDEN)
    const adminAttempt = await fetch(`${baseUrl}/api/teams/10/members/4/role`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieAdmin}`,
        'X-CSRF-Token': csrfAdmin,
      },
      body: JSON.stringify({ teamRole: 'team_leader' }),
    });
    assert.equal(adminAttempt.status, 403);
    assert.equal((await adminAttempt.json()).code, 'FORBIDDEN');

    // 4. Normal member promotion and demotion still succeed (200)
    const promoteBob = await fetch(`${baseUrl}/api/teams/10/members/4/role`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieLeader}`,
        'X-CSRF-Token': csrfLeader,
      },
      body: JSON.stringify({ teamRole: 'team_leader' }),
    });
    assert.equal(promoteBob.status, 200);
    assert.equal((await promoteBob.json()).membership.teamRole, 'team_leader');

    const demoteBob = await fetch(`${baseUrl}/api/teams/10/members/4/role`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieLeader}`,
        'X-CSRF-Token': csrfLeader,
      },
      body: JSON.stringify({ teamRole: 'team_member' }),
    });
    assert.equal(demoteBob.status, 200);
    assert.equal((await demoteBob.json()).membership.teamRole, 'team_member');

    // 5. Demote owner via seed cleanup then verify last-leader check still blocks sole leader demotion (409 LAST_TEAM_LEADER)
    state.team_memberships.find((m) => m.user_id === 1).team_role = 'team_member';
    const lastLeaderAttempt = await fetch(`${baseUrl}/api/teams/10/members/2/role`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieLeader}`,
        'X-CSRF-Token': csrfLeader,
      },
      body: JSON.stringify({ teamRole: 'team_member' }),
    });
    assert.equal(lastLeaderAttempt.status, 409);
    assert.equal((await lastLeaderAttempt.json()).code, 'LAST_TEAM_LEADER');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
