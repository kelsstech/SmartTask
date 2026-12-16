const test = require('node:test');
const assert = require('node:assert/strict');

const { listTeamActivity } = require('../src/services/teamActivityService');
const { encodeActivityCursor } = require('../src/validators/teamValidators');

function createFakeActivityDb({
  users = [],
  teams = [],
  teamMemberships = [],
  projectMemberships = [],
  projects = [],
  tasks = [],
  taskRequests = [],
  teamMembershipEvents = [],
  coLeaderDelegationEvents = [],
  projectMembershipEvents = [],
  taskAuditLogs = [],
} = {}) {
  const state = {
    users: users.map((r) => ({ ...r })),
    teams: teams.map((r) => ({ ...r })),
    team_memberships: teamMemberships.map((r) => ({ ...r })),
    project_memberships: projectMemberships.map((r) => ({ ...r })),
    projects: projects.map((r) => ({ ...r })),
    tasks: tasks.map((r) => ({ ...r })),
    task_requests: taskRequests.map((r) => ({ ...r })),
    team_membership_events: teamMembershipEvents.map((r) => ({ ...r })),
    co_leader_delegation_events: coLeaderDelegationEvents.map((r) => ({ ...r })),
    project_membership_events: projectMembershipEvents.map((r) => ({ ...r })),
    task_audit_logs: taskAuditLogs.map((r) => ({ ...r })),
  };

  const queryLogs = [];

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

  function compareValues(lhs, op, rhs) {
    const normalize = (v) => (v instanceof Date ? v.getTime() : v);
    const a = normalize(lhs);
    const b = normalize(rhs);
    if (op === '=' || op === '===') return a === b;
    if (op === '<') return a < b;
    if (op === '<=') return a <= b;
    if (op === '>') return a > b;
    if (op === '>=') return a >= b;
    return false;
  }

  function evalCond(row, cond) {
    if (cond.type === 'eqObj') {
      return Object.entries(cond.obj).every(([k, v]) => resolveCol(row, k) === v);
    }
    if (cond.type === 'cmp') {
      return compareValues(resolveCol(row, cond.col), cond.op, cond.val);
    }
    if (cond.type === 'in') {
      return cond.vals.includes(resolveCol(row, cond.col));
    }
    if (cond.type === 'isNull') {
      const val = resolveCol(row, cond.col);
      return val === null || val === undefined;
    }
    if (cond.type === 'group') {
      return cond.orBranches.some((branch) =>
        branch.every((subCond) => evalCond(row, subCond)),
      );
    }
    return true;
  }

  function buildClauseCollector(orBranches) {
    const pushToCurrent = (cond) => {
      orBranches[orBranches.length - 1].push(cond);
    };

    const collector = {
      where(arg1, arg2, arg3) {
        if (typeof arg1 === 'function') {
          const nestedBranches = [[]];
          const sub = buildClauseCollector(nestedBranches);
          arg1.call(sub, sub);
          pushToCurrent({ type: 'group', orBranches: nestedBranches });
        } else if (arg1 && typeof arg1 === 'object' && arg2 === undefined) {
          pushToCurrent({ type: 'eqObj', obj: arg1 });
        } else if (arg3 === undefined) {
          pushToCurrent({ type: 'cmp', col: arg1, op: '=', val: arg2 });
        } else {
          pushToCurrent({ type: 'cmp', col: arg1, op: arg2, val: arg3 });
        }
        return collector;
      },
      andWhere(arg1, arg2, arg3) {
        return collector.where(arg1, arg2, arg3);
      },
      orWhere(arg1, arg2, arg3) {
        orBranches.push([]);
        return collector.where(arg1, arg2, arg3);
      },
      whereIn(col, vals) {
        pushToCurrent({ type: 'in', col, vals });
        return collector;
      },
      whereNull(col) {
        pushToCurrent({ type: 'isNull', col });
        return collector;
      },
    };
    return collector;
  }

  function makeQuery(tableSpec) {
    const trimmedSpec = String(tableSpec).trim();
    const [baseTable] = trimmedSpec.split(/\s+as\s+/i);
    const alias = /\s+as\s+([^\s]+)$/i.exec(trimmedSpec)?.[1] || baseTable;
    const joins = [];
    const orBranches = [[]];
    const orderSpecs = [];
    let selectedCols = null;
    let limitCount = null;
    const collector = buildClauseCollector(orBranches);

    function applySelectAliases(row) {
      if (!selectedCols || selectedCols.includes('*')) {
        return { ...row };
      }
      const out = {};
      for (const spec of selectedCols) {
        const str = String(spec).trim();
        const asMatch = /^(.+?)\s+as\s+([^\s]+)$/i.exec(str);
        if (asMatch) {
          out[asMatch[2]] = resolveCol(row, asMatch[1]);
        } else {
          const key = str.includes('.') ? str.split('.').pop() : str;
          out[key] = resolveCol(row, str);
        }
      }
      return out;
    }

    function runRows() {
      queryLogs.push({
        table: baseTable,
        selectedCols: selectedCols ? [...selectedCols] : ['*'],
      });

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
        const nextRows = [];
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
            if (j.type === 'left') {
              nextRows.push({ ...l });
            }
            continue;
          }
          for (const m of matches) {
            const merged = { ...l };
            for (const [k, v] of Object.entries(m)) {
              merged[`${j.alias}.${k}`] = v;
              if (!(k in merged)) {
                merged[k] = v;
              }
            }
            nextRows.push(merged);
          }
        }
        rows = nextRows;
      }

      rows = rows.filter((row) =>
        orBranches.some((branch) => branch.every((cond) => evalCond(row, cond))),
      );

      if (orderSpecs.length > 0) {
        rows.sort((a, b) => {
          for (const spec of orderSpecs) {
            const avRaw = resolveCol(a, spec.col);
            const bvRaw = resolveCol(b, spec.col);
            const av = avRaw instanceof Date ? avRaw.getTime() : Number(avRaw ?? 0);
            const bv = bvRaw instanceof Date ? bvRaw.getTime() : Number(bvRaw ?? 0);
            if (av !== bv) {
              return spec.dir === 'desc' ? bv - av : av - bv;
            }
          }
          return 0;
        });
      }

      if (limitCount !== null) {
        rows = rows.slice(0, limitCount);
      }

      return rows.map(applySelectAliases);
    }

    const q = {
      select(...cols) {
        selectedCols = cols;
        return q;
      },
      innerJoin(spec, leftCol, rightCol) {
        const parts = String(spec).trim();
        const [tbl] = parts.split(/\s+as\s+/i);
        const jAlias = /\s+as\s+([^\s]+)$/i.exec(parts)?.[1] || tbl;
        joins.push({ type: 'inner', tbl, alias: jAlias, leftCol, rightCol });
        return q;
      },
      leftJoin(spec, leftCol, rightCol) {
        const parts = String(spec).trim();
        const [tbl] = parts.split(/\s+as\s+/i);
        const jAlias = /\s+as\s+([^\s]+)$/i.exec(parts)?.[1] || tbl;
        joins.push({ type: 'left', tbl, alias: jAlias, leftCol, rightCol });
        return q;
      },
      where(a, b, c) {
        collector.where(a, b, c);
        return q;
      },
      andWhere(a, b, c) {
        collector.andWhere(a, b, c);
        return q;
      },
      orWhere(a, b, c) {
        collector.orWhere(a, b, c);
        return q;
      },
      whereIn(col, vals) {
        collector.whereIn(col, vals);
        return q;
      },
      whereNull(col) {
        collector.whereNull(col);
        return q;
      },
      orderBy(col, dir = 'asc') {
        orderSpecs.push({ col, dir: String(dir).toLowerCase() });
        return q;
      },
      limit(n) {
        limitCount = Number(n);
        return q;
      },
      async first() {
        return runRows()[0];
      },
      then(resolve, reject) {
        return Promise.resolve().then(() => runRows()).then(resolve, reject);
      },
    };
    return q;
  }

  const db = (spec) => makeQuery(spec);
  db.state = state;
  db.queryLogs = queryLogs;
  return db;
}

function buildRichSeed() {
  const t1 = new Date('2026-12-15T10:00:00.000Z');
  const t2 = new Date('2026-12-15T10:05:00.000Z');
  const t3 = new Date('2026-12-15T10:05:00.000Z'); // identical timestamp to t2 to test tie-breaking
  const t4 = new Date('2026-12-15T10:10:00.000Z');
  const t5 = new Date('2026-12-15T10:15:00.000Z');
  const t6 = new Date('2026-12-15T10:20:00.000Z');

  return {
    users: [
      { id: 1, username: 'owner_u', display_name: 'Owner User', email: 'owner@secret.test', password_hash: 'hash-1' },
      { id: 2, username: 'leader_u', display_name: 'Leader User', email: 'leader@secret.test', password_hash: 'hash-2' },
      { id: 3, username: 'member_u', display_name: 'Member User', email: 'member@secret.test', password_hash: 'hash-3' },
      { id: 4, username: 'other_u', display_name: 'Other User', email: 'other@secret.test', password_hash: 'hash-4' },
      { id: 5, username: 'removed_u', display_name: 'Removed User', email: 'removed@secret.test', password_hash: 'hash-5' },
    ],
    teams: [
      { id: 10, name: 'Core Team', slug: 'core-team', owner_user_id: 1, status: 'active' },
      { id: 20, name: 'Other Team', slug: 'other-team', owner_user_id: 4, status: 'active' },
      { id: 30, name: 'Archived Team', slug: 'arch-team', owner_user_id: 1, status: 'archived' },
    ],
    teamMemberships: [
      { id: 101, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active' },
      { id: 102, team_id: 10, user_id: 2, team_role: 'team_leader', status: 'active' },
      { id: 103, team_id: 10, user_id: 3, team_role: 'team_member', status: 'active' },
      { id: 104, team_id: 10, user_id: 5, team_role: 'team_member', status: 'removed' },
      { id: 105, team_id: 10, user_id: 4, team_role: 'team_member', status: 'left' },
      { id: 201, team_id: 20, user_id: 4, team_role: 'team_leader', status: 'active' },
      { id: 301, team_id: 30, user_id: 1, team_role: 'team_leader', status: 'active' },
      { id: 302, team_id: 30, user_id: 3, team_role: 'team_member', status: 'active' },
    ],
    projects: [
      { id: 50, team_id: 10, name: 'Public Alpha', status: 'active' },
      { id: 51, team_id: 10, name: 'Secret Beta', status: 'active' },
      { id: 60, team_id: 20, name: 'Cross Team Proj', status: 'active' },
    ],
    projectMemberships: [
      // Member 3 is ONLY in Project 50, NOT in Project 51
      { id: 501, project_id: 50, team_id: 10, team_membership_id: 103, user_id: 3, project_role: 'project_member', status: 'active' },
    ],
    tasks: [
      { id: 700, scope_type: 'team', solo_workspace_id: null, team_id: 10, project_id: null, title: 'Team Task One' },
      { id: 701, scope_type: 'project', solo_workspace_id: null, team_id: 10, project_id: 50, title: 'Proj 50 Task' },
      { id: 702, scope_type: 'project', solo_workspace_id: null, team_id: 10, project_id: 51, title: 'Confidential Proj 51 Task' },
      { id: 799, scope_type: 'team', solo_workspace_id: null, team_id: 20, project_id: null, title: 'Other Team Task' },
      { id: 800, scope_type: 'solo', solo_workspace_id: 9, team_id: null, project_id: null, title: 'Solo Private Task' },
    ],
    taskRequests: [
      { id: 901, request_type: 'task_creation', scope_type: 'project', team_id: 10, project_id: 51, requester_id: 2, status: 'cancelled' },
    ],
    teamMembershipEvents: [
      { id: 1, team_membership_id: 101, team_id: 10, user_id: 1, event_type: 'added', previous_role: null, new_role: 'team_member', previous_status: null, new_status: 'active', actor_user_id: 1, reason: 'team_created', created_at: t1 },
      { id: 2, team_membership_id: 102, team_id: 10, user_id: 2, event_type: 'role_changed', previous_role: 'team_member', new_role: 'team_leader', previous_status: 'active', new_status: 'active', actor_user_id: 1, reason: 'Initial lead', created_at: t2 },
      // Cross-team event (must never leak into team 10)
      { id: 9, team_membership_id: 201, team_id: 20, user_id: 4, event_type: 'added', previous_role: null, new_role: 'team_leader', previous_status: null, new_status: 'active', actor_user_id: 4, reason: 'team_created', created_at: t6 },
    ],
    coLeaderDelegationEvents: [
      { id: 10, co_leader_delegation_id: 88, team_membership_id: 103, team_id: 10, user_id: 3, category: 'workload_redistribution', event_type: 'revoked', actor_user_id: 2, reason: 'Rotation', created_at: t3 },
    ],
    projectMembershipEvents: [
      { id: 20, project_membership_id: 501, project_id: 50, team_id: 10, user_id: 3, event_type: 'added', previous_role: null, new_role: 'project_member', previous_status: null, new_status: 'active', actor_user_id: 2, reason: null, created_at: t4 },
      { id: 21, project_membership_id: 502, project_id: 51, team_id: 10, user_id: 2, event_type: 'added', previous_role: null, new_role: 'project_leader', previous_status: null, new_status: 'active', actor_user_id: 2, reason: null, created_at: t4 },
    ],
    taskAuditLogs: [
      {
        id: 30,
        task_id: 700,
        task_request_id: null,
        actor_user_id: 2,
        action_type: 'created',
        before_json: null,
        after_json: JSON.stringify({ scope_type: 'team', team_id: 10, title: 'Team Task One', priority: 'high', due_date: '2026-12-30', assignee_user_id: 3, internal_secret: 'SHOULD_NOT_APPEAR' }),
        created_at: t5,
      },
      {
        id: 31,
        task_id: 701,
        task_request_id: null,
        actor_user_id: 3,
        action_type: 'progress_updated',
        before_json: JSON.stringify({ workflow_status: 'pending', progress_percent: 0 }),
        after_json: JSON.stringify({ workflow_status: 'in_progress', progress_percent: 50 }),
        created_at: t6,
      },
      {
        id: 32,
        task_id: 702,
        task_request_id: null,
        actor_user_id: 2,
        action_type: 'details_updated',
        before_json: JSON.stringify({ description: 'TOP_SECRET_DESC' }),
        after_json: JSON.stringify({ description: 'NEW_SECRET_DESC', priority: 'high' }),
        created_at: t6,
      },
      {
        id: 33,
        task_id: null,
        task_request_id: 901,
        actor_user_id: 2,
        action_type: 'cancelled',
        before_json: JSON.stringify({ status: 'pending', requester_id: 2 }),
        after_json: JSON.stringify({ status: 'cancelled', reason: 'departed' }),
        created_at: t6,
      },
      {
        id: 90,
        task_id: 799,
        task_request_id: null,
        actor_user_id: 4,
        action_type: 'created',
        before_json: null,
        after_json: JSON.stringify({ scope_type: 'team', team_id: 20, title: 'Other Team Task' }),
        created_at: t6,
      },
      {
        id: 91,
        task_id: 800,
        task_request_id: null,
        actor_user_id: 1,
        action_type: 'created',
        before_json: null,
        after_json: JSON.stringify({ scope_type: 'solo', title: 'Solo Private Task' }),
        created_at: t6,
      },
    ],
  };
}

test('listTeamActivity covers all 4 sources, role-scoped project privacy, tie-breaking cursor pagination, filters, and zero PII/secret leakage', async () => {
  const db = createFakeActivityDb(buildRichSeed());
  const actorOwner = { id: 1, accountRole: 'standard_user', accountStatus: 'active' };
  const actorLeader = { id: 2, accountRole: 'standard_user', accountStatus: 'active' };
  const actorMember = { id: 3, accountRole: 'standard_user', accountStatus: 'active' };

  // 1. Owner and Team Leader see ALL 9 team 10 activities (0 cross-team / solo events), newest first with deterministic tie-breaking
  const expectedAllIds = [
    'task_audit_log:33',
    'task_audit_log:32',
    'task_audit_log:31',
    'task_audit_log:30',
    'project_membership_event:21',
    'project_membership_event:20',
    'team_membership_event:2', // t2 === t3: team_membership rank 4 > delegation rank 3
    'co_leader_delegation_event:10',
    'team_membership_event:1',
  ];

  for (const privilegedActor of [actorOwner, actorLeader]) {
    const res = await listTeamActivity(
      { actorUser: privilegedActor, teamId: 10, query: {} },
      { dbOverride: db },
    );
    assert.equal(res.ok, true);
    assert.equal(res.status, 200);
    assert.equal(res.teamId, 10);
    assert.equal(res.pagination.limit, 25);
    assert.equal(res.pagination.hasMore, false);
    assert.equal(res.pagination.nextCursor, null);
    assert.deepEqual(
      res.activities.map((a) => a.id),
      expectedAllIds,
    );

    const rawJson = JSON.stringify(res);
    for (const forbidden of [
      '@secret.test',
      'hash-1',
      'TOP_SECRET_DESC',
      'NEW_SECRET_DESC',
      'SHOULD_NOT_APPEAR',
      'before_json',
      'after_json',
      'Other Team Task',
      'Solo Private Task',
    ]) {
      assert.equal(rawJson.includes(forbidden), false, `Found leaked fragment: ${forbidden}`);
    }

    // Verify details_updated exposes changedFields without raw description text
    const detailsItem = res.activities.find((a) => a.id === 'task_audit_log:32');
    assert.deepEqual(detailsItem.metadata.changedFields, ['description', 'priority']);
    assert.equal(detailsItem.metadata.priority, 'high');
    assert.equal(Object.prototype.hasOwnProperty.call(detailsItem.metadata, 'description'), false);
  }

  // Verify user hydration query strictly selected safe identity columns only
  const userQueries = db.queryLogs.filter((q) => q.table === 'users');
  assert.ok(userQueries.length > 0);
  for (const uq of userQueries) {
    assert.deepEqual(uq.selectedCols, ['id', 'username', 'display_name']);
  }

  // 2. Ordinary team_member project privacy isolation: only team-wide + Project 50 (no Project 51)
  const memberRes = await listTeamActivity(
    { actorUser: actorMember, teamId: 10, query: {} },
    { dbOverride: db },
  );
  assert.equal(memberRes.ok, true);
  assert.deepEqual(
    memberRes.activities.map((a) => a.id),
    [
      'task_audit_log:31',
      'task_audit_log:30',
      'project_membership_event:20',
      'team_membership_event:2',
      'co_leader_delegation_event:10',
      'team_membership_event:1',
    ],
  );
  assert.equal(JSON.stringify(memberRes).includes('Confidential Proj 51 Task'), false);
  assert.equal(JSON.stringify(memberRes).includes('Secret Beta'), false);

  // Member denied filtering by unauthorized project 51 (403); cross-team project 60 -> 404
  const memberDeniedProj = await listTeamActivity(
    { actorUser: actorMember, teamId: 10, query: { projectId: '51' } },
    { dbOverride: db },
  );
  assert.equal(memberDeniedProj.ok, false);
  assert.equal(memberDeniedProj.status, 403);
  assert.equal(memberDeniedProj.code, 'FORBIDDEN');

  const crossTeamProj = await listTeamActivity(
    { actorUser: actorLeader, teamId: 10, query: { projectId: '60' } },
    { dbOverride: db },
  );
  assert.equal(crossTeamProj.ok, false);
  assert.equal(crossTeamProj.status, 404);
  assert.equal(crossTeamProj.code, 'PROJECT_NOT_FOUND');

  const memberAllowedProj = await listTeamActivity(
    { actorUser: actorMember, teamId: 10, query: { projectId: '50' } },
    { dbOverride: db },
  );
  assert.equal(memberAllowedProj.ok, true);
  assert.deepEqual(
    memberAllowedProj.activities.map((a) => a.id),
    ['task_audit_log:31', 'project_membership_event:20'],
  );

  // 3. Stable keyset cursor pagination across ties (page size 3 -> 3 pages -> all 9 items)
  const collected = [];
  let cursor = null;
  for (let pageIdx = 0; pageIdx < 3; pageIdx += 1) {
    const page = await listTeamActivity(
      { actorUser: actorOwner, teamId: 10, query: { limit: 3, ...(cursor ? { cursor } : {}) } },
      { dbOverride: db },
    );
    assert.equal(page.ok, true);
    assert.equal(page.activities.length, 3);
    collected.push(...page.activities.map((a) => a.id));
    if (pageIdx < 2) {
      assert.equal(page.pagination.hasMore, true);
      assert.ok(page.pagination.nextCursor);
      cursor = page.pagination.nextCursor;
    } else {
      assert.equal(page.pagination.hasMore, false);
      assert.equal(page.pagination.nextCursor, null);
    }
  }
  assert.deepEqual(collected, expectedAllIds);

  // Split right between tied t2/t3 items (team_membership_event:2 vs co_leader_delegation_event:10)
  const pageSize7 = await listTeamActivity(
    { actorUser: actorOwner, teamId: 10, query: { limit: 7 } },
    { dbOverride: db },
  );
  assert.equal(pageSize7.pagination.hasMore, true);
  assert.equal(pageSize7.activities[6].id, 'team_membership_event:2');
  const pageAfterTie = await listTeamActivity(
    { actorUser: actorOwner, teamId: 10, query: { limit: 7, cursor: pageSize7.pagination.nextCursor } },
    { dbOverride: db },
  );
  assert.equal(pageAfterTie.pagination.hasMore, false);
  assert.deepEqual(
    pageAfterTie.activities.map((a) => a.id),
    ['co_leader_delegation_event:10', 'team_membership_event:1'],
  );

  // 4. Category, actorUserId, and ISO timestamp window filters
  const catFiltered = await listTeamActivity(
    { actorUser: actorOwner, teamId: 10, query: { category: 'delegation' } },
    { dbOverride: db },
  );
  assert.deepEqual(
    catFiltered.activities.map((a) => a.id),
    ['co_leader_delegation_event:10'],
  );

  const actorFiltered = await listTeamActivity(
    { actorUser: actorOwner, teamId: 10, query: { actorUserId: '3' } },
    { dbOverride: db },
  );
  assert.deepEqual(
    actorFiltered.activities.map((a) => a.id),
    ['task_audit_log:31'],
  );

  const timeWindowFiltered = await listTeamActivity(
    {
      actorUser: actorOwner,
      teamId: 10,
      query: {
        from: '2026-12-15T10:05:00.000Z',
        to: '2026-12-15T10:15:00.000Z',
      },
    },
    { dbOverride: db },
  );
  assert.deepEqual(
    timeWindowFiltered.activities.map((a) => a.id),
    [
      'task_audit_log:30',
      'project_membership_event:21',
      'project_membership_event:20',
      'team_membership_event:2',
      'co_leader_delegation_event:10',
    ],
  );
});

test('listTeamActivity enforces authorization boundaries, archived state, invalid query/cursor rejection, and empty feed', async () => {
  const db = createFakeActivityDb(buildRichSeed());
  const actorOwner = { id: 1, accountRole: 'standard_user', accountStatus: 'active' };
  const actorOther = { id: 4, accountRole: 'standard_user', accountStatus: 'active' }; // left team 10
  const actorRemoved = { id: 5, accountRole: 'standard_user', accountStatus: 'active' }; // removed team 10
  const actorOutsider = { id: 99, accountRole: 'standard_user', accountStatus: 'active' };
  const actorSysAdmin = { id: 999, accountRole: 'system_admin', accountStatus: 'active' };

  // Removed, left, outsider, system_admin -> 403 FORBIDDEN on team 10 & archived team 30
  for (const denied of [actorRemoved, actorOther, actorOutsider, actorSysAdmin]) {
    for (const targetTeamId of [10, 30]) {
      const res = await listTeamActivity(
        { actorUser: denied, teamId: targetTeamId, query: {} },
        { dbOverride: db },
      );
      assert.equal(res.ok, false);
      assert.equal(res.status, 403);
      assert.equal(res.code, 'FORBIDDEN');
    }
  }

  // Missing team -> 404 TEAM_NOT_FOUND
  const missingTeam = await listTeamActivity(
    { actorUser: actorOwner, teamId: 9999, query: {} },
    { dbOverride: db },
  );
  assert.equal(missingTeam.status, 404);
  assert.equal(missingTeam.code, 'TEAM_NOT_FOUND');

  // Archived team for active member -> 409 TEAM_ARCHIVED
  const archivedRes = await listTeamActivity(
    { actorUser: actorOwner, teamId: 30, query: {} },
    { dbOverride: db },
  );
  assert.equal(archivedRes.status, 409);
  assert.equal(archivedRes.code, 'TEAM_ARCHIVED');

  // Invalid cursors & filter parameters -> 422 VALIDATION_ERROR
  const badJsonCursor = Buffer.from('{"t":"not-iso"}', 'utf8').toString('base64url');
  const badRankCursor = Buffer.from(
    JSON.stringify({ t: '2026-12-15T10:00:00.000Z', sr: 99, id: 1 }),
    'utf8',
  ).toString('base64url');
  const validCursor = encodeActivityCursor({
    occurredAt: new Date('2026-12-15T10:00:00.000Z'),
    sourceRank: 4,
    sourceId: 1,
  });
  assert.ok(validCursor);

  for (const invalidQuery of [
    { limit: '0' },
    { limit: '101' },
    { limit: 'abc' },
    { category: 'notifications' },
    { projectId: '0' },
    { projectId: 'abc' },
    { actorUserId: '-5' },
    { from: 'not-a-timestamp' },
    { to: '2026-02-30T10:00:00.000Z' },
    { from: '2026-12-15T12:00:00Z', to: '2026-12-15T11:00:00Z' },
    { cursor: 'not!valid!base64!' },
    { cursor: badJsonCursor },
    { cursor: badRankCursor },
  ]) {
    const res = await listTeamActivity(
      { actorUser: actorOwner, teamId: 10, query: invalidQuery },
      { dbOverride: db },
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 422);
    assert.equal(res.code, 'VALIDATION_ERROR');
  }

  // Empty team activity feed
  const emptyDb = createFakeActivityDb({
    users: [{ id: 1, username: 'owner_u', display_name: 'Owner' }],
    teams: [{ id: 40, name: 'Empty Team', slug: 'empty-team', owner_user_id: 1, status: 'active' }],
    teamMemberships: [{ id: 401, team_id: 40, user_id: 1, team_role: 'team_member', status: 'active' }],
  });
  const emptyRes = await listTeamActivity(
    { actorUser: actorOwner, teamId: 40, query: {} },
    { dbOverride: emptyDb },
  );
  assert.equal(emptyRes.ok, true);
  assert.equal(emptyRes.status, 200);
  assert.deepEqual(emptyRes.activities, []);
  assert.deepEqual(emptyRes.pagination, { limit: 25, hasMore: false, nextCursor: null });
});
