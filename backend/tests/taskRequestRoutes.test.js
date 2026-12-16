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
const { createSoloTaskController } = require('../src/controllers/soloTaskController');
const { createSoloTaskRouter } = require('../src/routes/soloTaskRoutes');
const {
  createCollaborativeTaskController,
} = require('../src/controllers/collaborativeTaskController');
const {
  createCollaborativeTaskRouter,
} = require('../src/routes/collaborativeTaskRoutes');
const {
  createTaskRequestController,
} = require('../src/controllers/taskRequestController');
const {
  createTaskRequestRouter,
} = require('../src/routes/taskRequestRoutes');

const {
  getProjectDetails,
  listTeamProjects,
} = require('../src/services/projectService');
const { listSoloTasks } = require('../src/services/soloTaskService');
const {
  getCollaborativeTaskById,
  listProjectTasks,
  listTeamTasks,
} = require('../src/services/collaborativeTaskService');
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
      { id: 5, username: 'colead', display_name: 'Co-Leader', timezone: 'UTC', account_status: 'active' },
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
        created_at: new Date(),
        updated_at: new Date(),
      },
    ],
    team_memberships: [
      { id: 21, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active' },
      { id: 22, team_id: 10, user_id: 2, team_role: 'team_leader', status: 'active' },
      { id: 23, team_id: 10, user_id: 3, team_role: 'team_member', status: 'active' },
      { id: 24, team_id: 10, user_id: 4, team_role: 'team_member', status: 'active' },
      { id: 25, team_id: 10, user_id: 5, team_role: 'team_member', status: 'active' },
    ],
    co_leader_delegations: [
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
        description: null,
        timezone: 'Asia/Manila',
        status: 'active',
        created_by: 2,
        created_at: new Date(),
        updated_at: new Date(),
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
      {
        id: 203,
        project_id: 101,
        team_id: 10,
        team_membership_id: 25,
        user_id: 5,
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
        title: 'Solo Task Preserved',
        description: null,
        priority: 'medium',
        workflow_status: 'pending',
        progress_percent: 0,
        due_date: null,
        created_by: 2,
        is_archived: 0,
        created_at: new Date(),
        updated_at: new Date(),
      },
      {
        id: 600,
        scope_type: 'project',
        solo_workspace_id: null,
        team_id: 10,
        project_id: 101,
        title: 'Atlas API Contract',
        description: null,
        priority: 'medium',
        workflow_status: 'in_progress',
        progress_percent: 50,
        due_date: '2026-12-20',
        created_by: 2,
        source_request_id: null,
        is_archived: 0,
        archived_at: null,
        archived_by: null,
        created_at: new Date(),
        updated_at: new Date(),
      },
    ],
    task_assignments: [
      {
        id: 1,
        task_id: 600,
        task_scope_type: 'project',
        assignee_user_id: 4,
        assigned_by: 2,
        is_current: 1,
        assigned_at: new Date(),
      },
    ],
    task_completion_events: [],
    task_reopen_events: [],
    task_requests: [],
    approval_decisions: [],
    task_audit_logs: [],
    notifications: [],
    nextIds: {
      tasks: 601,
      task_assignments: 2,
      task_requests: 1,
      approval_decisions: 1,
      task_audit_logs: 1,
      notifications: 1,
    },
  };

  function cloneState(src) {
    const out = { nextIds: { ...src.nextIds } };
    for (const k of Object.keys(src)) {
      if (k !== 'nextIds') out[k] = src[k].map(cloneRow);
    }
    return out;
  }

  function commitState(nextState) {
    for (const k of Object.keys(nextState)) {
      state[k] =
        k === 'nextIds'
          ? { ...nextState.nextIds }
          : nextState[k].map(cloneRow);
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
          const nextId = targetState.nextIds[baseTable] || 1;
          targetState.nextIds[baseTable] = nextId + 1;
          if (!('id' in row)) row.id = nextId;
          row.created_at = row.created_at || now;
          if (baseTable === 'tasks') row.updated_at = row.updated_at || now;
          if (baseTable === 'approval_decisions') {
            row.decided_at = row.decided_at || now;
          }
          if (baseTable === 'task_assignments') {
            row.assigned_at = row.assigned_at || now;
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

    return Object.assign((tbl) => makeQuery(tbl), {
      fn: { now: () => ({ __now: true }) },
      async raw() {
        return [[]];
      },
      async transaction(callback) {
        const txState = cloneState(targetState);
        const trx = buildHandle(txState);
        const result = await callback(trx);
        commitState(txState);
        return result;
      },
    });
  }

  return buildHandle(state);
}

function createRouteTestHarness({ db, activeUsersByCookie }) {
  const app = express();
  app.use(cookiePreParserMiddleware());
  app.use(express.json());

  const resolveSessionFn = async (req) => {
    const token = req.cookies?.st_session;
    const entry = token ? activeUsersByCookie[token] : null;
    if (!entry) return { status: 'missing', session: null, user: null };
    return { status: 'active', session: entry.session, user: entry.user };
  };

  const requireAuthFn = () => createRequireAuth(resolveSessionFn);
  const requireCsrfFn = (ctx) =>
    createRequireCsrf(ctx, {
      resolveSessionFn,
      securityConfig: TEST_SECURITY_CONFIG,
    });

  const projectController = createProjectController({
    getProjectDetails: (args) => getProjectDetails(args, { dbOverride: db }),
    listTeamProjects: (args) => listTeamProjects(args, { dbOverride: db }),
  });

  const soloController = createSoloTaskController({
    listSoloTasks: (args) => listSoloTasks(args, { dbOverride: db }),
  });

  const collabController = createCollaborativeTaskController({
    listTeamTasks: (args) => listTeamTasks(args, { dbOverride: db }),
    listProjectTasks: (args) => listProjectTasks(args, { dbOverride: db }),
    getCollaborativeTaskById: (args) =>
      getCollaborativeTaskById(args, { dbOverride: db }),
  });

  const requestController = createTaskRequestController({
    submitTeamTaskRequest: (args) =>
      submitTeamTaskRequest(args, { dbOverride: db }),
    submitProjectTaskRequest: (args) =>
      submitProjectTaskRequest(args, { dbOverride: db }),
    listTeamTaskRequests: (args) =>
      listTeamTaskRequests(args, { dbOverride: db }),
    listProjectTaskRequests: (args) =>
      listProjectTaskRequests(args, { dbOverride: db }),
    getTaskRequestById: (args) => getTaskRequestById(args, { dbOverride: db }),
    approveTaskRequest: (args) => approveTaskRequest(args, { dbOverride: db }),
    rejectTaskRequest: (args) => rejectTaskRequest(args, { dbOverride: db }),
    cancelTaskRequest: (args) => cancelTaskRequest(args, { dbOverride: db }),
  });

  app.use(
    '/api/solo-tasks',
    createSoloTaskRouter({ controller: soloController, requireAuthFn, requireCsrfFn }),
  );
  app.use(
    '/api/projects',
    createProjectRouter({ controller: projectController, requireAuthFn, requireCsrfFn }),
  );
  app.use(
    '/api',
    createCollaborativeTaskRouter({
      controller: collabController,
      requireAuthFn,
      requireCsrfFn,
    }),
  );
  app.use(
    '/api',
    createTaskRequestRouter({
      controller: requestController,
      requireAuthFn,
      requireCsrfFn,
    }),
  );

  return app;
}

async function requestJson(baseUrl, { method, path, headers = {}, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

test('Task Request HTTP routes enforce auth, CSRF, RBAC, and complete lifecycle compatibility', async () => {
  const db = createRouteTestDb();

  const leaderCookie = 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
  const plCookie = 'PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP';
  const aliceCookie = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const coLeadCookie = 'LLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLL';
  const outsiderCookie = 'OOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOO';

  const makeSess = (id, hash) => ({
    id,
    tokenHash: hash,
    expiresAtMs: Date.now() + 60_000,
  });

  const sessLeader = makeSess(102, 'h-leader');
  const sessPl = makeSess(103, 'h-pl');
  const sessAlice = makeSess(104, 'h-alice');
  const sessCoLead = makeSess(105, 'h-colead');
  const sessOutsider = makeSess(109, 'h-outsider');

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
    [coLeadCookie]: {
      session: sessCoLead,
      user: { id: 5, accountRole: 'standard_user', accountStatus: 'active', emailVerified: true },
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
  const plCsrf = makeCsrf(sessPl);
  const aliceCsrf = makeCsrf(sessAlice);
  const coLeadCsrf = makeCsrf(sessCoLead);

  const app = createRouteTestHarness({ db, activeUsersByCookie });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Unauthenticated access rejected
    const unauth = await requestJson(baseUrl, {
      method: 'GET',
      path: '/api/teams/10/task-requests',
    });
    assert.equal(unauth.status, 401);

    // 2. Missing CSRF rejected
    const noCsrf = await requestJson(baseUrl, {
      method: 'POST',
      path: '/api/projects/101/task-requests',
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${aliceCookie}`,
      },
      body: {
        requestType: 'task_creation',
        requesterReason: 'Missing CSRF check',
        payload: { title: 'Test' },
      },
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.body.code, 'CSRF_INVALID');

    // 3. Alice submits project task_creation request -> Project Leader approves
    const createdReq = await requestJson(baseUrl, {
      method: 'POST',
      path: '/api/projects/101/task-requests',
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${aliceCookie}`,
        'X-CSRF-Token': aliceCsrf,
      },
      body: {
        requestType: 'task_creation',
        requesterReason: 'Create API documentation task',
        payload: {
          title: 'Atlas Docs',
          priority: 'high',
          dueDate: '2026-12-27',
        },
      },
    });
    assert.equal(createdReq.status, 201);
    const reqId = createdReq.body.request.id;

    // Outsider denied detail read
    const outsiderRead = await requestJson(baseUrl, {
      method: 'GET',
      path: `/api/task-requests/${reqId}`,
      headers: { Cookie: `st_session=${outsiderCookie}` },
    });
    assert.equal(outsiderRead.status, 403);

    // Project Leader approves via HTTP
    const approved = await requestJson(baseUrl, {
      method: 'POST',
      path: `/api/task-requests/${reqId}/approve`,
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${plCookie}`,
        'X-CSRF-Token': plCsrf,
      },
      body: { decisionNotes: 'Approved' },
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.request.status, 'approved');
    assert.ok(approved.body.task.id > 0);
    assert.equal(approved.body.task.sourceRequestId, reqId);

    // 4. Alice submits project reassignment on task 600 -> Co-Leader approves via HTTP
    const reassignReq = await requestJson(baseUrl, {
      method: 'POST',
      path: '/api/projects/101/task-requests',
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${aliceCookie}`,
        'X-CSRF-Token': aliceCsrf,
      },
      body: {
        requestType: 'task_reassignment',
        taskId: 600,
        requesterReason: 'Handing over to Co-Leader',
        payload: { assigneeUserId: 5 },
      },
    });
    assert.equal(reassignReq.status, 201);

    const coLeadApproved = await requestJson(baseUrl, {
      method: 'POST',
      path: `/api/task-requests/${reassignReq.body.request.id}/approve`,
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${coLeadCookie}`,
        'X-CSRF-Token': coLeadCsrf,
      },
      body: {},
    });
    assert.equal(coLeadApproved.status, 200);
    assert.equal(
      coLeadApproved.body.request.approvalDecision.authoritySource,
      'co_leader_delegation',
    );
    assert.equal(coLeadApproved.body.task.assignee.userId, 5);

    // 5. Team-scoped task_creation request: Alice submits & cancels before decision; second request rejected by Leader
    const cancelTarget = await requestJson(baseUrl, {
      method: 'POST',
      path: '/api/teams/10/task-requests',
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${aliceCookie}`,
        'X-CSRF-Token': aliceCsrf,
      },
      body: {
        requestType: 'task_creation',
        requesterReason: 'Temporary request',
        payload: { title: 'Temporary Team Task' },
      },
    });
    assert.equal(cancelTarget.status, 201);

    const cancelled = await requestJson(baseUrl, {
      method: 'POST',
      path: `/api/task-requests/${cancelTarget.body.request.id}/cancel`,
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${aliceCookie}`,
        'X-CSRF-Token': aliceCsrf,
      },
      body: { reason: 'Withdrawn by requester' },
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.request.status, 'cancelled');
    assert.equal(cancelled.body.request.approvalDecision, null);

    const rejectTarget = await requestJson(baseUrl, {
      method: 'POST',
      path: '/api/teams/10/task-requests',
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${aliceCookie}`,
        'X-CSRF-Token': aliceCsrf,
      },
      body: {
        requestType: 'task_creation',
        requesterReason: 'Out of scope idea',
        payload: { title: 'Unneeded Team Work' },
      },
    });
    const rejected = await requestJson(baseUrl, {
      method: 'POST',
      path: `/api/task-requests/${rejectTarget.body.request.id}/reject`,
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${leaderCookie}`,
        'X-CSRF-Token': leaderCsrf,
      },
      body: { decisionNotes: 'Not needed this sprint' },
    });
    assert.equal(rejected.status, 200);
    assert.equal(rejected.body.request.status, 'rejected');

    // 6. Existing collaborative tasks, project, and solo routes remain operational
    const projectTasks = await requestJson(baseUrl, {
      method: 'GET',
      path: '/api/projects/101/tasks',
      headers: { Cookie: `st_session=${plCookie}` },
    });
    assert.equal(projectTasks.status, 200);
    assert.equal(projectTasks.body.tasks.length, 2);

    const soloList = await requestJson(baseUrl, {
      method: 'GET',
      path: '/api/solo-tasks',
      headers: { Cookie: `st_session=${leaderCookie}` },
    });
    assert.equal(soloList.status, 200);
    assert.equal(soloList.body.tasks[0].id, 500);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
