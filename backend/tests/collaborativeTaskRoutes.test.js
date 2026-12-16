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
const { createSoloTaskController } = require('../src/controllers/soloTaskController');
const { createSoloTaskRouter } = require('../src/routes/soloTaskRoutes');
const {
  createCollaborativeTaskController,
} = require('../src/controllers/collaborativeTaskController');
const {
  createCollaborativeTaskRouter,
} = require('../src/routes/collaborativeTaskRoutes');

const { createTeam, getTeamDetails, listTeamMembers, listTeams } = require('../src/services/teamService');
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
const {
  addProjectMember,
  changeProjectMemberRole,
  listProjectMembers,
  removeProjectMember,
} = require('../src/services/projectMembershipService');
const { createSoloTask, listSoloTasks } = require('../src/services/soloTaskService');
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
      { id: 3, username: 'projlead', display_name: 'Project Leader', timezone: 'UTC', account_status: 'active' },
      { id: 4, username: 'alice', display_name: 'Alice', timezone: 'UTC', account_status: 'active' },
      { id: 9, username: 'outsider', display_name: 'Outsider', timezone: 'UTC', account_status: 'active' },
    ],
    solo_workspaces: [{ id: 100, owner_user_id: 2, name: 'Personal', timezone: 'UTC' }],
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
        name: 'Alpha Project',
        description: 'Collaborative',
        timezone: 'Asia/Manila',
        status: 'active',
        created_by: 2,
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
    ],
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
        created_by: 2,
        is_archived: 0,
        archived_at: null,
        archived_by: null,
        completed_at: null,
        completed_by: null,
        created_at: new Date('2026-12-10T00:00:00.000Z'),
        updated_at: new Date('2026-12-10T00:00:00.000Z'),
      },
    ],
    task_assignments: [],
    task_dependencies: [],
    task_completion_events: [],
    task_reopen_events: [],
    task_requests: [],
    approval_decisions: [],
    task_audit_logs: [],
    notifications: [],
    nextIds: {
      tasks: 501,
      task_assignments: 1,
      task_completion_events: 1,
      task_reopen_events: 1,
      task_audit_logs: 1,
      notifications: 1,
    },
  };

  function cloneState(src) {
    const out = { nextIds: { ...src.nextIds } };
    for (const [k, v] of Object.entries(src)) {
      if (k !== 'nextIds') out[k] = v.map(cloneRow);
    }
    return out;
  }

  function commitState(next) {
    for (const [k, v] of Object.entries(next)) {
      state[k] = k === 'nextIds' ? { ...v } : v.map(cloneRow);
    }
  }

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
          if (p.type === 'eq') {
            return getVal(row, p.col) === p.val;
          }
          if (p.type === 'in') {
            return p.values.includes(getVal(row, p.col));
          }
          if (p.type === 'neq') {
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
          return q;
        },
        async first() {
          return runRows()[0];
        },
        async insert(payload) {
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
          targetState[baseTable].push(row);
          return [row.id];
        },
        async update(patch) {
          const now = new Date();
          const rows = runRows();
          for (const r of rows) {
            const target = targetState[baseTable].find((x) => x.id === r.id);
            if (!target) continue;
            for (const [k, v] of Object.entries(patch)) {
              target[k] = v && v.__now ? now : v;
            }
          }
          return rows.length;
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

    return Object.assign((tbl) => makeQuery(tbl), {
      fn: { now: () => ({ __now: true }) },
      async raw() {
        return [[]];
      },
      async transaction(callback) {
        const next = cloneState(targetState);
        const trx = buildHandle(next);
        const result = await callback(trx);
        commitState(next);
        return result;
      },
    });
  }

  const handle = buildHandle(state);
  handle._state = state;
  return handle;
}

function createRouteTestHarness({ db, activeUsersByCookie }) {
  const resolveSessionFn = async (req) => {
    const rawCookie = req.cookies?.st_session;
    const entry = rawCookie ? activeUsersByCookie[rawCookie] : null;
    if (!entry) {
      return { status: 'missing', session: null, user: null };
    }
    return { status: 'active', session: entry.session, user: entry.user };
  };

  const requireAuthFn = () => createRequireAuth(resolveSessionFn);
  const requireCsrfFn = (ctx) =>
    createRequireCsrf(ctx, {
      resolveSessionFn,
      securityConfig: TEST_SECURITY_CONFIG,
    });

  const teamRouter = createTeamRouter({
    controller: createTeamController(
      {
        createTeam: (p) => createTeam(p, { dbOverride: db }),
        listTeams: (p) => listTeams(p, { dbOverride: db }),
        getTeamDetails: (p) => getTeamDetails(p, { dbOverride: db }),
        listTeamMembers: (p) => listTeamMembers(p, { dbOverride: db }),
      },
      {
        appointInitialTeamLeader: (p) => appointInitialTeamLeader(p, { dbOverride: db }),
        issueTeamInvitation: (p) => issueTeamInvitation(p, { dbOverride: db }),
        listTeamInvitations: (p) => listTeamInvitations(p, { dbOverride: db }),
        revokeTeamInvitation: (p) => revokeTeamInvitation(p, { dbOverride: db }),
      },
      {
        changeTeamMemberRole: (p) => changeTeamMemberRole(p, { dbOverride: db }),
        removeTeamMember: (p) => removeTeamMember(p, { dbOverride: db }),
        leaveTeam: (p) => leaveTeam(p, { dbOverride: db }),
      },
      {
        createProject: (p) => createProject(p, { dbOverride: db }),
        listTeamProjects: (p) => listTeamProjects(p, { dbOverride: db }),
      },
    ),
    requireAuthFn,
    requireCsrfFn,
  });

  const projectRouter = createProjectRouter({
    controller: createProjectController(
      {
        getProjectDetails: (p) => getProjectDetails(p, { dbOverride: db }),
        updateProject: (p) => updateProject(p, { dbOverride: db }),
        archiveProject: (p) => archiveProject(p, { dbOverride: db }),
      },
      {
        listProjectMembers: (p) => listProjectMembers(p, { dbOverride: db }),
        addProjectMember: (p) => addProjectMember(p, { dbOverride: db }),
        changeProjectMemberRole: (p) => changeProjectMemberRole(p, { dbOverride: db }),
        removeProjectMember: (p) => removeProjectMember(p, { dbOverride: db }),
      },
    ),
    requireAuthFn,
    requireCsrfFn,
  });

  const collaborativeTaskRouter = createCollaborativeTaskRouter({
    controller: createCollaborativeTaskController({
      createTeamTask: (p) => createTeamTask(p, { dbOverride: db }),
      createProjectTask: (p) => createProjectTask(p, { dbOverride: db }),
      listTeamTasks: (p) => listTeamTasks(p, { dbOverride: db }),
      listProjectTasks: (p) => listProjectTasks(p, { dbOverride: db }),
      getCollaborativeTaskById: (p) => getCollaborativeTaskById(p, { dbOverride: db }),
      updateCollaborativeTaskDetails: (p) =>
        updateCollaborativeTaskDetails(p, { dbOverride: db }),
      reassignCollaborativeTask: (p) => reassignCollaborativeTask(p, { dbOverride: db }),
      updateCollaborativeTaskProgress: (p) =>
        updateCollaborativeTaskProgress(p, { dbOverride: db }),
      completeCollaborativeTask: (p) => completeCollaborativeTask(p, { dbOverride: db }),
      reopenCollaborativeTask: (p) => reopenCollaborativeTask(p, { dbOverride: db }),
      archiveCollaborativeTask: (p) => archiveCollaborativeTask(p, { dbOverride: db }),
      restoreCollaborativeTask: (p) => restoreCollaborativeTask(p, { dbOverride: db }),
    }),
    requireAuthFn,
    requireCsrfFn,
  });

  const soloTaskRouter = createSoloTaskRouter({
    controller: createSoloTaskController({
      listSoloTasks: (p) => listSoloTasks(p, { dbOverride: db }),
      createSoloTask: (p) => createSoloTask(p, { dbOverride: db }),
    }),
    requireAuthFn,
    requireCsrfFn,
  });

  const app = express();
  app.use(cookiePreParserMiddleware({ isProduction: false }));
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/solo-tasks', soloTaskRouter);
  app.use('/api/teams', teamRouter);
  app.use('/api/projects', projectRouter);
  app.use('/api', collaborativeTaskRouter);

  return app;
}

async function requestJson(baseUrl, { method, path, headers = {}, body = null }) {
  const payload = body === null ? null : JSON.stringify(body);
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(payload ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: payload,
  });
  const text = await res.text();
  return {
    status: res.status,
    body: text ? JSON.parse(text) : null,
  };
}

test('Collaborative Task HTTP routes enforce auth, CSRF, RBAC, lifecycle transitions, IDOR protection, and Solo route compatibility', async () => {
  const db = createRouteTestDb();
  const leaderCookie = 'L'.repeat(43);
  const plCookie = 'P'.repeat(43);
  const aliceCookie = 'A'.repeat(43);
  const outsiderCookie = 'O'.repeat(43);

  const sessLeader = {
    id: 102,
    tokenHash: 'h-leader',
    expiresAtMs: Date.now() + 60000,
  };
  const sessPl = {
    id: 103,
    tokenHash: 'h-pl',
    expiresAtMs: Date.now() + 60000,
  };
  const sessAlice = {
    id: 104,
    tokenHash: 'h-alice',
    expiresAtMs: Date.now() + 60000,
  };
  const sessOutsider = {
    id: 109,
    tokenHash: 'h-outsider',
    expiresAtMs: Date.now() + 60000,
  };

  const activeUsersByCookie = {
    [leaderCookie]: {
      session: sessLeader,
      user: { id: 2, accountRole: 'standard_user', accountStatus: 'active', emailVerified: true },
    },
    [plCookie]: {
      session: sessPl,
      user: { id: 3, accountRole: 'standard_user', accountStatus: 'active', emailVerified: true },
    },
    [aliceCookie]: {
      session: sessAlice,
      user: { id: 4, accountRole: 'standard_user', accountStatus: 'active', emailVerified: true },
    },
    [outsiderCookie]: {
      session: sessOutsider,
      user: { id: 9, accountRole: 'standard_user', accountStatus: 'active', emailVerified: true },
    },
  };

  const makeCsrf = (sess) =>
    issueCsrfToken(
      {
        context: 'sess',
        serverBoundSubject: buildSessionSubject(sess.id, sess.tokenHash),
      },
      TEST_SECURITY_CONFIG,
    ).token;

  const leaderCsrf = makeCsrf(sessLeader);
  const aliceCsrf = makeCsrf(sessAlice);

  const app = createRouteTestHarness({ db, activeUsersByCookie });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Unauthenticated read -> 401
    const unauth = await requestJson(baseUrl, {
      method: 'GET',
      path: '/api/teams/10/tasks',
    });
    assert.equal(unauth.status, 401);

    // 2. Missing CSRF on collaborative task mutation -> 403
    const missingCsrf = await requestJson(baseUrl, {
      method: 'POST',
      path: '/api/teams/10/tasks',
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${leaderCookie}`,
      },
      body: { title: 'Blocked CSRF' },
    });
    assert.equal(missingCsrf.status, 403);
    assert.equal(missingCsrf.body.code, 'CSRF_INVALID');

    // 3. Team Leader creates a Project task assigned to Alice (user 4)
    const createdProj = await requestJson(baseUrl, {
      method: 'POST',
      path: '/api/projects/101/tasks',
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${leaderCookie}`,
        'X-CSRF-Token': leaderCsrf,
      },
      body: {
        title: 'Build API Endpoints',
        description: 'Deliver Phase 4A API',
        priority: 'high',
        dueDate: '2026-12-22',
        assigneeUserId: 4,
      },
    });
    assert.equal(createdProj.status, 201);
    assert.equal(createdProj.body.ok, true);
    const taskId = createdProj.body.task.id;
    assert.equal(createdProj.body.task.assignee.userId, 4);

    // 4. Scoped listing and outsider IDOR denial
    const projectList = await requestJson(baseUrl, {
      method: 'GET',
      path: '/api/projects/101/tasks?priority=high',
      headers: { Cookie: `st_session=${plCookie}` },
    });
    assert.equal(projectList.status, 200);
    assert.equal(projectList.body.tasks.length, 1);

    const outsiderGet = await requestJson(baseUrl, {
      method: 'GET',
      path: `/api/collaborative-tasks/${taskId}`,
      headers: { Cookie: `st_session=${outsiderCookie}` },
    });
    assert.equal(outsiderGet.status, 403);

    // 5. Solo task ID on collaborative endpoint returns 404
    const soloViaCollab = await requestJson(baseUrl, {
      method: 'GET',
      path: '/api/collaborative-tasks/500',
      headers: { Cookie: `st_session=${leaderCookie}` },
    });
    assert.equal(soloViaCollab.status, 404);

    // 6. Update details, progress, complete, reopen, archive, restore lifecycle
    const updatedDetails = await requestJson(baseUrl, {
      method: 'PATCH',
      path: `/api/collaborative-tasks/${taskId}`,
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${leaderCookie}`,
        'X-CSRF-Token': leaderCsrf,
      },
      body: { title: 'Build Phase 4A Endpoints' },
    });
    assert.equal(updatedDetails.status, 200);
    assert.equal(updatedDetails.body.task.title, 'Build Phase 4A Endpoints');

    const progressUpdate = await requestJson(baseUrl, {
      method: 'PATCH',
      path: `/api/collaborative-tasks/${taskId}/progress`,
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${aliceCookie}`,
        'X-CSRF-Token': aliceCsrf,
      },
      body: { progress: 80 },
    });
    assert.equal(progressUpdate.status, 200);
    assert.equal(progressUpdate.body.task.status, 'in_progress');
    assert.equal(progressUpdate.body.task.progress, 80);

    const completed = await requestJson(baseUrl, {
      method: 'POST',
      path: `/api/collaborative-tasks/${taskId}/complete`,
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${aliceCookie}`,
        'X-CSRF-Token': aliceCsrf,
      },
    });
    assert.equal(completed.status, 200);
    assert.equal(completed.body.task.status, 'completed');
    assert.equal(completed.body.task.progress, 100);
    assert.equal(completed.body.task.completionHistory[0].assigneeUserIdAtCompletion, 4);

    const reopened = await requestJson(baseUrl, {
      method: 'POST',
      path: `/api/collaborative-tasks/${taskId}/reopen`,
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${aliceCookie}`,
        'X-CSRF-Token': aliceCsrf,
      },
      body: { progress: 70, reason: 'Add restore route test coverage' },
    });
    assert.equal(reopened.status, 200);
    assert.equal(reopened.body.task.status, 'in_progress');
    assert.equal(reopened.body.task.progress, 70);
    assert.equal(reopened.body.task.dueDate, '2026-12-22');

    const reassigned = await requestJson(baseUrl, {
      method: 'PATCH',
      path: `/api/collaborative-tasks/${taskId}/assignee`,
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${leaderCookie}`,
        'X-CSRF-Token': leaderCsrf,
      },
      body: { assigneeUserId: 3, reason: 'PL final signoff' },
    });
    assert.equal(reassigned.status, 200);
    assert.equal(reassigned.body.task.assignee.userId, 3);

    const archived = await requestJson(baseUrl, {
      method: 'POST',
      path: `/api/collaborative-tasks/${taskId}/archive`,
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${leaderCookie}`,
        'X-CSRF-Token': leaderCsrf,
      },
    });
    assert.equal(archived.status, 200);
    assert.equal(archived.body.task.isArchived, true);

    const restored = await requestJson(baseUrl, {
      method: 'POST',
      path: `/api/collaborative-tasks/${taskId}/restore`,
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${leaderCookie}`,
        'X-CSRF-Token': leaderCsrf,
      },
    });
    assert.equal(restored.status, 200);
    assert.equal(restored.body.task.isArchived, false);

    // 7. Existing Team, Project & Solo Task routes remain completely intact
    const existingTeams = await requestJson(baseUrl, {
      method: 'GET',
      path: '/api/teams/10/projects',
      headers: { Cookie: `st_session=${leaderCookie}` },
    });
    assert.equal(existingTeams.status, 200);
    assert.equal(existingTeams.body.projects.length, 1);

    const soloList = await requestJson(baseUrl, {
      method: 'GET',
      path: '/api/solo-tasks',
      headers: { Cookie: `st_session=${leaderCookie}` },
    });
    assert.equal(soloList.status, 200);
    assert.equal(soloList.body.tasks.length, 1);
    assert.equal(soloList.body.tasks[0].id, 500);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
