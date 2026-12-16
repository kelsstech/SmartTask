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
const { createProjectController } = require('../src/controllers/projectController');
const { createProjectRouter } = require('../src/routes/projectRoutes');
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
const {
  archiveProject,
  createProject,
  getProjectDetails,
  listTeamProjects,
  updateProject,
} = require('../src/services/projectService');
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
      { id: 1, username: 'owner', display_name: 'Owner', timezone: 'UTC', account_status: 'active' },
      { id: 2, username: 'leader', display_name: 'Team Leader', timezone: 'UTC', account_status: 'active' },
      { id: 3, username: 'alice', display_name: 'Alice', timezone: 'UTC', account_status: 'active' },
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
    ],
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
    ],
    projects: [
      {
        id: 101,
        team_id: 10,
        name: 'Seed Project',
        description: 'Seeded',
        timezone: null,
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
        joined_at: new Date('2026-12-10T00:00:00.000Z'),
      },
    ],
    task_requests: [
      {
        id: 701,
        scope_type: 'project',
        team_id: 10,
        project_id: 101,
        task_id: null,
        request_type: 'task_creation',
        requester_id: 3,
        status: 'pending',
      },
    ],
    nextIds: {
      teams: 11,
      team_memberships: 24,
      projects: 102,
      project_memberships: 202,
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
          const now = new Date();
          let count = 0;
          for (const row of targetState[baseTable] || []) {
            if (matches(row)) {
              Object.assign(row, patch);
              if (!('updated_at' in patch) && 'updated_at' in row) {
                row.updated_at = now;
              }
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
    db.raw = async () => [[{ threadId: 702 }]];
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

  const teamCtrl = createTeamController(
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
    projectSvc,
  );

  const projectCtrl = createProjectController(projectSvc);

  const teamRouter = createTeamRouter({
    controller: teamCtrl,
    requireAuthFn: () => createRequireAuth(resolveSessionFn),
    requireCsrfFn: (ctx) =>
      createRequireCsrf(ctx, { resolveSessionFn, securityConfig: TEST_SECURITY_CONFIG }),
  });

  const projectRouter = createProjectRouter({
    controller: projectCtrl,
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
  app.use('/api/projects', projectRouter);
  app.use('/api/solo-tasks', soloRouter);
  return app;
}

test('Phase 3A Project HTTP routes enforce auth, CSRF, RBAC separation, pending-request archival block, and coexist with Team and Solo Task routes', async () => {
  const { db, state } = createRouteTestDb();

  const cookieOwner = 'A'.repeat(43);
  const cookieLeader = 'B'.repeat(43);
  const cookieAlice = 'C'.repeat(43);
  const cookieAdmin = 'E'.repeat(43);

  const sessOwner = { id: 101, tokenHash: 'h-owner', expiresAtMs: Date.now() + 60000 };
  const sessLeader = { id: 102, tokenHash: 'h-leader', expiresAtMs: Date.now() + 60000 };
  const sessAlice = { id: 103, tokenHash: 'h-alice', expiresAtMs: Date.now() + 60000 };
  const sessAdmin = { id: 109, tokenHash: 'h-admin', expiresAtMs: Date.now() + 60000 };

  const activeUsersByCookie = {
    [cookieOwner]: { session: sessOwner, user: { id: 1, accountRole: 'standard_user', accountStatus: 'active', timezone: 'UTC' } },
    [cookieLeader]: { session: sessLeader, user: { id: 2, accountRole: 'standard_user', accountStatus: 'active', timezone: 'UTC' } },
    [cookieAlice]: { session: sessAlice, user: { id: 3, accountRole: 'standard_user', accountStatus: 'active', timezone: 'UTC' } },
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

    // 1. Unauthenticated access rejected (401)
    for (const [method, url] of [
      ['POST', `${baseUrl}/api/teams/10/projects`],
      ['GET', `${baseUrl}/api/teams/10/projects`],
      ['GET', `${baseUrl}/api/projects/101`],
      ['PATCH', `${baseUrl}/api/projects/101`],
      ['POST', `${baseUrl}/api/projects/101/archive`],
    ]) {
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN },
        body: method === 'GET' ? undefined : JSON.stringify({}),
      });
      assert.equal(res.status, 401);
    }

    // 2. Missing CSRF token on mutations rejected (403 CSRF_INVALID)
    for (const [method, url, body] of [
      ['POST', `${baseUrl}/api/teams/10/projects`, { name: 'No CSRF' }],
      ['PATCH', `${baseUrl}/api/projects/101`, { name: 'No CSRF' }],
      ['POST', `${baseUrl}/api/projects/101/archive`, {}],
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

    // 3. Team Owner (non-leader) & System Admin denied
    const ownerCreate = await fetch(`${baseUrl}/api/teams/10/projects`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieOwner}`,
        'X-CSRF-Token': csrfOwner,
      },
      body: JSON.stringify({ name: 'Owner Blocked' }),
    });
    assert.equal(ownerCreate.status, 403);
    assert.equal((await ownerCreate.json()).code, 'TEAM_LEADER_REQUIRED');

    const adminDetail = await fetch(`${baseUrl}/api/projects/101`, {
      headers: { Cookie: `st_session=${cookieAdmin}` },
    });
    assert.equal(adminDetail.status, 403);
    assert.equal((await adminDetail.json()).code, 'FORBIDDEN');

    // 4. Active Team Leader creates Project 102 via POST /api/teams/10/projects (zero memberships created)
    const createRes = await fetch(`${baseUrl}/api/teams/10/projects`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieLeader}`,
        'X-CSRF-Token': csrfLeader,
      },
      body: JSON.stringify({ name: 'HTTP Project', description: 'Phase 3A test' }),
    });
    assert.equal(createRes.status, 201);
    const createdBody = await createRes.json();
    assert.equal(createdBody.ok, true);
    assert.equal(createdBody.project.id, 102);
    assert.equal(state.project_memberships.length, 1);

    // 5. Project listing isolation: Leader sees 101 & 102, Alice sees only 101
    const leaderListRes = await fetch(`${baseUrl}/api/teams/10/projects`, {
      headers: { Cookie: `st_session=${cookieLeader}` },
    });
    assert.equal(leaderListRes.status, 200);
    assert.equal((await leaderListRes.json()).projects.length, 2);

    const aliceListRes = await fetch(`${baseUrl}/api/teams/10/projects`, {
      headers: { Cookie: `st_session=${cookieAlice}` },
    });
    assert.equal(aliceListRes.status, 200);
    const aliceListBody = await aliceListRes.json();
    assert.deepEqual(aliceListBody.projects.map((p) => p.id), [101]);

    // 6. Project details and definition update checks
    assert.equal(
      (
        await fetch(`${baseUrl}/api/projects/101`, {
          headers: { Cookie: `st_session=${cookieAlice}` },
        })
      ).status,
      200,
    );

    // Alice (Project Leader, not Team Leader) cannot update definition -> 403 TEAM_LEADER_REQUIRED
    const aliceUpdateRes = await fetch(`${baseUrl}/api/projects/101`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieAlice}`,
        'X-CSRF-Token': csrfAlice,
      },
      body: JSON.stringify({ name: 'Unauthorized Update' }),
    });
    assert.equal(aliceUpdateRes.status, 403);
    assert.equal((await aliceUpdateRes.json()).code, 'TEAM_LEADER_REQUIRED');

    const leaderUpdateRes = await fetch(`${baseUrl}/api/projects/102`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieLeader}`,
        'X-CSRF-Token': csrfLeader,
      },
      body: JSON.stringify({ name: 'HTTP Project Renamed', timezone: 'UTC' }),
    });
    assert.equal(leaderUpdateRes.status, 200);
    assert.equal((await leaderUpdateRes.json()).project.name, 'HTTP Project Renamed');

    // 7. Pending request blocks archival of 101; clean archival succeeds on 102 and denies subsequent detail read
    const blockedArchiveRes = await fetch(`${baseUrl}/api/projects/101/archive`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieLeader}`,
        'X-CSRF-Token': csrfLeader,
      },
      body: JSON.stringify({}),
    });
    assert.equal(blockedArchiveRes.status, 409);
    assert.equal((await blockedArchiveRes.json()).code, 'PROJECT_HAS_PENDING_REQUESTS');

    const archiveRes = await fetch(`${baseUrl}/api/projects/102/archive`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieLeader}`,
        'X-CSRF-Token': csrfLeader,
      },
      body: JSON.stringify({}),
    });
    assert.equal(archiveRes.status, 200);
    assert.equal((await archiveRes.json()).project.status, 'archived');

    assert.equal(
      (
        await fetch(`${baseUrl}/api/projects/102`, {
          headers: { Cookie: `st_session=${cookieLeader}` },
        })
      ).status,
      409,
    );

    // 8. Existing Team & Solo Task routes remain intact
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
