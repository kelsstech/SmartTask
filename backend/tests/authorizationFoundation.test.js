const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const {
  ACCOUNT_ROLES,
  CANONICAL_LOCK_ORDER,
  CANONICAL_REQUEST_TYPES,
  DISALLOWED_CO_LEADER_DELEGATION_CATEGORIES,
  PROJECT_LEADER_APPROVABLE_REQUEST_TYPES,
  PROJECT_ROLES,
  TEAM_ROLES,
  authorizeSoloWorkspaceAccess,
  createLockOrderTracker,
  evaluateDirectTaskReassignment,
  evaluateProjectAccess,
  evaluateRequestApprovalAuthority,
  evaluateTeamAccess,
  isActiveCoLeaderDelegation,
  isSystemAdmin,
  runLockedAuthorization,
  runReadAuthorization,
  validateCoLeaderDelegationCategory,
  verifyCoLeaderDelegationAccess,
  verifyProjectAccess,
  verifyTeamAccess,
} = require('../src/services/authorizationService');
const {
  createRequireProjectAccess,
  createRequireSystemAdmin,
  createRequireTeamAccess,
} = require('../src/middleware/authorizationMiddleware');
const { createSoloTaskController } = require('../src/controllers/soloTaskController');
const { createSoloTaskRouter } = require('../src/routes/soloTaskRoutes');
const { createRequireAuth } = require('../src/middleware/authMiddleware');
const { createRequireCsrf } = require('../src/middleware/csrfMiddleware');
const { listSoloTasks } = require('../src/services/soloTaskService');

function createFakeAuthDb({
  teams = [],
  teamMemberships = [],
  coLeaderDelegations = [],
  projects = [],
  projectMemberships = [],
  soloWorkspaces = [],
  tasks = [],
} = {}) {
  const state = {
    teams: teams.map((r) => ({ ...r })),
    team_memberships: teamMemberships.map((r) => ({ ...r })),
    co_leader_delegations: coLeaderDelegations.map((r) => ({ ...r })),
    projects: projects.map((r) => ({ ...r })),
    project_memberships: projectMemberships.map((r) => ({ ...r })),
    solo_workspaces: soloWorkspaces.map((r) => ({ ...r })),
    tasks: tasks.map((r) => ({ ...r })),
    task_completion_events: [],
    task_reopen_events: [],
  };
  const forUpdateLog = [];

  function makeQuery(tableSpec) {
    const [tableName] = String(tableSpec).trim().split(/\s+as\s+/i);
    const predicates = [];

    function runRows() {
      return (state[tableName] || []).filter((row) =>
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
        forUpdateLog.push(tableName);
        return q;
      },
      async first() {
        const rows = runRows();
        return rows[0];
      },
      then(resolve) {
        resolve(runRows());
      },
    };

    return q;
  }

  function db(tableSpec) {
    return makeQuery(tableSpec);
  }

  db.transaction = async (work) => {
    const trx = (tableSpec) => makeQuery(tableSpec);
    trx.raw = async () => [[{ threadId: 777 }]];
    return work(trx);
  };
  db.forUpdateLog = forUpdateLog;
  db.state = state;

  return db;
}

function makeMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

async function runMiddleware(middleware, req) {
  const res = makeMockRes();
  let nextCalled = false;
  await middleware(req, res, () => {
    nextCalled = true;
  });
  return { res, nextCalled };
}

test('1. createRequireSystemAdmin permits system_admin and rejects non-admins or unauthenticated users', async () => {
  const middleware = createRequireSystemAdmin({
    resolveSessionFn: async () => ({ status: 'missing', session: null, user: null }),
  });

  // Unauthenticated -> 401
  const unauth = await runMiddleware(middleware, { cookies: {} });
  assert.equal(unauth.nextCalled, false);
  assert.equal(unauth.res.statusCode, 401);
  assert.equal(unauth.res.body.code, 'UNAUTHENTICATED');

  // Authenticated standard_user -> 403
  const standardRes = await runMiddleware(middleware, {
    authUser: { id: 10, accountRole: ACCOUNT_ROLES.STANDARD_USER, accountStatus: 'active' },
  });
  assert.equal(standardRes.nextCalled, false);
  assert.equal(standardRes.res.statusCode, 403);
  assert.equal(standardRes.res.body.code, 'SYSTEM_ADMIN_REQUIRED');

  // Authenticated system_admin -> allowed
  const adminRes = await runMiddleware(middleware, {
    authUser: { id: 1, accountRole: ACCOUNT_ROLES.SYSTEM_ADMIN, accountStatus: 'active' },
  });
  assert.equal(adminRes.nextCalled, true);
  assert.equal(isSystemAdmin({ accountRole: 'system_admin', accountStatus: 'active' }), true);
});

test('2 & 17. Standard User and System Admin cannot bypass private Solo Workspace, Team, Project, or Request ownership checks', async () => {
  const soloOwner = { id: 11, accountRole: ACCOUNT_ROLES.STANDARD_USER };
  const otherStandardUser = { id: 12, accountRole: ACCOUNT_ROLES.STANDARD_USER };
  const systemAdminUser = { id: 1, accountRole: ACCOUNT_ROLES.SYSTEM_ADMIN, accountStatus: 'active' };
  const workspace = { id: 101, owner_user_id: 11 };

  assert.equal(
    authorizeSoloWorkspaceAccess({ actorUser: soloOwner, workspace }).ok,
    true,
  );

  // Another standard user denied
  const nonOwnerRes = authorizeSoloWorkspaceAccess({
    actorUser: otherStandardUser,
    workspace,
  });
  assert.equal(nonOwnerRes.ok, false);
  assert.equal(nonOwnerRes.status, 403);

  // System Admin explicitly denied private Solo Workspace access
  const adminSoloRes = authorizeSoloWorkspaceAccess({
    actorUser: systemAdminUser,
    workspace,
  });
  assert.equal(adminSoloRes.ok, false);
  assert.equal(adminSoloRes.status, 403);

  // System Admin without Team/Project membership denied collaborative team, project, direct reassign, and approval
  const db = createFakeAuthDb({
    teams: [{ id: 10, owner_user_id: 2, status: 'active' }],
    teamMemberships: [
      { id: 100, team_id: 10, user_id: 2, team_role: 'team_leader', status: 'active' },
    ],
    projects: [{ id: 50, team_id: 10, status: 'active' }],
    projectMemberships: [
      { id: 200, project_id: 50, team_id: 10, team_membership_id: 100, user_id: 2, project_role: 'project_leader', status: 'active' },
    ],
  });

  const adminTeamRes = await verifyTeamAccess(db, { actorUser: systemAdminUser, teamId: 10 });
  assert.equal(adminTeamRes.ok, false);
  assert.equal(adminTeamRes.status, 403);

  const adminProjRes = await verifyProjectAccess(db, { actorUser: systemAdminUser, projectId: 50 });
  assert.equal(adminProjRes.ok, false);
  assert.equal(adminProjRes.status, 403);

  const adminReassignRes = evaluateDirectTaskReassignment({
    actorUser: systemAdminUser,
    team: db.state.teams[0],
    teamMembership: null,
    task: { id: 9, scope_type: 'team', team_id: 10, project_id: null, is_archived: 0 },
  });
  assert.equal(adminReassignRes.ok, false);
  assert.equal(adminReassignRes.status, 403);

  const adminApproveRes = evaluateRequestApprovalAuthority({
    actorUser: systemAdminUser,
    request: {
      id: 7,
      request_type: 'task_creation',
      scope_type: 'team',
      team_id: 10,
      project_id: null,
      requester_id: 5,
      status: 'pending',
    },
    team: db.state.teams[0],
    teamMembership: null,
  });
  assert.equal(adminApproveRes.ok, false);
  assert.equal(adminApproveRes.status, 403);
});

test('3. Team Owner and Team Leader are evaluated independently and are not interchangeable', async () => {
  const db = createFakeAuthDb({
    teams: [{ id: 10, owner_user_id: 20, status: 'active' }],
    teamMemberships: [
      // Owner is only a team_member
      { id: 1, team_id: 10, user_id: 20, team_role: 'team_member', status: 'active' },
      // Non-owner is team_leader
      { id: 2, team_id: 10, user_id: 21, team_role: 'team_leader', status: 'active' },
    ],
  });

  // Owner with team_member role passes requireOwner, fails requireRole: team_leader
  const ownerPass = await verifyTeamAccess(db, {
    actorUser: { id: 20 },
    teamId: 10,
    requireOwner: true,
  });
  assert.equal(ownerPass.ok, true);
  assert.equal(ownerPass.authContext.isTeamOwner, true);
  assert.equal(ownerPass.authContext.isTeamLeader, false);

  const ownerAsLeaderFail = await verifyTeamAccess(db, {
    actorUser: { id: 20 },
    teamId: 10,
    requireRole: TEAM_ROLES.LEADER,
  });
  assert.equal(ownerAsLeaderFail.ok, false);
  assert.equal(ownerAsLeaderFail.status, 403);
  assert.equal(ownerAsLeaderFail.code, 'TEAM_LEADER_REQUIRED');

  // Team Leader who is not owner passes requireRole: team_leader, fails requireOwner
  const leaderPass = await verifyTeamAccess(db, {
    actorUser: { id: 21 },
    teamId: 10,
    requireRole: TEAM_ROLES.LEADER,
  });
  assert.equal(leaderPass.ok, true);
  assert.equal(leaderPass.authContext.isTeamLeader, true);
  assert.equal(leaderPass.authContext.isTeamOwner, false);

  const leaderAsOwnerFail = await verifyTeamAccess(db, {
    actorUser: { id: 21 },
    teamId: 10,
    requireOwner: true,
  });
  assert.equal(leaderAsOwnerFail.ok, false);
  assert.equal(leaderAsOwnerFail.status, 403);
  assert.equal(leaderAsOwnerFail.code, 'TEAM_OWNER_REQUIRED');
});

test('4, 5 & 6. Team Leader, Team Member, and removed/left membership enforcement', async () => {
  const db = createFakeAuthDb({
    teams: [
      { id: 10, owner_user_id: 1, status: 'active' },
      { id: 11, owner_user_id: 1, status: 'archived' },
    ],
    teamMemberships: [
      { id: 1, team_id: 10, user_id: 1, team_role: 'team_leader', status: 'active' },
      { id: 2, team_id: 10, user_id: 2, team_role: 'team_member', status: 'active' },
      { id: 3, team_id: 10, user_id: 3, team_role: 'team_leader', status: 'removed' },
      { id: 4, team_id: 10, user_id: 4, team_role: 'team_member', status: 'left' },
      { id: 5, team_id: 11, user_id: 1, team_role: 'team_leader', status: 'active' },
    ],
  });

  // Active Team Leader succeeds without acquiring row locks on read check
  const leaderRes = await runReadAuthorization(
    (conn) =>
      verifyTeamAccess(conn, {
        actorUser: { id: 1 },
        teamId: 10,
        requireRole: TEAM_ROLES.LEADER,
      }),
    { dbOverride: db },
  );
  assert.equal(leaderRes.ok, true);
  assert.equal(db.forUpdateLog.length, 0);

  // Active Team Member succeeds on general team check, fails team_leader check
  assert.equal(
    (await verifyTeamAccess(db, { actorUser: { id: 2 }, teamId: 10 })).ok,
    true,
  );
  assert.equal(
    (
      await verifyTeamAccess(db, {
        actorUser: { id: 2 },
        teamId: 10,
        requireRole: TEAM_ROLES.LEADER,
      })
    ).status,
    403,
  );

  // Removed and left members fail
  for (const userId of [3, 4]) {
    const res = await verifyTeamAccess(db, { actorUser: { id: userId }, teamId: 10 });
    assert.equal(res.ok, false);
    assert.equal(res.status, 403);
  }

  // Archived team returns 409 to authorized member, 403 to non-member (no archived state leak)
  assert.equal(
    (await verifyTeamAccess(db, { actorUser: { id: 1 }, teamId: 11 })).status,
    409,
  );
  assert.equal(
    (await verifyTeamAccess(db, { actorUser: { id: 99 }, teamId: 11 })).status,
    403,
  );
});

test('7, 8 & 9. Co-Leader only accepts workload_redistribution, rejects the other 3 categories, and forbids direct reassignment', async () => {
  assert.equal(validateCoLeaderDelegationCategory('workload_redistribution').ok, true);
  for (const disallowed of DISALLOWED_CO_LEADER_DELEGATION_CATEGORIES) {
    const check = validateCoLeaderDelegationCategory(disallowed);
    assert.equal(check.ok, false);
    assert.equal(check.status, 422);
    assert.equal(check.code, 'DELEGATION_CATEGORY_NOT_ALLOWED');
  }

  const team = { id: 10, owner_user_id: 1, status: 'active' };
  const tmCoLeader = { id: 22, team_id: 10, user_id: 6, team_role: 'team_member', status: 'active' };

  assert.equal(
    isActiveCoLeaderDelegation(
      { id: 1, team_membership_id: 22, category: 'workload_redistribution', status: 'active' },
      tmCoLeader,
    ),
    true,
  );

  for (const disallowed of DISALLOWED_CO_LEADER_DELEGATION_CATEGORIES) {
    assert.equal(
      isActiveCoLeaderDelegation(
        { id: 2, team_membership_id: 22, category: disallowed, status: 'active' },
        tmCoLeader,
      ),
      false,
    );
  }

  const db = createFakeAuthDb({
    teams: [team],
    teamMemberships: [
      { id: 21, team_id: 10, user_id: 1, team_role: 'team_leader', status: 'active' },
      tmCoLeader,
    ],
    coLeaderDelegations: [
      { id: 90, team_membership_id: 22, category: 'workload_redistribution', status: 'active' },
      { id: 91, team_membership_id: 22, category: 'task_creation', status: 'active' },
      { id: 92, team_membership_id: 22, category: 'deadline_priority_change', status: 'active' },
      { id: 93, team_membership_id: 22, category: 'task_deletion', status: 'active' },
    ],
  });

  // workload_redistribution succeeds against DB mock
  const allowed = await verifyCoLeaderDelegationAccess(db, {
    actorUser: { id: 6 },
    teamId: 10,
    category: 'workload_redistribution',
  });
  assert.equal(allowed.ok, true);

  // Other 3 categories rejected even though active rows exist in mock table
  for (const disallowed of DISALLOWED_CO_LEADER_DELEGATION_CATEGORIES) {
    const res = await verifyCoLeaderDelegationAccess(db, {
      actorUser: { id: 6 },
      teamId: 10,
      category: disallowed,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'DELEGATION_CATEGORY_NOT_ALLOWED');
  }

  // Co-Leader cannot directly reassign tasks; only active Team Leader can
  const task = { id: 500, scope_type: 'team', team_id: 10, project_id: null, is_archived: 0 };
  const coLeaderDirect = evaluateDirectTaskReassignment({
    actorUser: { id: 6 },
    team,
    teamMembership: tmCoLeader,
    task,
  });
  assert.equal(coLeaderDirect.ok, false);
  assert.equal(coLeaderDirect.status, 403);
  assert.equal(coLeaderDirect.code, 'DIRECT_REASSIGNMENT_FORBIDDEN');

  const teamLeaderDirect = evaluateDirectTaskReassignment({
    actorUser: { id: 1 },
    team,
    teamMembership: db.state.team_memberships[0],
    task,
  });
  assert.equal(teamLeaderDirect.ok, true);
});

test('10, 11 & 12. Project Leader & Project Member require active project AND active parent team membership', async () => {
  const db = createFakeAuthDb({
    teams: [{ id: 10, owner_user_id: 1, status: 'active' }],
    teamMemberships: [
      { id: 1, team_id: 10, user_id: 1, team_role: 'team_leader', status: 'active' },
      { id: 2, team_id: 10, user_id: 2, team_role: 'team_member', status: 'removed' }, // removed from team!
      { id: 3, team_id: 10, user_id: 3, team_role: 'team_member', status: 'active' },
      { id: 4, team_id: 10, user_id: 4, team_role: 'team_member', status: 'active' },
    ],
    projects: [{ id: 100, team_id: 10, status: 'active' }],
    projectMemberships: [
      // User 2 still looks active in project_memberships but parent team_membership 2 is removed -> MUST FAIL
      { id: 10, project_id: 100, team_id: 10, team_membership_id: 2, user_id: 2, project_role: 'project_leader', status: 'active' },
      // User 3 active team + removed project membership -> MUST FAIL
      { id: 11, project_id: 100, team_id: 10, team_membership_id: 3, user_id: 3, project_role: 'project_member', status: 'removed' },
      // User 4 active team + active project_member -> PASS
      { id: 12, project_id: 100, team_id: 10, team_membership_id: 4, user_id: 4, project_role: 'project_member', status: 'active' },
    ],
  });

  // Removed parent team member loses Project Leader access
  const removedTeamLeaderRes = await verifyProjectAccess(db, {
    actorUser: { id: 2 },
    projectId: 100,
    requireRole: PROJECT_ROLES.LEADER,
  });
  assert.equal(removedTeamLeaderRes.ok, false);
  assert.equal(removedTeamLeaderRes.status, 403);

  // Middleware also rejects removed parent team member
  const projMiddleware = createRequireProjectAccess({
    dbOverride: db,
    requireRole: PROJECT_ROLES.LEADER,
  });
  const mwOut = await runMiddleware(projMiddleware, {
    authUser: { id: 2, accountRole: 'standard_user' },
    params: { projectId: '100' },
  });
  assert.equal(mwOut.nextCalled, false);
  assert.equal(mwOut.res.statusCode, 403);

  // Removed project member fails even with active parent team membership
  const removedProjMemberRes = await verifyProjectAccess(db, {
    actorUser: { id: 3 },
    projectId: 100,
  });
  assert.equal(removedProjMemberRes.ok, false);
  assert.equal(removedProjMemberRes.status, 403);

  // Active team + active project member passes general check, fails PROJECT_LEADER
  const activeMemberRes = await verifyProjectAccess(db, {
    actorUser: { id: 4 },
    projectId: 100,
  });
  assert.equal(activeMemberRes.ok, true);
  const memberAsLeaderRes = await verifyProjectAccess(db, {
    actorUser: { id: 4 },
    projectId: 100,
    requireRole: PROJECT_ROLES.LEADER,
  });
  assert.equal(memberAsLeaderRes.ok, false);
  assert.equal(memberAsLeaderRes.code, 'PROJECT_LEADER_REQUIRED');
});

test('13, 14, 15 & 16. Request approval matrix: Project Leader all 4 types, Co-Leader eligible reassignment only, no self-approval, no cross-team/project', () => {
  const team = { id: 10, owner_user_id: 1, status: 'active' };
  const otherTeam = { id: 20, owner_user_id: 99, status: 'active' };
  const project = { id: 100, team_id: 10, status: 'active' };
  const otherProject = { id: 101, team_id: 10, status: 'active' };

  const tmLeader = { id: 1, team_id: 10, user_id: 1, team_role: 'team_leader', status: 'active' };
  const tmProjLeader = { id: 2, team_id: 10, user_id: 2, team_role: 'team_member', status: 'active' };
  const tmCoLeader = { id: 3, team_id: 10, user_id: 3, team_role: 'team_member', status: 'active' };

  const pmProjLeader = {
    id: 50,
    project_id: 100,
    team_id: 10,
    team_membership_id: 2,
    user_id: 2,
    project_role: 'project_leader',
    status: 'active',
  };
  const pmCoLeaderOn100 = {
    id: 51,
    project_id: 100,
    team_id: 10,
    team_membership_id: 3,
    user_id: 3,
    project_role: 'project_member',
    status: 'active',
  };
  const workloadDelegation = {
    id: 70,
    team_membership_id: 3,
    category: 'workload_redistribution',
    status: 'active',
  };
  const disallowedDelegation = {
    id: 71,
    team_membership_id: 3,
    category: 'task_creation',
    status: 'active',
  };

  // 13. Project Leader approves all 4 project-scoped request types (including task_reassignment)
  for (const requestType of PROJECT_LEADER_APPROVABLE_REQUEST_TYPES) {
    const res = evaluateRequestApprovalAuthority({
      actorUser: { id: 2 },
      request: {
        id: 1,
        request_type: requestType,
        scope_type: 'project',
        team_id: 10,
        project_id: 100,
        requester_id: 9,
        status: 'pending',
      },
      team,
      project,
      teamMembership: tmProjLeader,
      projectMembership: pmProjLeader,
    });
    assert.equal(res.ok, true, `Expected Project Leader to approve ${requestType}`);
    assert.equal(res.authoritySource, 'project_leader');
  }

  // Project Leader cannot approve team-scoped requests
  const plTeamReq = evaluateRequestApprovalAuthority({
    actorUser: { id: 2 },
    request: {
      id: 2,
      request_type: 'task_reassignment',
      scope_type: 'team',
      team_id: 10,
      project_id: null,
      requester_id: 9,
      status: 'pending',
    },
    team,
    teamMembership: tmProjLeader,
    projectMembership: pmProjLeader,
  });
  assert.equal(plTeamReq.ok, false);
  assert.equal(plTeamReq.status, 403);

  // 14. Co-Leader approves eligible team & project task_reassignment with workload_redistribution
  const clTeamApprove = evaluateRequestApprovalAuthority({
    actorUser: { id: 3 },
    request: {
      id: 3,
      request_type: CANONICAL_REQUEST_TYPES.TASK_REASSIGNMENT,
      scope_type: 'team',
      team_id: 10,
      project_id: null,
      requester_id: 9,
      status: 'pending',
    },
    team,
    teamMembership: tmCoLeader,
    coLeaderDelegation: workloadDelegation,
  });
  assert.equal(clTeamApprove.ok, true);
  assert.equal(clTeamApprove.authoritySource, 'co_leader_delegation');

  const clProjectApprove = evaluateRequestApprovalAuthority({
    actorUser: { id: 3 },
    request: {
      id: 4,
      request_type: CANONICAL_REQUEST_TYPES.TASK_REASSIGNMENT,
      scope_type: 'project',
      team_id: 10,
      project_id: 100,
      requester_id: 9,
      status: 'pending',
    },
    team,
    project,
    teamMembership: tmCoLeader,
    projectMembership: pmCoLeaderOn100,
    coLeaderDelegation: workloadDelegation,
  });
  assert.equal(clProjectApprove.ok, true);
  assert.equal(clProjectApprove.authoritySource, 'co_leader_delegation');

  // Co-Leader cannot approve project task_reassignment in another project without membership
  const clOtherProjDenied = evaluateRequestApprovalAuthority({
    actorUser: { id: 3 },
    request: {
      id: 5,
      request_type: CANONICAL_REQUEST_TYPES.TASK_REASSIGNMENT,
      scope_type: 'project',
      team_id: 10,
      project_id: 101,
      requester_id: 9,
      status: 'pending',
    },
    team,
    project: otherProject,
    teamMembership: tmCoLeader,
    projectMembership: pmCoLeaderOn100,
    coLeaderDelegation: workloadDelegation,
  });
  assert.equal(clOtherProjDenied.ok, false);
  assert.equal(clOtherProjDenied.status, 403);

  // Co-Leader denied for task_creation even if a disallowed delegation record exists
  const clCreationDenied = evaluateRequestApprovalAuthority({
    actorUser: { id: 3 },
    request: {
      id: 6,
      request_type: CANONICAL_REQUEST_TYPES.TASK_CREATION,
      scope_type: 'team',
      team_id: 10,
      project_id: null,
      requester_id: 9,
      status: 'pending',
    },
    team,
    teamMembership: tmCoLeader,
    coLeaderDelegation: disallowedDelegation,
  });
  assert.equal(clCreationDenied.ok, false);
  assert.equal(clCreationDenied.code, 'DELEGATION_CATEGORY_NOT_ALLOWED');

  // 15. Self-approval rejected for every role (Team Leader, Project Leader, Co-Leader)
  const tlSelf = evaluateRequestApprovalAuthority({
    actorUser: { id: 1 },
    request: {
      id: 7,
      request_type: 'task_creation',
      scope_type: 'team',
      team_id: 10,
      project_id: null,
      requester_id: 1,
      status: 'pending',
    },
    team,
    teamMembership: tmLeader,
  });
  assert.equal(tlSelf.ok, false);
  assert.equal(tlSelf.code, 'SELF_APPROVAL_FORBIDDEN');

  const plSelf = evaluateRequestApprovalAuthority({
    actorUser: { id: 2 },
    request: {
      id: 8,
      request_type: 'task_reassignment',
      scope_type: 'project',
      team_id: 10,
      project_id: 100,
      requester_id: 2,
      status: 'pending',
    },
    team,
    project,
    teamMembership: tmProjLeader,
    projectMembership: pmProjLeader,
  });
  assert.equal(plSelf.ok, false);
  assert.equal(plSelf.code, 'SELF_APPROVAL_FORBIDDEN');

  // 16. Cross-team, cross-project, and cross-scope target task checks denied
  const crossTeamProj = evaluateProjectAccess({
    actorUser: { id: 2 },
    team: otherTeam,
    project, // belongs to team 10, not 20
    teamMembership: tmProjLeader,
    projectMembership: pmProjLeader,
  });
  assert.equal(crossTeamProj.ok, false);
  assert.equal(crossTeamProj.status, 404);

  const crossProjectApproval = evaluateRequestApprovalAuthority({
    actorUser: { id: 2 },
    request: {
      id: 9,
      request_type: 'task_creation',
      scope_type: 'project',
      team_id: 10,
      project_id: 101,
      requester_id: 9,
      status: 'pending',
    },
    team,
    project: otherProject,
    teamMembership: tmProjLeader,
    projectMembership: pmProjLeader, // manages 100, not 101
  });
  assert.equal(crossProjectApproval.ok, false);
  assert.equal(crossProjectApproval.status, 403);

  const crossScopeTaskApproval = evaluateRequestApprovalAuthority({
    actorUser: { id: 1 },
    request: {
      id: 10,
      request_type: 'task_deletion',
      scope_type: 'project',
      team_id: 10,
      project_id: 100,
      requester_id: 9,
      status: 'pending',
    },
    team,
    project,
    teamMembership: tmLeader,
    targetTask: {
      id: 99,
      scope_type: 'team',
      team_id: 10,
      project_id: null,
      is_archived: 0,
    },
  });
  assert.equal(crossScopeTaskApproval.ok, false);
  assert.equal(crossScopeTaskApproval.status, 404);
});

test('Canonical top-down lock order tracker enforces strict table ordering and read-only checks avoid row locks', async () => {
  const tracker = createLockOrderTracker();
  for (const tbl of CANONICAL_LOCK_ORDER) {
    tracker.recordLock(tbl);
  }
  assert.deepEqual(tracker.getAcquiredTables(), CANONICAL_LOCK_ORDER);

  // Out-of-order locking throws LOCK_ORDER_VIOLATION
  const outOfOrder = createLockOrderTracker();
  outOfOrder.recordLock('projects');
  assert.throws(() => outOfOrder.recordLock('teams'), {
    code: 'LOCK_ORDER_VIOLATION',
  });

  // runLockedAuthorization acquires locks in canonical order
  const db = createFakeAuthDb({
    teams: [{ id: 10, owner_user_id: 1, status: 'active' }],
    teamMemberships: [
      { id: 1, team_id: 10, user_id: 2, team_role: 'team_member', status: 'active' },
    ],
    projects: [{ id: 100, team_id: 10, status: 'active' }],
    projectMemberships: [
      { id: 10, project_id: 100, team_id: 10, team_membership_id: 1, user_id: 2, project_role: 'project_leader', status: 'active' },
    ],
  });

  const lockedResult = await runLockedAuthorization(
    (trx, { lockTracker }) =>
      verifyProjectAccess(trx, {
        actorUser: { id: 2 },
        projectId: 100,
        requireRole: PROJECT_ROLES.LEADER,
        lock: true,
        lockTracker,
      }),
    { dbOverride: db },
  );
  assert.equal(lockedResult.ok, true);
  assert.deepEqual(db.forUpdateLog, [
    'teams',
    'team_memberships',
    'projects',
    'project_memberships',
  ]);
});

test('Team middleware denies unauthorized users cleanly and Solo Task routes remain unaffected', async () => {
  const db = createFakeAuthDb({
    teams: [{ id: 10, owner_user_id: 1, status: 'active' }],
    teamMemberships: [
      { id: 1, team_id: 10, user_id: 1, team_role: 'team_leader', status: 'active' },
    ],
    soloWorkspaces: [{ id: 50, owner_user_id: 2, name: 'Personal Workspace', timezone: 'UTC' }],
    tasks: [
      {
        id: 700,
        scope_type: 'solo',
        solo_workspace_id: 50,
        team_id: null,
        project_id: null,
        title: 'Solo regression check',
        description: null,
        priority: 'medium',
        workflow_status: 'pending',
        progress_percent: 0,
        due_date: null,
        created_by: 2,
        is_archived: 0,
        archived_at: null,
        completed_at: null,
        completed_by: null,
        created_at: new Date('2026-12-14T00:00:00.000Z'),
        updated_at: new Date('2026-12-14T00:00:00.000Z'),
      },
    ],
  });

  const requireTeamLeader = createRequireTeamAccess({
    dbOverride: db,
    requireRole: TEAM_ROLES.LEADER,
  });

  const mwDenied = await runMiddleware(requireTeamLeader, {
    authUser: { id: 2, accountRole: 'standard_user' },
    params: { teamId: '10' },
  });
  assert.equal(mwDenied.nextCalled, false);
  assert.equal(mwDenied.res.statusCode, 403);

  // Solo Task API route still loads user 2's solo workspace cleanly without team auth
  const app = express();
  const resolveSessionFn = async () => ({
    status: 'active',
    session: { id: 1, tokenHash: 'abc', expiresAtMs: Date.now() + 60000 },
    user: { id: 2, accountRole: 'standard_user', accountStatus: 'active' },
  });
  const soloRouter = createSoloTaskRouter({
    controller: createSoloTaskController({
      listSoloTasks: (params) => listSoloTasks(params, { dbOverride: db }),
    }),
    requireAuthFn: () => createRequireAuth(resolveSessionFn),
    requireCsrfFn: (ctx) => createRequireCsrf(ctx, { resolveSessionFn }),
  });
  app.use('/api/solo-tasks', soloRouter);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const response = await fetch(`http://127.0.0.1:${port}/api/solo-tasks`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.tasks.length, 1);
    assert.equal(body.tasks[0].id, 700);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
