const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const { cookiePreParserMiddleware } = require('../src/middleware/cookiePreParserMiddleware');
const { createRequireAuth } = require('../src/middleware/authMiddleware');
const { createRequireCsrf } = require('../src/middleware/csrfMiddleware');
const { buildSessionSubject, issueCsrfToken } = require('../src/services/csrfService');
const { createSoloTaskController } = require('../src/controllers/soloTaskController');
const { createSoloTaskRouter } = require('../src/routes/soloTaskRoutes');
const {
  archiveSoloTask,
  completeSoloTask,
  createSoloTask,
  getSoloTaskById,
  listSoloTasks,
  reopenSoloTask,
  updateSoloTaskDetails,
  updateSoloTaskProgress,
} = require('../src/services/soloTaskService');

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

function createRouteTestHarness({ db, activeUsersBySessionCookie }) {
  const resolveSessionFn = async (req) => {
    const rawCookie = req.cookies?.st_session;
    const entry = rawCookie ? activeUsersBySessionCookie[rawCookie] : null;
    if (!entry) {
      return { status: 'missing', session: null, user: null };
    }
    return {
      status: 'active',
      session: entry.session,
      user: entry.user,
    };
  };

  const serviceBoundToFakeDb = {
    listSoloTasks: (params) => listSoloTasks(params, { dbOverride: db }),
    getSoloTaskById: (params) => getSoloTaskById(params, { dbOverride: db }),
    createSoloTask: (params) => createSoloTask(params, { dbOverride: db }),
    updateSoloTaskDetails: (params) =>
      updateSoloTaskDetails(params, { dbOverride: db }),
    updateSoloTaskProgress: (params) =>
      updateSoloTaskProgress(params, { dbOverride: db }),
    completeSoloTask: (params) => completeSoloTask(params, { dbOverride: db }),
    reopenSoloTask: (params) => reopenSoloTask(params, { dbOverride: db }),
    archiveSoloTask: (params) => archiveSoloTask(params, { dbOverride: db }),
  };

  const controller = createSoloTaskController(serviceBoundToFakeDb);
  const router = createSoloTaskRouter({
    controller,
    requireAuthFn: () => createRequireAuth(resolveSessionFn),
    requireCsrfFn: (ctx) =>
      createRequireCsrf(ctx, {
        resolveSessionFn,
        securityConfig: TEST_SECURITY_CONFIG,
      }),
  });

  const app = express();
  app.use(cookiePreParserMiddleware({ isProduction: false }));
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/solo-tasks', router);
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const isInvalidJson =
      err instanceof SyntaxError && err.status === 400 && 'body' in err;
    return res.status(isInvalidJson ? 400 : 500).json({
      ok: false,
      code: isInvalidJson ? 'INVALID_JSON' : 'INTERNAL_SERVER_ERROR',
      message: isInvalidJson ? 'Malformed JSON payload.' : 'Unexpected server error.',
    });
  });

  return app;
}

function makeInMemoryRouteDb() {
  const state = {
    solo_workspaces: [
      { id: 10, owner_user_id: 1, name: 'Personal Workspace', timezone: 'UTC' },
      { id: 20, owner_user_id: 2, name: 'Other Workspace', timezone: 'UTC' },
    ],
    users: [
      { id: 1, display_name: 'Solo One' },
      { id: 2, display_name: 'Solo Two' },
    ],
    tasks: [],
    task_dependencies: [],
    task_completion_events: [],
    task_reopen_events: [],
  };
  let nextTaskId = 1;
  let nextCompletionId = 1;
  let nextReopenId = 1;

  function makeQuery(tableSpec) {
    const [baseTable] = String(tableSpec).trim().split(/\s+as\s+/i);
    const alias =
      /\s+as\s+([^\s]+)$/i.exec(String(tableSpec).trim())?.[1] || baseTable;
    const predicates = [];
    const joins = [];

    function runRows() {
      let rows = (state[baseTable] || []).map((r) => {
        const copy = { ...r };
        for (const [k, v] of Object.entries(r)) {
          copy[`${alias}.${k}`] = v;
        }
        return copy;
      });

      for (const j of joins) {
        const joinSource = state[j.tbl] || [];
        const readSide = (lRow, rRow, colExpr) => {
          if (colExpr.startsWith(`${j.alias}.`)) {
            return rRow[colExpr.slice(j.alias.length + 1)];
          }
          return lRow[colExpr] ?? lRow[colExpr.split('.').pop()];
        };
        const nextRows = [];
        for (const l of rows) {
          const matches = joinSource.filter(
            (r) => readSide(l, r, j.leftCol) === readSide(l, r, j.rightCol),
          );
          if (matches.length > 0) {
            for (const m of matches) {
              const merged = { ...l };
              for (const [k, v] of Object.entries(m)) {
                merged[`${j.alias}.${k}`] = v;
              }
              nextRows.push(merged);
            }
          } else if (j.type === 'left') {
            nextRows.push({ ...l });
          }
        }
        rows = nextRows;
      }

      return rows.filter((row) =>
        predicates.every((p) => {
          if (p.type === 'eqObj') {
            return Object.entries(p.obj).every(([k, v]) => row[k] === v);
          }
          if (p.type === 'in') {
            const val = row[p.col] ?? row[p.col.split('.').pop()];
            return p.vals.includes(val);
          }
          if (p.type === 'neq') {
            const val = row[p.col] ?? row[p.col.split('.').pop()];
            return val !== p.val;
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
      where(arg1) {
        if (typeof arg1 === 'object' && arg1 !== null) {
          predicates.push({ type: 'eqObj', obj: arg1 });
        }
        return q;
      },
      whereIn(col, vals) {
        predicates.push({ type: 'in', col, vals });
        return q;
      },
      whereNot(col, val) {
        predicates.push({ type: 'neq', col, val });
        return q;
      },
      orderBy() {
        return q;
      },
      forUpdate() {
        return q;
      },
      async first() {
        const rows = await q;
        return rows[0];
      },
      async insert(payload) {
        const now = new Date();
        if (baseTable === 'tasks') {
          const id = nextTaskId++;
          state.tasks.push({ ...payload, id, created_at: now, updated_at: now });
          return [id];
        }
        if (baseTable === 'task_completion_events') {
          const id = nextCompletionId++;
          state.task_completion_events.push({ ...payload, id, completed_at: now });
          return [id];
        }
        if (baseTable === 'task_reopen_events') {
          const id = nextReopenId++;
          state.task_reopen_events.push({ ...payload, id, reopened_at: now });
          return [id];
        }
        return [1];
      },
      async update(patch) {
        const now = new Date();
        const rows = runRows();
        for (const r of rows) {
          const target = state[baseTable].find((x) => x.id === r.id);
          if (!target) continue;
          for (const [k, v] of Object.entries(patch)) {
            target[k] = v && v.__now ? now : v;
          }
        }
        return rows.length;
      },
      then(resolve) {
        const rows = runRows().map((r) => {
          const clean = { ...r };
          if (baseTable === 'task_completion_events') {
            clean.completed_by_name = r['u.display_name'] || null;
          }
          if (baseTable === 'task_reopen_events') {
            clean.reopened_by_name = r['u.display_name'] || null;
          }
          return clean;
        });
        resolve(rows);
      },
    };
    return q;
  }

  const db = (tbl) => makeQuery(tbl);
  db.fn = { now: () => ({ __now: true }) };
  db.raw = async () => [[{ threadId: 1 }]];
  db.transaction = async (work) => {
    const trx = (tbl) => makeQuery(tbl);
    trx.fn = db.fn;
    trx.raw = db.raw;
    return work(trx);
  };
  return db;
}

async function startServer(t, app) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const addr = server.address();
  return `http://127.0.0.1:${addr.port}`;
}

test('Solo Task routes enforce authentication, session CSRF, and complete lifecycle workflow', async (t) => {
  const db = makeInMemoryRouteDb();
  const user1Cookie = 'A'.repeat(43);
  const user2Cookie = 'B'.repeat(43);
  const sess1 = { id: 1001, tokenHash: 'h1'.repeat(32) };
  const sess2 = { id: 1002, tokenHash: 'h2'.repeat(32) };

  const csrf1 = issueCsrfToken(
    {
      context: 'sess',
      serverBoundSubject: buildSessionSubject(sess1.id, sess1.tokenHash),
    },
    TEST_SECURITY_CONFIG,
  ).token;

  const csrf2 = issueCsrfToken(
    {
      context: 'sess',
      serverBoundSubject: buildSessionSubject(sess2.id, sess2.tokenHash),
    },
    TEST_SECURITY_CONFIG,
  ).token;

  const app = createRouteTestHarness({
    db,
    activeUsersBySessionCookie: {
      [user1Cookie]: { session: sess1, user: { id: 1, displayName: 'Solo One' } },
      [user2Cookie]: { session: sess2, user: { id: 2, displayName: 'Solo Two' } },
    },
  });

  const baseUrl = await startServer(t, app);

  // 1. Unauthenticated request fails 401
  const unauthRes = await fetch(`${baseUrl}/api/solo-tasks`);
  assert.equal(unauthRes.status, 401);

  // 2. Mutation without CSRF token fails 403
  const noCsrfRes = await fetch(`${baseUrl}/api/solo-tasks`, {
    method: 'POST',
    headers: {
      Origin: TEST_ORIGIN,
      Cookie: `st_session=${user1Cookie}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ title: 'No CSRF task' }),
  });
  assert.equal(noCsrfRes.status, 403);
  const noCsrfJson = await noCsrfRes.json();
  assert.equal(noCsrfJson.code, 'CSRF_INVALID');

  // 3. Authenticated + CSRF POST creates Solo task
  const createRes = await fetch(`${baseUrl}/api/solo-tasks`, {
    method: 'POST',
    headers: {
      Origin: TEST_ORIGIN,
      Cookie: `st_session=${user1Cookie}`,
      'X-CSRF-Token': csrf1,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      title: 'Verify Solo Route Workflow',
      description: 'End-to-end route test',
      priority: 'high',
      dueDate: '2026-12-25',
    }),
  });
  assert.equal(createRes.status, 201);
  const createdBody = await createRes.json();
  assert.equal(createdBody.ok, true);
  const taskId = createdBody.task.id;
  assert.equal(createdBody.task.soloWorkspaceId, 10);

  // 4. Another user cannot read or mutate User 1's task (404 anti-IDOR)
  const idorGet = await fetch(`${baseUrl}/api/solo-tasks/${taskId}`, {
    headers: { Cookie: `st_session=${user2Cookie}` },
  });
  assert.equal(idorGet.status, 404);

  const idorComplete = await fetch(`${baseUrl}/api/solo-tasks/${taskId}/complete`, {
    method: 'POST',
    headers: {
      Origin: TEST_ORIGIN,
      Cookie: `st_session=${user2Cookie}`,
      'X-CSRF-Token': csrf2,
      'Content-Type': 'application/json',
    },
    body: '{}',
  });
  assert.equal(idorComplete.status, 404);

  // 5. PATCH details + PATCH progress (50) + reject 100 on progress endpoint
  const patchDetails = await fetch(`${baseUrl}/api/solo-tasks/${taskId}`, {
    method: 'PATCH',
    headers: {
      Origin: TEST_ORIGIN,
      Cookie: `st_session=${user1Cookie}`,
      'X-CSRF-Token': csrf1,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ priority: 'low' }),
  });
  assert.equal(patchDetails.status, 200);
  assert.equal((await patchDetails.json()).task.priority, 'low');

  const patchProgress100 = await fetch(`${baseUrl}/api/solo-tasks/${taskId}/progress`, {
    method: 'PATCH',
    headers: {
      Origin: TEST_ORIGIN,
      Cookie: `st_session=${user1Cookie}`,
      'X-CSRF-Token': csrf1,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ progress: 100 }),
  });
  assert.equal(patchProgress100.status, 422);

  const patchProgress50 = await fetch(`${baseUrl}/api/solo-tasks/${taskId}/progress`, {
    method: 'PATCH',
    headers: {
      Origin: TEST_ORIGIN,
      Cookie: `st_session=${user1Cookie}`,
      'X-CSRF-Token': csrf1,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ progress: 50 }),
  });
  assert.equal(patchProgress50.status, 200);
  const p50Body = await patchProgress50.json();
  assert.equal(p50Body.task.progress, 50);
  assert.equal(p50Body.task.status, 'in_progress');

  // 6. Explicit complete -> reopen (preserving dueDate) -> archive
  const completeRes = await fetch(`${baseUrl}/api/solo-tasks/${taskId}/complete`, {
    method: 'POST',
    headers: {
      Origin: TEST_ORIGIN,
      Cookie: `st_session=${user1Cookie}`,
      'X-CSRF-Token': csrf1,
      'Content-Type': 'application/json',
    },
    body: '{}',
  });
  assert.equal(completeRes.status, 200);
  const completedBody = await completeRes.json();
  assert.equal(completedBody.task.status, 'completed');
  assert.equal(completedBody.task.completionHistory.length, 1);

  const reopenRes = await fetch(`${baseUrl}/api/solo-tasks/${taskId}/reopen`, {
    method: 'POST',
    headers: {
      Origin: TEST_ORIGIN,
      Cookie: `st_session=${user1Cookie}`,
      'X-CSRF-Token': csrf1,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ progress: 80, reason: 'Follow-up QA checklist item' }),
  });
  assert.equal(reopenRes.status, 200);
  const reopenedBody = await reopenRes.json();
  assert.equal(reopenedBody.task.status, 'in_progress');
  assert.equal(reopenedBody.task.progress, 80);
  assert.equal(reopenedBody.task.dueDate, '2026-12-25');
  assert.equal(reopenedBody.task.completionHistory.length, 1);
  assert.equal(reopenedBody.task.reopenHistory.length, 1);

  const archiveRes = await fetch(`${baseUrl}/api/solo-tasks/${taskId}/archive`, {
    method: 'POST',
    headers: {
      Origin: TEST_ORIGIN,
      Cookie: `st_session=${user1Cookie}`,
      'X-CSRF-Token': csrf1,
      'Content-Type': 'application/json',
    },
    body: '{}',
  });
  assert.equal(archiveRes.status, 200);
  assert.equal((await archiveRes.json()).task.isArchived, true);

  const listAfterArchive = await fetch(`${baseUrl}/api/solo-tasks`, {
    headers: { Cookie: `st_session=${user1Cookie}` },
  });
  assert.equal(listAfterArchive.status, 200);
  assert.equal((await listAfterArchive.json()).tasks.length, 0);
});

test('Solo Task controller never exposes raw SQL errors or database details on failure', async (t) => {
  const failingController = createSoloTaskController({
    async listSoloTasks() {
      const err = new Error(
        'ER_BAD_FIELD_ERROR: Unknown column secret_password in smarttask_dev.users',
      );
      err.code = 'ER_BAD_FIELD_ERROR';
      throw err;
    },
  });

  const router = createSoloTaskRouter({
    controller: failingController,
    requireAuthFn: () => (req, res, next) => {
      req.authUser = { id: 1 };
      next();
    },
    requireCsrfFn: () => (req, res, next) => next(),
  });

  const app = express();
  app.use('/api/solo-tasks', router);
  const baseUrl = await startServer(t, app);

  const res = await fetch(`${baseUrl}/api/solo-tasks`);
  assert.equal(res.status, 500);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.code, 'INTERNAL_SERVER_ERROR');
  assert.doesNotMatch(JSON.stringify(body), /ER_BAD_FIELD_ERROR|smarttask_dev|secret_password/);
});
