const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const { cookiePreParserMiddleware } = require('../src/middleware/cookiePreParserMiddleware');
const { createRequireAuth } = require('../src/middleware/authMiddleware');
const { createRequireCsrf } = require('../src/middleware/csrfMiddleware');
const { createTeamController } = require('../src/controllers/teamController');
const { createTeamRouter } = require('../src/routes/teamRoutes');
const { listTeamActivity } = require('../src/services/teamActivityService');

const TEST_SECURITY_CONFIG = Object.freeze({
  csrfHmacKeys: Object.freeze({
    1: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  }),
  csrfActiveKeyVersion: '1',
  anonCsrfTtlSeconds: 3600,
  sessionCsrfTtlSeconds: 3600,
  pendingSignupTtlMs: 600_000,
});

function createActivityRouteDb() {
  const t1 = new Date('2026-12-15T10:00:00.000Z');
  const t2 = new Date('2026-12-15T10:05:00.000Z');
  const t3 = new Date('2026-12-15T10:10:00.000Z');
  const t4 = new Date('2026-12-15T10:15:00.000Z');

  const state = {
    users: [
      { id: 1, username: 'owner_u', display_name: 'Owner User', email: 'owner@secret.test', password_hash: 'h1' },
      { id: 2, username: 'leader_u', display_name: 'Leader User', email: 'leader@secret.test', password_hash: 'h2' },
      { id: 3, username: 'member_u', display_name: 'Member User', email: 'member@secret.test', password_hash: 'h3' },
      { id: 4, username: 'outsider_u', display_name: 'Outsider User', email: 'outsider@secret.test', password_hash: 'h4' },
      { id: 5, username: 'removed_u', display_name: 'Removed User', email: 'removed@secret.test', password_hash: 'h5' },
      { id: 9, username: 'sysadmin_u', display_name: 'Sys Admin', email: 'admin@secret.test', password_hash: 'h9' },
    ],
    teams: [
      { id: 10, name: 'Route Team', slug: 'route-team', owner_user_id: 1, status: 'active' },
      { id: 20, name: 'Archived Team', slug: 'arch-team', owner_user_id: 1, status: 'archived' },
    ],
    team_memberships: [
      { id: 101, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active' },
      { id: 102, team_id: 10, user_id: 2, team_role: 'team_leader', status: 'active' },
      { id: 103, team_id: 10, user_id: 3, team_role: 'team_member', status: 'active' },
      { id: 104, team_id: 10, user_id: 5, team_role: 'team_member', status: 'removed' },
      { id: 201, team_id: 20, user_id: 1, team_role: 'team_leader', status: 'active' },
    ],
    projects: [
      { id: 50, team_id: 10, name: 'Open Project', status: 'active' },
      { id: 51, team_id: 10, name: 'Restricted Project', status: 'active' },
    ],
    project_memberships: [
      { id: 501, project_id: 50, team_id: 10, team_membership_id: 103, user_id: 3, project_role: 'project_member', status: 'active' },
    ],
    tasks: [
      { id: 700, scope_type: 'team', team_id: 10, project_id: null, title: 'Team Task' },
      { id: 701, scope_type: 'project', team_id: 10, project_id: 51, title: 'Private Proj 51 Task' },
    ],
    task_requests: [],
    team_membership_events: [
      { id: 1, team_membership_id: 101, team_id: 10, user_id: 1, event_type: 'added', previous_role: null, new_role: 'team_member', previous_status: null, new_status: 'active', actor_user_id: 1, reason: 'team_created', created_at: t1 },
    ],
    co_leader_delegation_events: [
      { id: 10, co_leader_delegation_id: 88, team_membership_id: 103, team_id: 10, user_id: 3, category: 'workload_redistribution', event_type: 'revoked', actor_user_id: 2, reason: 'Rotation', created_at: t2 },
    ],
    project_membership_events: [
      { id: 20, project_membership_id: 501, project_id: 50, team_id: 10, user_id: 3, event_type: 'added', previous_role: null, new_role: 'project_member', previous_status: null, new_status: 'active', actor_user_id: 2, reason: null, created_at: t3 },
    ],
    task_audit_logs: [
      { id: 30, task_id: 700, task_request_id: null, actor_user_id: 2, action_type: 'created', before_json: null, after_json: JSON.stringify({ title: 'Team Task', priority: 'medium', due_date: '2026-12-30' }), created_at: t4 },
      { id: 31, task_id: 701, task_request_id: null, actor_user_id: 2, action_type: 'details_updated', before_json: JSON.stringify({ description: 'SECRET_BEFORE' }), after_json: JSON.stringify({ description: 'SECRET_AFTER', priority: 'high' }), created_at: t4 },
    ],
  };

  function resolveCol(row, colExpr) {
    if (colExpr.includes('.')) {
      return Object.prototype.hasOwnProperty.call(row, colExpr)
        ? row[colExpr]
        : undefined;
    }
    return Object.prototype.hasOwnProperty.call(row, colExpr)
      ? row[colExpr]
      : undefined;
  }

  function evalCond(row, cond) {
    if (cond.type === 'eqObj') {
      return Object.entries(cond.obj).every(([k, v]) => resolveCol(row, k) === v);
    }
    if (cond.type === 'cmp') {
      const a = resolveCol(row, cond.col);
      const b = cond.val;
      const lhs = a instanceof Date ? a.getTime() : a;
      const rhs = b instanceof Date ? b.getTime() : b;
      if (cond.op === '=' || cond.op === '===') return lhs === rhs;
      if (cond.op === '<') return lhs < rhs;
      if (cond.op === '<=') return lhs <= rhs;
      if (cond.op === '>') return lhs > rhs;
      if (cond.op === '>=') return lhs >= rhs;
      return false;
    }
    if (cond.type === 'in') return cond.vals.includes(resolveCol(row, cond.col));
    if (cond.type === 'isNull') {
      const val = resolveCol(row, cond.col);
      return val === null || val === undefined;
    }
    if (cond.type === 'group') {
      return cond.orBranches.some((branch) => branch.every((sub) => evalCond(row, sub)));
    }
    return true;
  }

  function buildCollector(orBranches) {
    const push = (cond) => orBranches[orBranches.length - 1].push(cond);
    const collector = {
      where(a, b, c) {
        if (typeof a === 'function') {
          const nested = [[]];
          const sub = buildCollector(nested);
          a.call(sub, sub);
          push({ type: 'group', orBranches: nested });
        } else if (a && typeof a === 'object' && b === undefined) {
          push({ type: 'eqObj', obj: a });
        } else if (c === undefined) {
          push({ type: 'cmp', col: a, op: '=', val: b });
        } else {
          push({ type: 'cmp', col: a, op: b, val: c });
        }
        return collector;
      },
      andWhere(a, b, c) {
        return collector.where(a, b, c);
      },
      orWhere(a, b, c) {
        orBranches.push([]);
        return collector.where(a, b, c);
      },
      whereIn(col, vals) {
        push({ type: 'in', col, vals });
        return collector;
      },
      whereNull(col) {
        push({ type: 'isNull', col });
        return collector;
      },
    };
    return collector;
  }

  function makeQuery(tableSpec) {
    const [baseTable] = String(tableSpec).trim().split(/\s+as\s+/i);
    const alias = /\s+as\s+([^\s]+)$/i.exec(String(tableSpec).trim())?.[1] || baseTable;
    const joins = [];
    const orBranches = [[]];
    const orderSpecs = [];
    let selectedCols = null;
    let limitCount = null;
    const collector = buildCollector(orBranches);

    function runRows() {
      let rows = (state[baseTable] || []).map((r) => {
        const copy = { ...r };
        for (const [k, v] of Object.entries(r)) {
          copy[`${alias}.${k}`] = v;
        }
        return copy;
      });
      for (const j of joins) {
        const joinRows = state[j.tbl] || [];
        const readJoinCol = (lRow, rRow, colExpr) => {
          if (colExpr.startsWith(`${j.alias}.`)) {
            return rRow[colExpr.slice(j.alias.length + 1)];
          }
          return resolveCol(lRow, colExpr);
        };
        const next = [];
        for (const l of rows) {
          const matches = joinRows.filter((r) => {
            const leftVal = readJoinCol(l, r, j.leftCol);
            const rightVal = readJoinCol(l, r, j.rightCol);
            return (
              leftVal !== null &&
              leftVal !== undefined &&
              rightVal !== null &&
              rightVal !== undefined &&
              leftVal === rightVal
            );
          });
          if (matches.length === 0) {
            if (j.type === 'left') next.push({ ...l });
            continue;
          }
          for (const m of matches) {
            const merged = { ...l };
            for (const [k, v] of Object.entries(m)) {
              merged[`${j.alias}.${k}`] = v;
              if (!(k in merged)) merged[k] = v;
            }
            next.push(merged);
          }
        }
        rows = next;
      }
      rows = rows.filter((row) =>
        orBranches.some((branch) => branch.every((c) => evalCond(row, c))),
      );
      if (orderSpecs.length > 0) {
        rows.sort((a, b) => {
          for (const spec of orderSpecs) {
            const av = resolveCol(a, spec.col);
            const bv = resolveCol(b, spec.col);
            const na = av instanceof Date ? av.getTime() : Number(av ?? 0);
            const nb = bv instanceof Date ? bv.getTime() : Number(bv ?? 0);
            if (na !== nb) return spec.dir === 'desc' ? nb - na : na - nb;
          }
          return 0;
        });
      }
      if (limitCount !== null) rows = rows.slice(0, limitCount);
      if (!selectedCols || selectedCols.includes('*')) return rows;
      return rows.map((row) => {
        const out = {};
        for (const spec of selectedCols) {
          const m = /^(.+?)\s+as\s+([^\s]+)$/i.exec(String(spec).trim());
          if (m) out[m[2]] = resolveCol(row, m[1]);
          else out[String(spec).split('.').pop()] = resolveCol(row, spec);
        }
        return out;
      });
    }

    const q = {
      select(...cols) { selectedCols = cols; return q; },
      innerJoin(spec, l, r) {
        const [tbl] = String(spec).trim().split(/\s+as\s+/i);
        const jAlias = /\s+as\s+([^\s]+)$/i.exec(String(spec).trim())?.[1] || tbl;
        joins.push({ type: 'inner', tbl, alias: jAlias, leftCol: l, rightCol: r });
        return q;
      },
      leftJoin(spec, l, r) {
        const [tbl] = String(spec).trim().split(/\s+as\s+/i);
        const jAlias = /\s+as\s+([^\s]+)$/i.exec(String(spec).trim())?.[1] || tbl;
        joins.push({ type: 'left', tbl, alias: jAlias, leftCol: l, rightCol: r });
        return q;
      },
      where(a, b, c) { collector.where(a, b, c); return q; },
      andWhere(a, b, c) { collector.andWhere(a, b, c); return q; },
      orWhere(a, b, c) { collector.orWhere(a, b, c); return q; },
      whereIn(c, v) { collector.whereIn(c, v); return q; },
      whereNull(c) { collector.whereNull(c); return q; },
      orderBy(col, dir = 'asc') { orderSpecs.push({ col, dir: String(dir).toLowerCase() }); return q; },
      limit(n) { limitCount = Number(n); return q; },
      async first() { return runRows()[0]; },
      then(res, rej) { return Promise.resolve().then(() => runRows()).then(res, rej); },
    };
    return q;
  }

  return (spec) => makeQuery(spec);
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
      undefined,
      undefined,
      undefined,
      undefined,
      {
        listTeamActivity: (params) => listTeamActivity(params, { dbOverride: db }),
      },
    ),
    requireAuthFn: () => createRequireAuth(resolveSessionFn),
    requireCsrfFn: (ctx) =>
      createRequireCsrf(ctx, { resolveSessionFn, securityConfig: TEST_SECURITY_CONFIG }),
  });

  const app = express();
  app.use(cookiePreParserMiddleware({ isProduction: false }));
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/teams', teamRouter);
  return app;
}

test('GET /api/teams/:teamId/activity enforces auth, role/project privacy, pagination, filters, and zero PII/secret leakage', async () => {
  const db = createActivityRouteDb();
  const cookieOwner = 'A'.repeat(43);
  const cookieLeader = 'B'.repeat(43);
  const cookieMember = 'C'.repeat(43);
  const cookieOutsider = 'D'.repeat(43);
  const cookieRemoved = 'E'.repeat(43);
  const cookieAdmin = 'F'.repeat(43);

  const activeUsersByCookie = {
    [cookieOwner]: { session: { id: 1, tokenHash: 'h1', expiresAtMs: Date.now() + 60000 }, user: { id: 1, accountRole: 'standard_user', accountStatus: 'active' } },
    [cookieLeader]: { session: { id: 2, tokenHash: 'h2', expiresAtMs: Date.now() + 60000 }, user: { id: 2, accountRole: 'standard_user', accountStatus: 'active' } },
    [cookieMember]: { session: { id: 3, tokenHash: 'h3', expiresAtMs: Date.now() + 60000 }, user: { id: 3, accountRole: 'standard_user', accountStatus: 'active' } },
    [cookieOutsider]: { session: { id: 4, tokenHash: 'h4', expiresAtMs: Date.now() + 60000 }, user: { id: 4, accountRole: 'standard_user', accountStatus: 'active' } },
    [cookieRemoved]: { session: { id: 5, tokenHash: 'h5', expiresAtMs: Date.now() + 60000 }, user: { id: 5, accountRole: 'standard_user', accountStatus: 'active' } },
    [cookieAdmin]: { session: { id: 9, tokenHash: 'h9', expiresAtMs: Date.now() + 60000 }, user: { id: 9, accountRole: 'system_admin', accountStatus: 'active' } },
  };

  const app = buildTestApp(db, activeUsersByCookie);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    // 1. Unauthenticated -> 401
    assert.equal((await fetch(`${baseUrl}/api/teams/10/activity`)).status, 401);

    // 2. Removed, outsider, and system_admin -> 403 FORBIDDEN
    for (const cookie of [cookieOutsider, cookieRemoved, cookieAdmin]) {
      const res = await fetch(`${baseUrl}/api/teams/10/activity`, {
        headers: { Cookie: `st_session=${cookie}` },
      });
      assert.equal(res.status, 403);
      assert.equal((await res.json()).code, 'FORBIDDEN');
    }

    // 3. Missing team -> 404 TEAM_NOT_FOUND; Archived team -> 409 TEAM_ARCHIVED for owner
    assert.equal(
      (
        await fetch(`${baseUrl}/api/teams/999/activity`, {
          headers: { Cookie: `st_session=${cookieOwner}` },
        })
      ).status,
      404,
    );
    const archivedRes = await fetch(`${baseUrl}/api/teams/20/activity`, {
      headers: { Cookie: `st_session=${cookieOwner}` },
    });
    assert.equal(archivedRes.status, 409);
    assert.equal((await archivedRes.json()).code, 'TEAM_ARCHIVED');

    // 4. Invalid limit/cursor/category -> 422 VALIDATION_ERROR
    for (const qs of ['?limit=0', '?limit=101', '?category=bad', '?cursor=invalid', '?from=bad']) {
      const badRes = await fetch(`${baseUrl}/api/teams/10/activity${qs}`, {
        headers: { Cookie: `st_session=${cookieOwner}` },
      });
      assert.equal(badRes.status, 422);
      assert.equal((await badRes.json()).code, 'VALIDATION_ERROR');
    }

    // 5. Team Owner & Team Leader paginate across all 5 activities cleanly (limit=2)
    for (const cookie of [cookieOwner, cookieLeader]) {
      const collectedIds = [];
      let nextCursor = null;
      for (let i = 0; i < 3; i += 1) {
        const url = `${baseUrl}/api/teams/10/activity?limit=2${nextCursor ? `&cursor=${encodeURIComponent(nextCursor)}` : ''}`;
        const pageRes = await fetch(url, { headers: { Cookie: `st_session=${cookie}` } });
        assert.equal(pageRes.status, 200);
        const body = await pageRes.json();
        assert.equal(body.ok, true);
        assert.equal(body.teamId, 10);
        collectedIds.push(...body.activities.map((a) => a.id));
        const bodyText = JSON.stringify(body);
        assert.equal(bodyText.includes('@secret.test'), false);
        assert.equal(bodyText.includes('SECRET_BEFORE'), false);
        assert.equal(bodyText.includes('SECRET_AFTER'), false);
        if (i < 2) {
          assert.equal(body.pagination.hasMore, true);
          assert.ok(body.pagination.nextCursor);
          nextCursor = body.pagination.nextCursor;
        } else {
          assert.equal(body.pagination.hasMore, false);
          assert.equal(body.pagination.nextCursor, null);
        }
      }
      assert.deepEqual(collectedIds, [
        'task_audit_log:31',
        'task_audit_log:30',
        'project_membership_event:20',
        'co_leader_delegation_event:10',
        'team_membership_event:1',
      ]);
    }

    // 6. Ordinary team_member cannot see restricted project 51 activity or query projectId=51
    const memberRes = await fetch(`${baseUrl}/api/teams/10/activity`, {
      headers: { Cookie: `st_session=${cookieMember}` },
    });
    assert.equal(memberRes.status, 200);
    const memberBody = await memberRes.json();
    assert.deepEqual(
      memberBody.activities.map((a) => a.id),
      [
        'task_audit_log:30',
        'project_membership_event:20',
        'co_leader_delegation_event:10',
        'team_membership_event:1',
      ],
    );
    assert.equal(JSON.stringify(memberBody).includes('Private Proj 51 Task'), false);

    const memberProj51Res = await fetch(`${baseUrl}/api/teams/10/activity?projectId=51`, {
      headers: { Cookie: `st_session=${cookieMember}` },
    });
    assert.equal(memberProj51Res.status, 403);
    assert.equal((await memberProj51Res.json()).code, 'FORBIDDEN');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
