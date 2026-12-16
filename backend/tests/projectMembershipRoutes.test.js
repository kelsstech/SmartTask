const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const { cookiePreParserMiddleware } = require('../src/middleware/cookiePreParserMiddleware');
const { createRequireAuth } = require('../src/middleware/authMiddleware');
const { createRequireCsrf } = require('../src/middleware/csrfMiddleware');
const { buildSessionSubject, issueCsrfToken } = require('../src/services/csrfService');
const { createProjectController } = require('../src/controllers/projectController');
const { createProjectRouter } = require('../src/routes/projectRoutes');
const {
  archiveProject,
  createProject,
  getProjectDetails,
  listTeamProjects,
  updateProject,
} = require('../src/services/projectService');
const {
  addProjectMember,
  changeProjectMemberRole,
  listProjectMembers,
  removeProjectMember,
} = require('../src/services/projectMembershipService');
const { createTeamController } = require('../src/controllers/teamController');
const { createTeamRouter } = require('../src/routes/teamRoutes');
const { listTeams } = require('../src/services/teamService');
const { createSoloTaskController } = require('../src/controllers/soloTaskController');
const { createSoloTaskRouter } = require('../src/routes/soloTaskRoutes');
const { listSoloTasks } = require('../src/services/soloTaskService');
const {
  createCollaborativeTaskController,
} = require('../src/controllers/collaborativeTaskController');
const {
  createCollaborativeTaskRouter,
} = require('../src/routes/collaborativeTaskRoutes');
const { listProjectTasks } = require('../src/services/collaborativeTaskService');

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
      { id: 1, username: 'owner', display_name: 'Owner', timezone: 'UTC', account_status: 'active' },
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
        scope_type: 'project',
        solo_workspace_id: null,
        team_id: 10,
        project_id: 101,
        title: 'Project Handover Task',
        description: null,
        priority: 'high',
        workflow_status: 'in_progress',
        progress_percent: 40,
        due_date: null,
        created_by: 2,
        is_archived: 0,
        archived_at: null,
      },
      {
        id: 302,
        scope_type: 'project',
        solo_workspace_id: null,
        team_id: 10,
        project_id: 101,
        title: 'Archived Task Ignored',
        description: null,
        priority: 'low',
        workflow_status: 'pending',
        progress_percent: 0,
        due_date: null,
        created_by: 2,
        is_archived: 1,
        archived_at: new Date('2026-12-11T00:00:00.000Z'),
      },
    ],
    task_assignments: [
      {
        id: 401,
        task_id: 301,
        task_scope_type: 'project',
        assignee_user_id: 4,
        assigned_by: 2,
        is_current: 1,
        unassigned_at: null,
        unassigned_by: null,
      },
      {
        id: 402,
        task_id: 302,
        task_scope_type: 'project',
        assignee_user_id: 4,
        assigned_by: 2,
        is_current: 1,
        unassigned_at: null,
        unassigned_by: null,
      },
    ],
    task_requests: [
      {
        id: 601,
        scope_type: 'project',
        team_id: 10,
        project_id: 101,
        task_id: 301,
        request_type: 'task_details_change',
        requester_id: 4,
        status: 'pending',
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
    projects: [
      {
        id: 101,
        team_id: 10,
        name: 'Core Project',
        description: null,
        timezone: 'UTC',
        status: 'active',
        created_by: 2,
        created_at: new Date('2026-12-10T00:00:00.000Z'),
        updated_at: new Date('2026-12-10T00:00:00.000Z'),
        archived_at: null,
      },
    ],
    project_memberships: [
      {
        id: 201,
        project_id: 101,
        team_id: 10,
        team_membership_id: 23,
        user_id: 3,
        project_role: 'project_leader',
        status: 'active',
        removed_at: null,
        joined_at: new Date('2026-12-10T00:00:00.000Z'),
      },
    ],
    project_membership_events: [],
    notifications: [],
    nextIds: {
      teams: 11,
      team_memberships: 25,
      projects: 102,
      project_memberships: 202,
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
      let selectedCols = null;

      function getVal(row, col) {
        if (col in row) return row[col];
        return row[String(col).split('.').pop()];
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
        leftJoin() {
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
              joined_at: item.joined_at ?? now,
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

  const projectSvc = {
    createProject: (params) => createProject(params, { dbOverride: db }),
    listTeamProjects: (params) => listTeamProjects(params, { dbOverride: db }),
    getProjectDetails: (params) => getProjectDetails(params, { dbOverride: db }),
    updateProject: (params) => updateProject(params, { dbOverride: db }),
    archiveProject: (params) => archiveProject(params, { dbOverride: db }),
  };

  const projectMembershipSvc = {
    listProjectMembers: (params) => listProjectMembers(params, { dbOverride: db }),
    addProjectMember: (params) => addProjectMember(params, { dbOverride: db }),
    changeProjectMemberRole: (params) =>
      changeProjectMemberRole(params, { dbOverride: db }),
    removeProjectMember: (params) =>
      removeProjectMember(params, { dbOverride: db }),
  };

  const projectCtrl = createProjectController(projectSvc, projectMembershipSvc);

  const projectRouter = createProjectRouter({
    controller: projectCtrl,
    requireAuthFn: () => createRequireAuth(resolveSessionFn),
    requireCsrfFn: (ctx) =>
      createRequireCsrf(ctx, { resolveSessionFn, securityConfig: TEST_SECURITY_CONFIG }),
  });

  const teamRouter = createTeamRouter({
    controller: createTeamController(
      { listTeams: (params) => listTeams(params, { dbOverride: db }) },
      {},
      {},
      projectSvc,
    ),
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

  const collaborativeTaskCtrl = createCollaborativeTaskController({
    listProjectTasks: (params) => listProjectTasks(params, { dbOverride: db }),
  });
  const collaborativeTaskRouter = createCollaborativeTaskRouter({
    controller: collaborativeTaskCtrl,
    requireAuthFn: () => createRequireAuth(resolveSessionFn),
    requireCsrfFn: (ctx) =>
      createRequireCsrf(ctx, { resolveSessionFn, securityConfig: TEST_SECURITY_CONFIG }),
  });

  const app = express();
  app.use(cookiePreParserMiddleware({ isProduction: false }));
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/projects', projectRouter);
  app.use('/api/teams', teamRouter);
  app.use('/api/solo-tasks', soloRouter);
  app.use('/api', collaborativeTaskRouter);
  return app;
}

test('Phase 3B Project Membership HTTP routes enforce auth, CSRF, RBAC, handovers, immediate revocation, and preserve existing routes', async () => {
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
  const csrfAlice = makeCsrf(sessAlice);
  const csrfAdmin = makeCsrf(sessAdmin);

  const app = buildTestApp(db, activeUsersByCookie);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    // 1. Unauthenticated requests rejected (401)
    for (const [method, url] of [
      ['GET', `${baseUrl}/api/projects/101/members`],
      ['POST', `${baseUrl}/api/projects/101/members`],
      ['PATCH', `${baseUrl}/api/projects/101/members/4/role`],
      ['POST', `${baseUrl}/api/projects/101/members/4/remove`],
    ]) {
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN },
        body: method === 'GET' ? undefined : JSON.stringify({}),
      });
      assert.equal(res.status, 401);
    }

    // 2. Missing CSRF rejected (403 CSRF_INVALID)
    for (const [method, url, body] of [
      ['POST', `${baseUrl}/api/projects/101/members`, { userId: 4 }],
      ['PATCH', `${baseUrl}/api/projects/101/members/4/role`, { projectRole: 'project_leader' }],
      ['POST', `${baseUrl}/api/projects/101/members/4/remove`, {}],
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

    // 3. Invalid params (400) & invalid/unknown payloads (422)
    assert.equal(
      (
        await fetch(`${baseUrl}/api/projects/abc/members`, {
          headers: { Cookie: `st_session=${cookieLeader}` },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/projects/101/members`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: TEST_ORIGIN,
            Cookie: `st_session=${cookieLeader}`,
            'X-CSRF-Token': csrfLeader,
          },
          body: JSON.stringify({ userId: 4, extraField: 'blocked' }),
        })
      ).status,
      422,
    );

    // 4. Project Leader Alice adds Bob as project_member (201), but cannot add as project_leader (403)
    const aliceAddLeader = await fetch(`${baseUrl}/api/projects/101/members`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieAlice}`,
        'X-CSRF-Token': csrfAlice,
      },
      body: JSON.stringify({ userId: 4, projectRole: 'project_leader' }),
    });
    assert.equal(aliceAddLeader.status, 403);
    assert.equal((await aliceAddLeader.json()).code, 'TEAM_LEADER_REQUIRED');

    const aliceAddBob = await fetch(`${baseUrl}/api/projects/101/members`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieAlice}`,
        'X-CSRF-Token': csrfAlice,
      },
      body: JSON.stringify({ userId: 4 }),
    });
    assert.equal(aliceAddBob.status, 201);
    const addBody = await aliceAddBob.json();
    assert.equal(addBody.ok, true);
    assert.equal(addBody.membership.projectRole, 'project_member');

    // 5. GET /members returns Alice & Bob; non-member Owner & System Admin denied (403)
    const listRes = await fetch(`${baseUrl}/api/projects/101/members`, {
      headers: { Cookie: `st_session=${cookieBob}` },
    });
    assert.equal(listRes.status, 200);
    assert.equal((await listRes.json()).members.length, 2);

    assert.equal(
      (
        await fetch(`${baseUrl}/api/projects/101/members`, {
          headers: { Cookie: `st_session=${cookieOwner}` },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/projects/101/members`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: TEST_ORIGIN,
            Cookie: `st_session=${cookieOwner}`,
            'X-CSRF-Token': csrfOwner,
          },
          body: JSON.stringify({ userId: 1 }),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/projects/101/members/4/remove`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: TEST_ORIGIN,
            Cookie: `st_session=${cookieAdmin}`,
            'X-CSRF-Token': csrfAdmin,
          },
          body: JSON.stringify({}),
        })
      ).status,
      403,
    );

    // 6. Team Leader promotes Bob to project_leader (replacing Alice) -> 200
    const promoteBob = await fetch(`${baseUrl}/api/projects/101/members/4/role`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieLeader}`,
        'X-CSRF-Token': csrfLeader,
      },
      body: JSON.stringify({ projectRole: 'project_leader' }),
    });
    assert.equal(promoteBob.status, 200);
    const promoteBody = await promoteBob.json();
    assert.equal(promoteBody.changed, true);
    assert.equal(promoteBody.replacedLeaderUserId, 3);

    // 6b. Phase 3C-5 GET /api/projects/:projectId/tasks?assigneeUserId=... discovery & authorization
    assert.equal(
      (
        await fetch(`${baseUrl}/api/projects/101/tasks?assigneeUserId=abc`, {
          headers: { Cookie: `st_session=${cookieLeader}` },
        })
      ).status,
      422,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/projects/101/tasks?assigneeUserId=4`, {
          headers: { Cookie: `st_session=${cookieOwner}` },
        })
      ).status,
      403,
    );
    const handoverTaskLookup = await fetch(
      `${baseUrl}/api/projects/101/tasks?assigneeUserId=4`,
      { headers: { Cookie: `st_session=${cookieLeader}` } },
    );
    assert.equal(handoverTaskLookup.status, 200);
    const handoverTaskBody = await handoverTaskLookup.json();
    assert.equal(handoverTaskBody.ok, true);
    assert.equal(handoverTaskBody.scope.projectId, 101);
    assert.deepEqual(
      handoverTaskBody.tasks.map((t) => [t.id, t.status, t.isArchived, t.assignee?.userId]),
      [[301, 'in_progress', false, 4]],
    );

    // 7. Team Leader removes Bob (now leader, with task 301) without handovers -> 409, then WITH replacement Alice + taskHandovers -> 200
    const blockedRemove = await fetch(`${baseUrl}/api/projects/101/members/4/remove`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieLeader}`,
        'X-CSRF-Token': csrfLeader,
      },
      body: JSON.stringify({ replacementLeaderUserId: 3 }),
    });
    assert.equal(blockedRemove.status, 409);
    assert.equal((await blockedRemove.json()).code, 'TASK_HANDOVER_REQUIRED');

    const removeBob = await fetch(`${baseUrl}/api/projects/101/members/4/remove`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieLeader}`,
        'X-CSRF-Token': csrfLeader,
      },
      body: JSON.stringify({
        reason: 'Rotated off',
        replacementLeaderUserId: 3,
        taskHandovers: { '301': 3 },
      }),
    });
    assert.equal(removeBob.status, 200);
    const removeBody = await removeBob.json();
    assert.equal(removeBody.removedUserId, 4);
    assert.equal(removeBody.replacedLeaderUserId, 3);
    assert.deepEqual(removeBody.reassignedTaskIds, [301]);
    assert.deepEqual(removeBody.cancelledRequestIds, [601]);

    // Parent team membership preserved; immediate project access denied (403)
    assert.equal(
      state.team_memberships.find((m) => m.user_id === 4 && m.team_id === 10).status,
      'active',
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/projects/101`, {
          headers: { Cookie: `st_session=${cookieBob}` },
        })
      ).status,
      403,
    );

    // 8. Existing /api/teams and /api/solo-tasks remain operational
    assert.equal(
      (
        await fetch(`${baseUrl}/api/teams`, {
          headers: { Cookie: `st_session=${cookieOwner}` },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/solo-tasks`, {
          headers: { Cookie: `st_session=${cookieOwner}` },
        })
      ).status,
      200,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
