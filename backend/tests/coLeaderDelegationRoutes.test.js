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
const { getTeamDetails, listTeamMembers } = require('../src/services/teamService');
const {
  grantCoLeaderDelegation,
  listTeamDelegations,
  revokeCoLeaderDelegation,
} = require('../src/services/coLeaderDelegationService');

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
    if (v instanceof Date) copy[k] = new Date(v.getTime());
  }
  return copy;
}

function createRouteTestDb() {
  const state = {
    users: [
      { id: 1, username: 'owner', display_name: 'Owner User', account_status: 'active' },
      { id: 2, username: 'leader', display_name: 'Leader User', account_status: 'active' },
      { id: 3, username: 'alice', display_name: 'Alice Member', account_status: 'active' },
      { id: 4, username: 'bob', display_name: 'Bob Member', account_status: 'active' },
      { id: 9, username: 'outsider', display_name: 'Outsider', account_status: 'active' },
    ],
    teams: [
      {
        id: 10,
        name: 'Team Alpha',
        slug: 'team-alpha',
        owner_user_id: 1,
        timezone: 'UTC',
        status: 'active',
        created_at: new Date(),
        updated_at: new Date(),
      },
      {
        id: 20,
        name: 'Team Beta',
        slug: 'team-beta',
        owner_user_id: 9,
        timezone: 'UTC',
        status: 'active',
        created_at: new Date(),
        updated_at: new Date(),
      },
    ],
    team_memberships: [
      { id: 21, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active' },
      { id: 22, team_id: 10, user_id: 2, team_role: 'team_leader', status: 'active' },
      { id: 23, team_id: 10, user_id: 3, team_role: 'team_member', status: 'active' },
      { id: 24, team_id: 10, user_id: 4, team_role: 'team_member', status: 'active' },
      { id: 25, team_id: 20, user_id: 9, team_role: 'team_leader', status: 'active' },
    ],
    co_leader_delegations: [],
    co_leader_delegation_events: [],
    notifications: [],
    nextIds: {
      co_leader_delegations: 1,
      co_leader_delegation_events: 1,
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
      const baseTable = String(tableSpec).trim().split(/\s+as\s+/i)[0];
      const predicates = [];
      const orders = [];
      let selectedCols = null;

      function matches(row) {
        return predicates.every((p) => {
          if (p.type === 'eqObj') {
            return Object.entries(p.obj).every(([k, v]) => row[k] === v);
          }
          if (p.type === 'eq') return row[p.col] === p.val;
          if (p.type === 'in') return p.values.includes(row[p.col]);
          return true;
        });
      }

      function runRows() {
        const filtered = (targetState[baseTable] || [])
          .filter(matches)
          .map((r) => ({ ...r }));
        if (orders.length > 0) {
          filtered.sort((a, b) => {
            for (const ord of orders) {
              const av = a[ord.col];
              const bv = b[ord.col];
              if (av === bv) continue;
              return ord.dir === 'desc' ? (av < bv ? 1 : -1) : av < bv ? -1 : 1;
            }
            return 0;
          });
        }
        if (!selectedCols || selectedCols.length === 0 || selectedCols.includes('*')) {
          return filtered;
        }
        return filtered.map((r) => {
          const out = {};
          for (const c of selectedCols) out[c] = r[c];
          return out;
        });
      }

      const q = {
        select(...cols) {
          selectedCols = cols.flat();
          return q;
        },
        innerJoin() {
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
          if (baseTable === 'co_leader_delegations') {
            row.granted_at = row.granted_at || now;
          } else {
            row.created_at = row.created_at || now;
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

  const teamCtrl = createTeamController(
    {
      getTeamDetails: (args) => getTeamDetails(args, { dbOverride: db }),
      listTeamMembers: (args) => listTeamMembers(args, { dbOverride: db }),
    },
    {},
    {},
    {},
    {},
    {
      listTeamDelegations: (args) => listTeamDelegations(args, { dbOverride: db }),
      grantCoLeaderDelegation: (args) =>
        grantCoLeaderDelegation(args, { dbOverride: db }),
      revokeCoLeaderDelegation: (args) =>
        revokeCoLeaderDelegation(args, { dbOverride: db }),
    },
  );

  app.use(
    '/api/teams',
    createTeamRouter({ controller: teamCtrl, requireAuthFn, requireCsrfFn }),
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

test('Co-Leader delegation HTTP routes enforce auth, CSRF, validation, RBAC, duplicate conflicts, and cross-team isolation', async () => {
  const db = createRouteTestDb();

  const ownerCookie = 'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW';
  const leaderCookie = 'LLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLL';
  const aliceCookie = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const outsiderCookie = 'OOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOO';

  const makeSess = (id, hash) => ({
    id,
    tokenHash: hash,
    expiresAtMs: Date.now() + 60_000,
  });

  const sessOwner = makeSess(201, 'h-owner');
  const sessLeader = makeSess(202, 'h-leader');
  const sessAlice = makeSess(203, 'h-alice');
  const sessOutsider = makeSess(209, 'h-outsider');

  const activeUsersByCookie = {
    [ownerCookie]: {
      session: sessOwner,
      user: { id: 1, accountRole: 'standard_user', accountStatus: 'active', emailVerified: true },
    },
    [leaderCookie]: {
      session: sessLeader,
      user: { id: 2, accountRole: 'standard_user', accountStatus: 'active', emailVerified: true },
    },
    [aliceCookie]: {
      session: sessAlice,
      user: { id: 3, accountRole: 'standard_user', accountStatus: 'active', emailVerified: true },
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

  const ownerCsrf = makeCsrf(sessOwner);
  const leaderCsrf = makeCsrf(sessLeader);
  const aliceCsrf = makeCsrf(sessAlice);

  const app = createRouteTestHarness({ db, activeUsersByCookie });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Auth required
    const unauth = await requestJson(baseUrl, {
      method: 'GET',
      path: '/api/teams/10/delegations',
    });
    assert.equal(unauth.status, 401);

    // 2. CSRF required on grant & revoke
    const noCsrf = await requestJson(baseUrl, {
      method: 'POST',
      path: '/api/teams/10/members/3/delegations',
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${leaderCookie}`,
      },
      body: { category: 'workload_redistribution' },
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.body.code, 'CSRF_INVALID');

    // 3. Invalid category -> 422 DELEGATION_CATEGORY_NOT_ALLOWED
    const badCategory = await requestJson(baseUrl, {
      method: 'POST',
      path: '/api/teams/10/members/3/delegations',
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${leaderCookie}`,
        'X-CSRF-Token': leaderCsrf,
      },
      body: { category: 'task_deletion' },
    });
    assert.equal(badCategory.status, 422);
    assert.equal(badCategory.body.code, 'DELEGATION_CATEGORY_NOT_ALLOWED');

    // 4. Team Owner without Team Leader role & ordinary member denied grant -> 403
    const ownerGrant = await requestJson(baseUrl, {
      method: 'POST',
      path: '/api/teams/10/members/3/delegations',
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${ownerCookie}`,
        'X-CSRF-Token': ownerCsrf,
      },
      body: {},
    });
    assert.equal(ownerGrant.status, 403);
    assert.equal(ownerGrant.body.code, 'TEAM_LEADER_REQUIRED');

    // 5. Team Leader grants workload_redistribution to Alice (user 3)
    const granted = await requestJson(baseUrl, {
      method: 'POST',
      path: '/api/teams/10/members/3/delegations',
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${leaderCookie}`,
        'X-CSRF-Token': leaderCsrf,
      },
      body: { category: 'workload_redistribution', reason: 'Sprint coverage' },
    });
    assert.equal(granted.status, 201);
    assert.equal(granted.body.delegation.status, 'active');

    // Duplicate active grant -> 409 DELEGATION_ALREADY_ACTIVE
    const dup = await requestJson(baseUrl, {
      method: 'POST',
      path: '/api/teams/10/members/3/delegations',
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${leaderCookie}`,
        'X-CSRF-Token': leaderCsrf,
      },
      body: {},
    });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.code, 'DELEGATION_ALREADY_ACTIVE');

    // Alice can list her own active delegation; Outsider cannot list Team 10
    const aliceList = await requestJson(baseUrl, {
      method: 'GET',
      path: '/api/teams/10/delegations',
      headers: { Cookie: `st_session=${aliceCookie}` },
    });
    assert.equal(aliceList.status, 200);
    assert.equal(aliceList.body.delegations.length, 1);

    const outsiderList = await requestJson(baseUrl, {
      method: 'GET',
      path: '/api/teams/10/delegations',
      headers: { Cookie: `st_session=${outsiderCookie}` },
    });
    assert.equal(outsiderList.status, 403);

    // Non-leader cannot revoke
    const aliceRevoke = await requestJson(baseUrl, {
      method: 'POST',
      path: '/api/teams/10/members/3/delegations/revoke',
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${aliceCookie}`,
        'X-CSRF-Token': aliceCsrf,
      },
      body: {},
    });
    assert.equal(aliceRevoke.status, 403);

    // 6. Team Leader revokes -> 200; Team Leader lists includeRevoked=true; Team Leader re-grants -> 201
    const revoked = await requestJson(baseUrl, {
      method: 'POST',
      path: '/api/teams/10/members/3/delegations/revoke',
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${leaderCookie}`,
        'X-CSRF-Token': leaderCsrf,
      },
      body: { reason: 'Coverage complete' },
    });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.delegation.status, 'revoked');

    const historyList = await requestJson(baseUrl, {
      method: 'GET',
      path: '/api/teams/10/delegations?includeRevoked=true',
      headers: { Cookie: `st_session=${leaderCookie}` },
    });
    assert.equal(historyList.status, 200);
    assert.equal(historyList.body.delegations.length, 1);

    const regranted = await requestJson(baseUrl, {
      method: 'POST',
      path: '/api/teams/10/members/3/delegations',
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${leaderCookie}`,
        'X-CSRF-Token': leaderCsrf,
      },
      body: { reason: 'Re-granted' },
    });
    assert.equal(regranted.status, 201);
    assert.equal(regranted.body.delegation.status, 'active');

    // 7. Existing Team route compatibility preserved
    const existingTeam = await requestJson(baseUrl, {
      method: 'GET',
      path: '/api/teams/10',
      headers: { Cookie: `st_session=${leaderCookie}` },
    });
    assert.equal(existingTeam.status, 200);
    assert.equal(existingTeam.body.team.id, 10);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
