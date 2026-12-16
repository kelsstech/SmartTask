const test = require('node:test');
const assert = require('node:assert/strict');

const {
  archiveProject,
  createProject,
  getProjectDetails,
  listTeamProjects,
  updateProject,
} = require('../src/services/projectService');

function cloneRow(row) {
  const copy = { ...row };
  for (const [key, val] of Object.entries(copy)) {
    if (val instanceof Date) {
      copy[key] = new Date(val.getTime());
    }
  }
  return copy;
}

function createFakeProjectDb({
  users = [],
  teams = [],
  teamMemberships = [],
  projects = [],
  projectMemberships = [],
  projectMembershipEvents = [],
  taskRequests = [],
  approvalDecisions = [],
  failOnInsertTable = null,
  failOnUpdateTable = null,
} = {}) {
  const state = {
    users: users.map(cloneRow),
    teams: teams.map(cloneRow),
    team_memberships: teamMemberships.map(cloneRow),
    projects: projects.map(cloneRow),
    project_memberships: projectMemberships.map(cloneRow),
    project_membership_events: projectMembershipEvents.map(cloneRow),
    task_requests: taskRequests.map(cloneRow),
    approval_decisions: approvalDecisions.map(cloneRow),
    nextIds: {
      projects: projects.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      project_memberships:
        projectMemberships.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      project_membership_events:
        projectMembershipEvents.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) +
        1,
    },
  };

  const forUpdateLog = [];

  function cloneState(src) {
    return {
      users: src.users.map(cloneRow),
      teams: src.teams.map(cloneRow),
      team_memberships: src.team_memberships.map(cloneRow),
      projects: src.projects.map(cloneRow),
      project_memberships: src.project_memberships.map(cloneRow),
      project_membership_events: src.project_membership_events.map(cloneRow),
      task_requests: src.task_requests.map(cloneRow),
      approval_decisions: src.approval_decisions.map(cloneRow),
      nextIds: { ...src.nextIds },
    };
  }

  function commitState(nextState) {
    for (const key of Object.keys(nextState)) {
      if (key === 'nextIds') {
        state.nextIds = { ...nextState.nextIds };
      } else {
        state[key] = nextState[key].map(cloneRow);
      }
    }
  }

  function buildHandle(targetState, activeForUpdateLog = null) {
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

      function matches(row) {
        return predicates.every((p) => {
          if (p.type === 'eqObj') {
            return Object.entries(p.obj).every(([k, v]) => getColVal(row, k) === v);
          }
          if (p.type === 'in') {
            return p.values.includes(getColVal(row, p.col));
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
            out[asMatch[2]] = getColVal(row, asMatch[1].trim());
          } else {
            const key = clean.split('.').pop();
            out[key] = getColVal(row, clean);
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
          const mergedRows = [];
          for (const l of rows) {
            for (const r of joinRows) {
              if (readVal(l, r, j.leftCol) === readVal(l, r, j.rightCol)) {
                const merged = { ...l };
                for (const [k, v] of Object.entries(r)) {
                  merged[`${j.alias}.${k}`] = v;
                  if (!(k in merged)) {
                    merged[k] = v;
                  }
                }
                mergedRows.push(merged);
              }
            }
          }
          rows = mergedRows;
        }

        const filtered = rows.filter(matches);
        for (const ord of orders) {
          filtered.sort((a, b) => {
            const av = getColVal(a, ord.col);
            const bv = getColVal(b, ord.col);
            if (av === bv) return 0;
            if (ord.dir === 'desc') return av < bv ? 1 : -1;
            return av < bv ? -1 : 1;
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
          if (activeForUpdateLog) {
            activeForUpdateLog.push(baseTable);
          }
          return q;
        },
        async first() {
          const rows = runRows();
          return rows[0] ? { ...rows[0] } : undefined;
        },
        async insert(payload) {
          if (failOnInsertTable && failOnInsertTable === baseTable) {
            throw new Error(`Simulated insert failure on ${baseTable}`);
          }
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
          if (failOnUpdateTable && failOnUpdateTable === baseTable) {
            throw new Error(`Simulated update failure on ${baseTable}`);
          }
          const now = new Date();
          let updated = 0;
          for (const row of targetState[baseTable] || []) {
            if (matches(row)) {
              Object.assign(row, patch);
              if (!('updated_at' in patch) && 'updated_at' in row) {
                row.updated_at = now;
              }
              updated += 1;
            }
          }
          return updated;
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
    db.raw = async () => [[{ threadId: 601 }]];
    db.transaction = async (work) => {
      const staged = cloneState(targetState);
      const trx = buildHandle(staged, forUpdateLog);
      const result = await work(trx);
      commitState(staged);
      return result;
    };
    return db;
  }

  return {
    db: buildHandle(state, forUpdateLog),
    state,
    forUpdateLog,
  };
}

function buildBaselineFixture(overrides = {}) {
  return createFakeProjectDb({
    users: [
      { id: 1, username: 'owner', display_name: 'Owner', account_status: 'active' },
      { id: 2, username: 'leader', display_name: 'Team Leader', account_status: 'active' },
      { id: 3, username: 'alice', display_name: 'Alice Project Lead', account_status: 'active' },
      { id: 4, username: 'bob', display_name: 'Bob Member', account_status: 'active' },
      { id: 5, username: 'removed_user', display_name: 'Removed User', account_status: 'active' },
      { id: 6, username: 'left_user', display_name: 'Left User', account_status: 'active' },
      { id: 9, username: 'sysadmin', display_name: 'Sys Admin', account_status: 'active' },
    ],
    teams: [
      {
        id: 10,
        name: 'Product Eng',
        slug: 'product-eng',
        owner_user_id: 1,
        timezone: 'UTC',
        status: 'active',
        created_by: 1,
        archived_at: null,
      },
      {
        id: 11,
        name: 'Archived Team',
        slug: 'archived-team',
        owner_user_id: 1,
        timezone: 'UTC',
        status: 'archived',
        created_by: 1,
        archived_at: new Date('2026-12-01T00:00:00.000Z'),
      },
    ],
    teamMemberships: [
      { id: 21, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active' },
      { id: 22, team_id: 10, user_id: 2, team_role: 'team_leader', status: 'active' },
      { id: 23, team_id: 10, user_id: 3, team_role: 'team_member', status: 'active' },
      { id: 24, team_id: 10, user_id: 4, team_role: 'team_member', status: 'active' },
      { id: 25, team_id: 10, user_id: 5, team_role: 'team_member', status: 'removed' },
      { id: 26, team_id: 10, user_id: 6, team_role: 'team_member', status: 'left' },
      { id: 27, team_id: 11, user_id: 2, team_role: 'team_leader', status: 'active' },
    ],
    projects: [
      {
        id: 101,
        team_id: 10,
        name: 'Alpha Project',
        description: 'Primary team project',
        timezone: 'Asia/Manila',
        status: 'active',
        created_by: 2,
        created_at: new Date('2026-12-10T00:00:00.000Z'),
        updated_at: new Date('2026-12-10T00:00:00.000Z'),
        archived_at: null,
      },
      {
        id: 102,
        team_id: 10,
        name: 'Beta Project',
        description: null,
        timezone: null,
        status: 'active',
        created_by: 2,
        created_at: new Date('2026-12-11T00:00:00.000Z'),
        updated_at: new Date('2026-12-11T00:00:00.000Z'),
        archived_at: null,
      },
      {
        id: 103,
        team_id: 10,
        name: 'Legacy Project',
        description: 'Already archived',
        timezone: null,
        status: 'archived',
        created_by: 2,
        created_at: new Date('2026-12-01T00:00:00.000Z'),
        updated_at: new Date('2026-12-02T00:00:00.000Z'),
        archived_at: new Date('2026-12-02T00:00:00.000Z'),
      },
      {
        id: 104,
        team_id: 11,
        name: 'Archived Team Project',
        description: null,
        timezone: null,
        status: 'active',
        created_by: 2,
        created_at: new Date('2026-12-01T00:00:00.000Z'),
        updated_at: new Date('2026-12-01T00:00:00.000Z'),
        archived_at: null,
      },
    ],
    projectMemberships: [
      { id: 201, project_id: 101, team_id: 10, team_membership_id: 23, user_id: 3, project_role: 'project_leader', status: 'active', joined_at: new Date('2026-12-10T00:00:00.000Z') },
      { id: 202, project_id: 101, team_id: 10, team_membership_id: 24, user_id: 4, project_role: 'project_member', status: 'active', joined_at: new Date('2026-12-10T00:00:00.000Z') },
      // Removed project membership for Alice on 102 should NOT grant access
      { id: 203, project_id: 102, team_id: 10, team_membership_id: 23, user_id: 3, project_role: 'project_member', status: 'removed', joined_at: new Date('2026-12-10T00:00:00.000Z') },
      // Removed/left parent-team users still having stale active row must still be denied!
      { id: 204, project_id: 101, team_id: 10, team_membership_id: 25, user_id: 5, project_role: 'project_member', status: 'active', joined_at: new Date('2026-12-10T00:00:00.000Z') },
      { id: 205, project_id: 101, team_id: 10, team_membership_id: 26, user_id: 6, project_role: 'project_member', status: 'active', joined_at: new Date('2026-12-10T00:00:00.000Z') },
      // Archived project membership
      { id: 206, project_id: 103, team_id: 10, team_membership_id: 23, user_id: 3, project_role: 'project_leader', status: 'active', joined_at: new Date('2026-12-01T00:00:00.000Z') },
    ],
    ...overrides,
  });
}

const actorOwner = { id: 1, accountRole: 'standard_user', accountStatus: 'active' };
const actorLeader = { id: 2, accountRole: 'standard_user', accountStatus: 'active' };
const actorAlice = { id: 3, accountRole: 'standard_user', accountStatus: 'active' };
const actorBob = { id: 4, accountRole: 'standard_user', accountStatus: 'active' };
const actorRemoved = { id: 5, accountRole: 'standard_user', accountStatus: 'active' };
const actorLeft = { id: 6, accountRole: 'standard_user', accountStatus: 'active' };
const actorAdmin = { id: 9, accountRole: 'system_admin', accountStatus: 'active' };

test('createProject enforces active Team Leader only, separates Team Owner and System Admin, creates zero Phase 3B memberships, and validates fields', async () => {
  const { db, state, forUpdateLog } = buildBaselineFixture();

  // Team Owner without team_leader role denied
  const ownerDenied = await createProject(
    { actorUser: actorOwner, teamId: 10, payload: { name: 'Owner Attempt' } },
    { dbOverride: db },
  );
  assert.equal(ownerDenied.ok, false);
  assert.equal(ownerDenied.status, 403);
  assert.equal(ownerDenied.code, 'TEAM_LEADER_REQUIRED');

  // Regular member denied
  const memberDenied = await createProject(
    { actorUser: actorAlice, teamId: 10, payload: { name: 'Member Attempt' } },
    { dbOverride: db },
  );
  assert.equal(memberDenied.ok, false);
  assert.equal(memberDenied.status, 403);
  assert.equal(memberDenied.code, 'TEAM_LEADER_REQUIRED');

  // Unmembered System Admin denied
  const adminDenied = await createProject(
    { actorUser: actorAdmin, teamId: 10, payload: { name: 'Admin Attempt' } },
    { dbOverride: db },
  );
  assert.equal(adminDenied.ok, false);
  assert.equal(adminDenied.status, 403);
  assert.equal(adminDenied.code, 'FORBIDDEN');

  // Archived team denied
  const archivedTeamRes = await createProject(
    { actorUser: actorLeader, teamId: 11, payload: { name: 'Blocked Archive' } },
    { dbOverride: db },
  );
  assert.equal(archivedTeamRes.ok, false);
  assert.equal(archivedTeamRes.status, 409);
  assert.equal(archivedTeamRes.code, 'TEAM_ARCHIVED');

  // Unknown and privilege fields rejected (422)
  for (const badPayload of [
    { name: '   ' },
    { name: 'a'.repeat(161) },
    { name: 'Valid', timezone: 'Mars/Olympus' },
    { name: 'Valid', description: 123 },
    { name: 'Valid', team_id: 99 },
    { name: 'Valid', status: 'archived' },
    { name: 'Valid', slug: 'invented-slug' },
    { name: 'Valid', archivedBy: 2 },
    { name: 'Valid', leaderUserId: 3 },
  ]) {
    const invalid = await createProject(
      { actorUser: actorLeader, teamId: 10, payload: badPayload },
      { dbOverride: db },
    );
    assert.equal(invalid.ok, false);
    assert.equal(invalid.status, 422);
    assert.equal(invalid.code, 'VALIDATION_ERROR');
  }

  const membershipCountBefore = state.project_memberships.length;
  const eventCountBefore = state.project_membership_events.length;

  // Active Team Leader creates project cleanly
  const created = await createProject(
    {
      actorUser: actorLeader,
      teamId: 10,
      payload: {
        name: '  Gamma Initiative  ',
        description: '  Phase 3A project  ',
        timezone: 'America/New_York',
      },
    },
    { dbOverride: db },
  );

  assert.equal(created.ok, true);
  assert.equal(created.status, 201);
  assert.equal(created.project.name, 'Gamma Initiative');
  assert.equal(created.project.description, 'Phase 3A project');
  assert.equal(created.project.timezone, 'America/New_York');
  assert.equal(created.project.status, 'active');
  assert.equal(created.project.teamId, 10);
  assert.equal(created.project.createdBy, 2);
  assert.equal(created.project.archivedAt, null);
  assert.equal(created.project.membership, null);

  // Must NOT auto-create project memberships in Phase 3A
  assert.equal(state.project_memberships.length, membershipCountBefore);
  assert.equal(state.project_membership_events.length, eventCountBefore);

  // Canonical lock order verified: teams -> team_memberships -> projects
  assert.deepEqual(forUpdateLog.slice(-3), ['teams', 'team_memberships', 'projects']);
});

test('listTeamProjects isolates Team Members to active project memberships while Team Leaders see all active projects in team', async () => {
  const { db } = buildBaselineFixture();

  // Team Leader sees both active projects 101 and 102 (NOT archived 103)
  const leaderList = await listTeamProjects(
    { actorUser: actorLeader, teamId: 10 },
    { dbOverride: db },
  );
  assert.equal(leaderList.ok, true);
  assert.deepEqual(
    leaderList.projects.map((p) => p.id),
    [102, 101],
  );

  // Alice sees ONLY active project 101 (excluded: 102 removed membership, 103 archived project)
  const aliceList = await listTeamProjects(
    { actorUser: actorAlice, teamId: 10 },
    { dbOverride: db },
  );
  assert.equal(aliceList.ok, true);
  assert.deepEqual(
    aliceList.projects.map((p) => p.id),
    [101],
  );
  assert.equal(aliceList.projects[0].membership.projectRole, 'project_leader');

  // Team Owner with zero active project memberships sees []
  const ownerList = await listTeamProjects(
    { actorUser: actorOwner, teamId: 10 },
    { dbOverride: db },
  );
  assert.equal(ownerList.ok, true);
  assert.deepEqual(ownerList.projects, []);

  // Removed/left parent-team users and unmembered System Admin denied (403)
  for (const deniedActor of [actorRemoved, actorLeft, actorAdmin]) {
    const denied = await listTeamProjects(
      { actorUser: deniedActor, teamId: 10 },
      { dbOverride: db },
    );
    assert.equal(denied.ok, false);
    assert.equal(denied.status, 403);
    assert.equal(denied.code, 'FORBIDDEN');
  }
});

test('getProjectDetails permits active Project Member and Team Leader, enforces removed/left/admin/owner isolation, and rejects archived resources', async () => {
  const { db } = buildBaselineFixture();

  const leaderView = await getProjectDetails(
    { actorUser: actorLeader, projectId: 102 },
    { dbOverride: db },
  );
  assert.equal(leaderView.ok, true);
  assert.equal(leaderView.project.id, 102);

  const memberView = await getProjectDetails(
    { actorUser: actorBob, projectId: 101 },
    { dbOverride: db },
  );
  assert.equal(memberView.ok, true);
  assert.equal(memberView.project.membership.projectRole, 'project_member');

  // Team Owner not in project 101 denied
  const ownerDenied = await getProjectDetails(
    { actorUser: actorOwner, projectId: 101 },
    { dbOverride: db },
  );
  assert.equal(ownerDenied.status, 403);
  assert.equal(ownerDenied.code, 'FORBIDDEN');

  // Removed project member on 102 denied
  const removedProjMember = await getProjectDetails(
    { actorUser: actorAlice, projectId: 102 },
    { dbOverride: db },
  );
  assert.equal(removedProjMember.status, 403);
  assert.equal(removedProjMember.code, 'FORBIDDEN');

  // Removed/left parent-team members & System Admin denied
  for (const deniedActor of [actorRemoved, actorLeft, actorAdmin]) {
    const res = await getProjectDetails(
      { actorUser: deniedActor, projectId: 101 },
      { dbOverride: db },
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 403);
    assert.equal(res.code, 'FORBIDDEN');
  }

  // Archived project / archived team detail access rejected with 409 conflict
  const archivedProjRes = await getProjectDetails(
    { actorUser: actorAlice, projectId: 103 },
    { dbOverride: db },
  );
  assert.equal(archivedProjRes.status, 409);
  assert.equal(archivedProjRes.code, 'PROJECT_ARCHIVED');

  const archivedTeamProjRes = await getProjectDetails(
    { actorUser: actorLeader, projectId: 104 },
    { dbOverride: db },
  );
  assert.equal(archivedTeamProjRes.status, 409);
  assert.equal(archivedTeamProjRes.code, 'TEAM_ARCHIVED');
});

test('updateProject requires active Team Leader (denies Project Leader and Team Owner), rejects privilege fields and archived projects, and updates cleanly', async () => {
  const { db, state, forUpdateLog } = buildBaselineFixture();

  // Active Project Leader (Alice) cannot edit official project definition -> 403 TEAM_LEADER_REQUIRED
  const projLeaderDenied = await updateProject(
    {
      actorUser: actorAlice,
      projectId: 101,
      payload: { name: 'Hijacked' },
    },
    { dbOverride: db },
  );
  assert.equal(projLeaderDenied.ok, false);
  assert.equal(projLeaderDenied.status, 403);
  assert.equal(projLeaderDenied.code, 'TEAM_LEADER_REQUIRED');

  // Team Owner without team_leader denied -> 403 FORBIDDEN (not in project 101)
  const ownerDenied = await updateProject(
    { actorUser: actorOwner, projectId: 101, payload: { name: 'Owner Edit' } },
    { dbOverride: db },
  );
  assert.equal(ownerDenied.status, 403);

  // Unknown/empty/privilege payloads rejected (422)
  for (const badPayload of [
    {},
    { status: 'archived' },
    { teamId: 99 },
    { createdBy: 1 },
    { name: 'Valid', unknownField: true },
  ]) {
    const res = await updateProject(
      { actorUser: actorLeader, projectId: 101, payload: badPayload },
      { dbOverride: db },
    );
    assert.equal(res.status, 422);
    assert.equal(res.code, 'VALIDATION_ERROR');
  }

  // Archived project write denied
  const archivedRes = await updateProject(
    { actorUser: actorLeader, projectId: 103, payload: { name: 'Cannot Edit' } },
    { dbOverride: db },
  );
  assert.equal(archivedRes.status, 409);
  assert.equal(archivedRes.code, 'PROJECT_ARCHIVED');

  forUpdateLog.length = 0;

  // Team Leader updates name, description, and clears timezone to null cleanly
  const updated = await updateProject(
    {
      actorUser: actorLeader,
      projectId: 101,
      payload: {
        name: '  Alpha Renamed  ',
        description: null,
        timezone: null,
      },
    },
    { dbOverride: db },
  );

  assert.equal(updated.ok, true);
  assert.equal(updated.status, 200);
  assert.equal(updated.project.name, 'Alpha Renamed');
  assert.equal(updated.project.description, null);
  assert.equal(updated.project.timezone, null);
  assert.equal(state.projects.find((p) => p.id === 101).name, 'Alpha Renamed');

  assert.deepEqual(forUpdateLog, [
    'teams',
    'team_memberships',
    'projects',
    'project_memberships',
  ]);
});

test('archiveProject enforces Approved Option 1 pending-request block, preserves memberships/decisions, locks canonically, and rolls back on failure', async () => {
  const { db, state, forUpdateLog } = buildBaselineFixture({
    taskRequests: [
      // Pending request for project 101 -> blocks archiving 101
      { id: 701, scope_type: 'project', team_id: 10, project_id: 101, task_id: null, request_type: 'task_creation', requester_id: 3, status: 'pending' },
      // Already approved request for project 102 -> does NOT block 102
      { id: 702, scope_type: 'project', team_id: 10, project_id: 102, task_id: null, request_type: 'task_creation', requester_id: 3, status: 'approved' },
      // Team-scoped pending request -> does NOT block project 102
      { id: 703, scope_type: 'team', team_id: 10, project_id: null, task_id: null, request_type: 'task_creation', requester_id: 3, status: 'pending' },
    ],
  });

  // Project Leader cannot archive project -> 403 TEAM_LEADER_REQUIRED
  const projLeaderDenied = await archiveProject(
    { actorUser: actorAlice, projectId: 101, payload: {} },
    { dbOverride: db },
  );
  assert.equal(projLeaderDenied.status, 403);
  assert.equal(projLeaderDenied.code, 'TEAM_LEADER_REQUIRED');

  // Unknown field on archive rejected -> 422
  const unknownField = await archiveProject(
    { actorUser: actorLeader, projectId: 101, payload: { archivedBy: 2 } },
    { dbOverride: db },
  );
  assert.equal(unknownField.status, 422);

  // Project 101 blocked by pending request 701 -> 409 PROJECT_HAS_PENDING_REQUESTS
  forUpdateLog.length = 0;
  const blocked = await archiveProject(
    { actorUser: actorLeader, projectId: 101 },
    { dbOverride: db },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.code, 'PROJECT_HAS_PENDING_REQUESTS');
  assert.equal(state.projects.find((p) => p.id === 101).status, 'active');
  assert.equal(state.task_requests.find((r) => r.id === 701).status, 'pending');
  assert.equal(state.approval_decisions.length, 0);

  // Canonical lock order verified: teams -> team_memberships -> projects -> project_memberships -> task_requests
  assert.deepEqual(forUpdateLog, [
    'teams',
    'team_memberships',
    'projects',
    'project_memberships',
    'task_requests',
  ]);

  // Project 102 has zero pending project requests -> archives cleanly!
  const membershipsBefore = state.project_memberships.map(cloneRow);
  const archived = await archiveProject(
    { actorUser: actorLeader, projectId: 102 },
    { dbOverride: db },
  );
  assert.equal(archived.ok, true);
  assert.equal(archived.status, 200);
  assert.equal(archived.project.status, 'archived');
  assert.ok(archived.project.archivedAt !== null);

  // Preserves project_memberships and requests untouched
  assert.equal(state.project_memberships.length, membershipsBefore.length);
  assert.equal(state.task_requests.find((r) => r.id === 702).status, 'approved');
  assert.equal(state.task_requests.find((r) => r.id === 703).status, 'pending');
  assert.equal(state.approval_decisions.length, 0);

  // Rollback verification on DB failure
  const rollbackFixture = buildBaselineFixture({
    failOnUpdateTable: 'projects',
  });
  await assert.rejects(() =>
    archiveProject(
      { actorUser: actorLeader, projectId: 102 },
      { dbOverride: rollbackFixture.db },
    ),
  );
  assert.equal(
    rollbackFixture.state.projects.find((p) => p.id === 102).status,
    'active',
  );
  assert.equal(
    rollbackFixture.state.projects.find((p) => p.id === 102).archived_at,
    null,
  );
});
