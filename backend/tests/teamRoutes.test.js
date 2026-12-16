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
  archiveTeam,
  createTeam,
  getTeamDetails,
  listTeamMembers,
  listTeams,
  updateTeam,
} = require('../src/services/teamService');
const { createProject } = require('../src/services/projectService');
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

function createRouteTestDb() {
  const state = {
    users: [
      { id: 1, username: 'user1', display_name: 'User One', timezone: 'UTC' },
      { id: 2, username: 'user2', display_name: 'User Two', timezone: 'UTC' },
      { id: 9, username: 'sysadmin', display_name: 'Sys Admin', timezone: 'UTC' },
    ],
    solo_workspaces: [{ id: 100, owner_user_id: 1, name: 'Personal Workspace', timezone: 'UTC' }],
    tasks: [
      {
        id: 500,
        scope_type: 'solo',
        solo_workspace_id: 100,
        team_id: null,
        project_id: null,
        title: 'Existing Solo Task',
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
        created_at: new Date('2026-12-14T00:00:00.000Z'),
        updated_at: new Date('2026-12-14T00:00:00.000Z'),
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
        created_at: new Date('2026-12-14T00:00:00.000Z'),
        updated_at: new Date('2026-12-14T00:00:00.000Z'),
        archived_at: null,
      },
    ],
    team_memberships: [
      {
        id: 20,
        team_id: 10,
        user_id: 1,
        team_role: 'team_member',
        status: 'active',
        added_by: 1,
        joined_at: new Date('2026-12-14T00:00:00.000Z'),
      },
    ],
    team_membership_events: [],
    task_requests: [],
    team_ownership_transfers: [],
    team_invitations: [],
    notifications: [],
    projects: [],
    nextIds: {
      teams: 11,
      team_memberships: 21,
      team_membership_events: 1,
      notifications: 1,
      projects: 1,
    },
  };

  function makeDbHandle(targetState) {
    function makeQuery(tableSpec) {
      const trimmedSpec = String(tableSpec).trim();
      const [baseTable] = trimmedSpec.split(/\s+as\s+/i);
      const alias = /\s+as\s+([^\s]+)$/i.exec(trimmedSpec)?.[1] || baseTable;
      const joins = [];
      const predicates = [];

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
          const next = [];
          for (const l of rows) {
            const matches = joinRows.filter(
              (r) => readVal(l, r, j.leftCol) === readVal(l, r, j.rightCol),
            );
            for (const m of matches) {
              const merged = { ...l };
              for (const [k, v] of Object.entries(m)) {
                merged[`${j.alias}.${k}`] = v;
                if (!(k in merged)) merged[k] = v;
              }
              if (baseTable === 'team_memberships' && j.tbl === 'teams') {
                merged.membership_id = l.id;
                merged.membership_status = l.status;
                merged.id = m.id;
                merged.status = m.status;
              }
              next.push(merged);
            }
          }
          rows = next;
        }

        return rows.filter((row) =>
          predicates.every((p) => {
            if (p.type === 'eqObj') {
              return Object.entries(p.obj).every(([k, v]) => row[k] === v);
            }
            if (p.type === 'in') {
              return p.vals.includes(row[p.col]);
            }
            return true;
          }),
        );
      }

      const q = {
        select() {
          return q;
        },
        innerJoin(spec, leftCol, rightCol) {
          const parts = String(spec).trim();
          const [tbl] = parts.split(/\s+as\s+/i);
          const jAlias = /\s+as\s+([^\s]+)$/i.exec(parts)?.[1] || tbl;
          joins.push({ tbl, alias: jAlias, leftCol, rightCol });
          return q;
        },
        leftJoin() {
          return q;
        },
        where(obj) {
          if (obj && typeof obj === 'object') {
            predicates.push({ type: 'eqObj', obj });
          }
          return q;
        },
        whereIn(col, vals) {
          predicates.push({ type: 'in', col, vals });
          return q;
        },
        orderBy() {
          return q;
        },
        forUpdate() {
          return q;
        },
        async first() {
          return runRows()[0];
        },
        async insert(payload) {
          const now = new Date('2026-12-14T00:00:00.000Z');
          if (baseTable === 'teams') {
            const id = targetState.nextIds.teams++;
            targetState.teams.push({ ...payload, id, created_at: now, updated_at: now });
            return [id];
          }
          if (baseTable === 'team_memberships') {
            const id = targetState.nextIds.team_memberships++;
            targetState.team_memberships.push({ ...payload, id, joined_at: now, updated_at: now });
            return [id];
          }
          if (baseTable === 'team_membership_events') {
            const id = targetState.nextIds.team_membership_events++;
            targetState.team_membership_events.push({ ...payload, id, created_at: now });
            return [id];
          }
          if (baseTable === 'notifications') {
            const id = targetState.nextIds.notifications++;
            targetState.notifications.push({ ...payload, id, created_at: now });
            return [id];
          }
          if (baseTable === 'projects') {
            const id = targetState.nextIds.projects++;
            targetState.projects.push({ ...payload, id, created_at: now, updated_at: now });
            return [id];
          }
          return [1];
        },
        async update(patch) {
          const now = new Date('2026-12-14T00:05:00.000Z');
          const matches = runRows();
          for (const m of matches) {
            const target = (targetState[baseTable] || []).find((r) => r.id === m.id);
            if (!target) continue;
            for (const [k, v] of Object.entries(patch)) {
              target[k] = v && v.__now ? now : v;
            }
          }
          return matches.length;
        },
        then(resolve) {
          resolve(runRows());
        },
      };
      return q;
    }

    const db = (spec) => makeQuery(spec);
    db.fn = { now: () => ({ __now: true }) };
    db.transaction = async (work) => {
      const trx = makeDbHandle(targetState);
      trx.fn = db.fn;
      trx.raw = async () => [[{ threadId: 505 }]];
      return work(trx);
    };
    db.state = state;
    return db;
  }

  return makeDbHandle(state);
}

function buildTestApp(db, activeUsersByCookie) {
  const resolveSessionFn = async (req) => {
    const rawCookie = req.cookies?.st_session;
    const entry = rawCookie ? activeUsersByCookie[rawCookie] : null;
    if (!entry) return { status: 'missing', session: null, user: null };
    return { status: 'active', session: entry.session, user: entry.user };
  };

  const teamRouter = createTeamRouter({
    controller: createTeamController(
      {
        createTeam: (params) => createTeam(params, { dbOverride: db }),
        listTeams: (params) => listTeams(params, { dbOverride: db }),
        getTeamDetails: (params) => getTeamDetails(params, { dbOverride: db }),
        listTeamMembers: (params) => listTeamMembers(params, { dbOverride: db }),
        updateTeam: (params) => updateTeam(params, { dbOverride: db }),
        archiveTeam: (params) => archiveTeam(params, { dbOverride: db }),
      },
      undefined,
      undefined,
      {
        createProject: (params) => createProject(params, { dbOverride: db }),
      },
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

  const app = express();
  app.use(cookiePreParserMiddleware({ isProduction: false }));
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/teams', teamRouter);
  app.use('/api/solo-tasks', soloRouter);
  return app;
}

test('Team HTTP routes enforce auth, CSRF, ownership/membership isolation, System Admin restrictions, and preserve Solo routes', async () => {
  const db = createRouteTestDb();
  const cookieUser1 = 'A'.repeat(43);
  const cookieUser2 = 'B'.repeat(43);
  const cookieAdmin = 'C'.repeat(43);
  const sess1 = { id: 101, tokenHash: 'hash-user-1', expiresAtMs: Date.now() + 60000 };
  const sess2 = { id: 102, tokenHash: 'hash-user-2', expiresAtMs: Date.now() + 60000 };
  const sessAdmin = { id: 109, tokenHash: 'hash-admin', expiresAtMs: Date.now() + 60000 };

  const activeUsersByCookie = {
    [cookieUser1]: {
      session: sess1,
      user: { id: 1, accountRole: 'standard_user', accountStatus: 'active', timezone: 'UTC' },
    },
    [cookieUser2]: {
      session: sess2,
      user: { id: 2, accountRole: 'standard_user', accountStatus: 'active', timezone: 'UTC' },
    },
    [cookieAdmin]: {
      session: sessAdmin,
      user: { id: 9, accountRole: 'system_admin', accountStatus: 'active', timezone: 'UTC' },
    },
  };

  const csrf1 = issueCsrfToken(
    { context: 'sess', serverBoundSubject: buildSessionSubject(sess1.id, sess1.tokenHash) },
    TEST_SECURITY_CONFIG,
  ).token;

  const app = buildTestApp(db, activeUsersByCookie);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    // 1. Unauthenticated requests rejected (401)
    assert.equal((await fetch(`${baseUrl}/api/teams`)).status, 401);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/teams`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN },
          body: JSON.stringify({ name: 'No Auth' }),
        })
      ).status,
      401,
    );

    // 2. Mutation without CSRF token fails 403
    const noCsrfRes = await fetch(`${baseUrl}/api/teams`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieUser1}`,
      },
      body: JSON.stringify({ name: 'Missing CSRF' }),
    });
    assert.equal(noCsrfRes.status, 403);

    // 3. Invalid payload rejected (422)
    const invalidRes = await fetch(`${baseUrl}/api/teams`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieUser1}`,
        'X-CSRF-Token': csrf1,
      },
      body: JSON.stringify({ name: 'A' }),
    });
    assert.equal(invalidRes.status, 422);

    // 4. Valid POST /api/teams creates team and grants team_member (not team_leader)
    const createRes = await fetch(`${baseUrl}/api/teams`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieUser1}`,
        'X-CSRF-Token': csrf1,
      },
      body: JSON.stringify({ name: 'Backend Guild', timezone: 'Asia/Manila' }),
    });
    assert.equal(createRes.status, 201);
    const createdBody = await createRes.json();
    assert.equal(createdBody.ok, true);
    assert.equal(createdBody.team.ownerUserId, 1);
    assert.equal(createdBody.team.membership.teamRole, 'team_member');
    assert.equal(createdBody.team.membership.isTeamLeader, false);

    // 5. Cross-team IDOR & System Admin bypass blocked
    assert.equal(
      (
        await fetch(`${baseUrl}/api/teams/10`, {
          headers: { Cookie: `st_session=${cookieUser2}` },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/teams/10/members`, {
          headers: { Cookie: `st_session=${cookieAdmin}` },
        })
      ).status,
      403,
    );

    // 6. Authorized GET /api/teams, GET /api/teams/:teamId, GET /api/teams/:teamId/members succeed
    const listRes = await fetch(`${baseUrl}/api/teams`, {
      headers: { Cookie: `st_session=${cookieUser1}` },
    });
    assert.equal(listRes.status, 200);
    assert.equal((await listRes.json()).teams.length, 2);

    const detailRes = await fetch(`${baseUrl}/api/teams/10`, {
      headers: { Cookie: `st_session=${cookieUser1}` },
    });
    assert.equal(detailRes.status, 200);

    const membersRes = await fetch(`${baseUrl}/api/teams/10/members`, {
      headers: { Cookie: `st_session=${cookieUser1}` },
    });
    assert.equal(membersRes.status, 200);
    assert.equal((await membersRes.json()).members.length, 1);

    // 7. Existing Solo Task endpoint remains unaffected
    const soloRes = await fetch(`${baseUrl}/api/solo-tasks`, {
      headers: { Cookie: `st_session=${cookieUser1}` },
    });
    assert.equal(soloRes.status, 200);
    const soloBody = await soloRes.json();
    assert.equal(soloBody.ok, true);
    assert.equal(soloBody.tasks[0].id, 500);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Phase 1C-6C2B3 HTTP routes enforce Owner-only settings updates, team archival, pending conflicts, CSRF, and Team Leader preservation', async () => {
  const db = createRouteTestDb();
  // Add active Team Leader (user 2), active Team Member (user 3), pending invitation, and Team 20
  db.state.users.push({ id: 3, username: 'user3', display_name: 'User Three', timezone: 'UTC' });
  db.state.team_memberships.push(
    { id: 21, team_id: 10, user_id: 2, team_role: 'team_leader', status: 'active', added_by: 1, joined_at: new Date('2026-12-14T00:00:00.000Z') },
    { id: 22, team_id: 10, user_id: 3, team_role: 'team_member', status: 'active', added_by: 2, joined_at: new Date('2026-12-14T00:00:00.000Z') },
  );
  db.state.teams.push({
    id: 20,
    name: 'Team Beta',
    slug: 'team-beta',
    owner_user_id: 3,
    timezone: 'UTC',
    status: 'active',
    created_by: 3,
    created_at: new Date('2026-12-14T00:00:00.000Z'),
    updated_at: new Date('2026-12-14T00:00:00.000Z'),
    archived_at: null,
  });
  db.state.team_memberships.push({
    id: 23,
    team_id: 20,
    user_id: 3,
    team_role: 'team_leader',
    status: 'active',
    added_by: 3,
    joined_at: new Date('2026-12-14T00:00:00.000Z'),
  });
  db.state.team_invitations.push({
    id: 701,
    team_id: 10,
    invitee_email: 'pending@example.test',
    status: 'pending',
    responded_at: null,
  });

  const cookieOwner = 'A'.repeat(43);
  const cookieLeader = 'B'.repeat(43);
  const cookieMember = 'C'.repeat(43);
  const cookieAdmin = 'D'.repeat(43);

  const sessOwner = { id: 301, tokenHash: 'h-own-3', expiresAtMs: Date.now() + 60000 };
  const sessLeader = { id: 302, tokenHash: 'h-lead-3', expiresAtMs: Date.now() + 60000 };
  const sessMember = { id: 303, tokenHash: 'h-mem-3', expiresAtMs: Date.now() + 60000 };
  const sessAdmin = { id: 309, tokenHash: 'h-adm-3', expiresAtMs: Date.now() + 60000 };

  const activeUsersByCookie = {
    [cookieOwner]: { session: sessOwner, user: { id: 1, accountRole: 'standard_user', accountStatus: 'active', timezone: 'UTC' } },
    [cookieLeader]: { session: sessLeader, user: { id: 2, accountRole: 'standard_user', accountStatus: 'active', timezone: 'UTC' } },
    [cookieMember]: { session: sessMember, user: { id: 3, accountRole: 'standard_user', accountStatus: 'active', timezone: 'UTC' } },
    [cookieAdmin]: { session: sessAdmin, user: { id: 9, accountRole: 'system_admin', accountStatus: 'active', timezone: 'UTC' } },
  };

  const makeCsrf = (sess) =>
    issueCsrfToken(
      { context: 'sess', serverBoundSubject: buildSessionSubject(sess.id, sess.tokenHash) },
      TEST_SECURITY_CONFIG,
    ).token;

  const csrfOwner = makeCsrf(sessOwner);
  const csrfLeader = makeCsrf(sessLeader);
  const csrfMember = makeCsrf(sessMember);
  const csrfAdmin = makeCsrf(sessAdmin);

  const app = buildTestApp(db, activeUsersByCookie);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    // 1. Unauthenticated (401) and missing CSRF (403 CSRF_INVALID)
    assert.equal(
      (
        await fetch(`${baseUrl}/api/teams/10`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN },
          body: JSON.stringify({ name: 'Unauth' }),
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/teams/10/archive`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN },
          body: JSON.stringify({}),
        })
      ).status,
      401,
    );

    const missingCsrfPatch = await fetch(`${baseUrl}/api/teams/10`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieOwner}`,
      },
      body: JSON.stringify({ name: 'Missing CSRF' }),
    });
    assert.equal(missingCsrfPatch.status, 403);
    assert.equal((await missingCsrfPatch.json()).code, 'CSRF_INVALID');

    const missingCsrfArchive = await fetch(`${baseUrl}/api/teams/10/archive`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieOwner}`,
      },
      body: JSON.stringify({}),
    });
    assert.equal(missingCsrfArchive.status, 403);
    assert.equal((await missingCsrfArchive.json()).code, 'CSRF_INVALID');

    // 2. Authorization checks: Leader/Member -> 403 TEAM_OWNER_REQUIRED; Admin/cross-team -> 403 FORBIDDEN
    for (const [cookie, csrf] of [
      [cookieLeader, csrfLeader],
      [cookieMember, csrfMember],
    ]) {
      const patchRes = await fetch(`${baseUrl}/api/teams/10`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: TEST_ORIGIN,
          Cookie: `st_session=${cookie}`,
          'X-CSRF-Token': csrf,
        },
        body: JSON.stringify({ name: 'Forbidden Update' }),
      });
      assert.equal(patchRes.status, 403);
      assert.equal((await patchRes.json()).code, 'TEAM_OWNER_REQUIRED');

      const archRes = await fetch(`${baseUrl}/api/teams/10/archive`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: TEST_ORIGIN,
          Cookie: `st_session=${cookie}`,
          'X-CSRF-Token': csrf,
        },
        body: JSON.stringify({}),
      });
      assert.equal(archRes.status, 403);
      assert.equal((await archRes.json()).code, 'TEAM_OWNER_REQUIRED');
    }

    const adminPatch = await fetch(`${baseUrl}/api/teams/10`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieAdmin}`,
        'X-CSRF-Token': csrfAdmin,
      },
      body: JSON.stringify({ name: 'Admin Denied' }),
    });
    assert.equal(adminPatch.status, 403);
    assert.equal((await adminPatch.json()).code, 'FORBIDDEN');

    const crossTeamOwnerPatch = await fetch(`${baseUrl}/api/teams/20`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieOwner}`,
        'X-CSRF-Token': csrfOwner,
      },
      body: JSON.stringify({ name: 'Cross Team IDOR' }),
    });
    assert.equal(crossTeamOwnerPatch.status, 403);
    assert.equal((await crossTeamOwnerPatch.json()).code, 'FORBIDDEN');

    // 3. Request validation rejections (422)
    for (const badBody of [{}, { slug: 'hack-slug' }, { owner_user_id: 2 }, { extra: 1 }]) {
      const res = await fetch(`${baseUrl}/api/teams/10`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: TEST_ORIGIN,
          Cookie: `st_session=${cookieOwner}`,
          'X-CSRF-Token': csrfOwner,
        },
        body: JSON.stringify(badBody),
      });
      assert.equal(res.status, 422);
    }

    assert.equal(
      (
        await fetch(`${baseUrl}/api/teams/10/archive`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: TEST_ORIGIN,
            Cookie: `st_session=${cookieOwner}`,
            'X-CSRF-Token': csrfOwner,
          },
          body: JSON.stringify({ unexpected: true }),
        })
      ).status,
      422,
    );

    // 4. Owner updates team settings (200) while preserving immutable slug and existing Team Leader project permissions
    const patchSuccess = await fetch(`${baseUrl}/api/teams/10`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieOwner}`,
        'X-CSRF-Token': csrfOwner,
      },
      body: JSON.stringify({ name: 'Team Alpha Updated', timezone: 'Asia/Manila' }),
    });
    assert.equal(patchSuccess.status, 200);
    const patchBody = await patchSuccess.json();
    assert.equal(patchBody.team.name, 'Team Alpha Updated');
    assert.equal(patchBody.team.timezone, 'Asia/Manila');
    assert.equal(patchBody.team.slug, 'team-alpha');

    // Existing Team Leader operational route still succeeds
    const leaderProjectCreate = await fetch(`${baseUrl}/api/teams/10/projects`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieLeader}`,
        'X-CSRF-Token': csrfLeader,
      },
      body: JSON.stringify({ name: 'Leader Project Preserved' }),
    });
    assert.equal(leaderProjectCreate.status, 201);

    // 5. Pending task_requests & team_ownership_transfers block archival with 409
    db.state.task_requests.push({ id: 801, team_id: 10, status: 'pending' });
    const reqConflictRes = await fetch(`${baseUrl}/api/teams/10/archive`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieOwner}`,
        'X-CSRF-Token': csrfOwner,
      },
      body: JSON.stringify({}),
    });
    assert.equal(reqConflictRes.status, 409);
    assert.equal((await reqConflictRes.json()).code, 'TEAM_HAS_PENDING_REQUESTS');

    db.state.task_requests[0].status = 'approved';
    db.state.team_ownership_transfers.push({ id: 901, team_id: 10, status: 'pending' });
    const transferConflictRes = await fetch(`${baseUrl}/api/teams/10/archive`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieOwner}`,
        'X-CSRF-Token': csrfOwner,
      },
      body: JSON.stringify({}),
    });
    assert.equal(transferConflictRes.status, 409);
    assert.equal((await transferConflictRes.json()).code, 'TEAM_HAS_PENDING_OWNERSHIP_TRANSFER');

    // 6. Clean archive succeeds (200), revokes pending invitation, notifies active members, and blocks repeat/subsequent access
    db.state.team_ownership_transfers[0].status = 'cancelled';
    const archiveSuccess = await fetch(`${baseUrl}/api/teams/10/archive`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieOwner}`,
        'X-CSRF-Token': csrfOwner,
      },
      body: JSON.stringify({}),
    });
    assert.equal(archiveSuccess.status, 200);
    const archiveBody = await archiveSuccess.json();
    assert.equal(archiveBody.team.status, 'archived');
    assert.ok(archiveBody.team.archivedAt);
    assert.deepEqual(archiveBody.revokedInvitationIds, [701]);
    assert.equal(db.state.notifications.length, 3);

    const repeatArchive = await fetch(`${baseUrl}/api/teams/10/archive`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieOwner}`,
        'X-CSRF-Token': csrfOwner,
      },
      body: JSON.stringify({}),
    });
    assert.equal(repeatArchive.status, 409);
    assert.equal((await repeatArchive.json()).code, 'TEAM_ARCHIVED');

    assert.equal(
      (
        await fetch(`${baseUrl}/api/teams/10`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Origin: TEST_ORIGIN,
            Cookie: `st_session=${cookieOwner}`,
            'X-CSRF-Token': csrfOwner,
          },
          body: JSON.stringify({ name: 'Post Archive' }),
        })
      ).status,
      409,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
