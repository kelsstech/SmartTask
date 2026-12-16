const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ACCOUNT_ROLES,
  CANONICAL_LOCK_ORDER,
  CANONICAL_REQUEST_TYPES,
  PROJECT_ROLES,
  TEAM_ROLES,
  createLockOrderTracker,
  evaluateDirectTaskReassignment,
  evaluateProjectAccess,
  evaluateRequestApprovalAuthority,
  evaluateTeamAccess,
  validateCoLeaderDelegationCategory,
} = require('../src/services/authorizationService');

function makeActor(id, accountRole = ACCOUNT_ROLES.STANDARD_USER) {
  return {
    id,
    accountRole,
    accountStatus: 'active',
    emailVerified: true,
  };
}

function makeTeam(overrides = {}) {
  return {
    id: 10,
    owner_user_id: 1,
    status: 'active',
    timezone: 'UTC',
    ...overrides,
  };
}

function makeProject(overrides = {}) {
  return {
    id: 101,
    team_id: 10,
    status: 'active',
    timezone: 'UTC',
    ...overrides,
  };
}

function makeTeamMembership(userId, teamRole = TEAM_ROLES.MEMBER, overrides = {}) {
  return {
    id: 100 + userId,
    team_id: 10,
    user_id: userId,
    team_role: teamRole,
    status: 'active',
    ...overrides,
  };
}

function makeProjectMembership(
  userId,
  projectRole = PROJECT_ROLES.MEMBER,
  overrides = {},
) {
  return {
    id: 200 + userId,
    project_id: 101,
    team_id: 10,
    team_membership_id: 100 + userId,
    user_id: userId,
    project_role: projectRole,
    status: 'active',
    ...overrides,
  };
}

test('createLockOrderTracker enforces CANONICAL_LOCK_ORDER strictly', () => {
  const tracker = createLockOrderTracker();
  for (const tbl of CANONICAL_LOCK_ORDER) {
    tracker.recordLock(tbl);
  }
  assert.deepEqual(tracker.getAcquiredTables(), [...CANONICAL_LOCK_ORDER]);

  const badTracker = createLockOrderTracker();
  badTracker.recordLock('tasks');
  assert.throws(
    () => badTracker.recordLock('projects'),
    (err) => err.code === 'LOCK_ORDER_VIOLATION',
  );
  assert.throws(
    () => badTracker.recordLock('unknown_table'),
    (err) => err.code === 'LOCK_ORDER_VIOLATION',
  );
});

test('validateCoLeaderDelegationCategory permits workload_redistribution only', () => {
  assert.equal(validateCoLeaderDelegationCategory('workload_redistribution').ok, true);
  for (const disallowed of [
    'task_creation',
    'deadline_priority_change',
    'task_deletion',
    'admin',
  ]) {
    const res = validateCoLeaderDelegationCategory(disallowed);
    assert.equal(res.ok, false);
    assert.equal(res.status, 422);
    assert.equal(res.code, 'DELEGATION_CATEGORY_NOT_ALLOWED');
  }
});

test('evaluateDirectTaskReassignment restricts direct reassignment to active Team Leader', () => {
  const team = makeTeam();
  const project = makeProject();
  const task = { id: 50, scope_type: 'project', team_id: 10, project_id: 101, is_archived: 0 };

  assert.equal(
    evaluateDirectTaskReassignment({
      actorUser: makeActor(2),
      team,
      teamMembership: makeTeamMembership(2, TEAM_ROLES.LEADER),
      project,
      task,
    }).ok,
    true,
  );

  for (const denied of [
    makeTeamMembership(1, TEAM_ROLES.MEMBER),
    makeTeamMembership(3, TEAM_ROLES.MEMBER),
  ]) {
    const res = evaluateDirectTaskReassignment({
      actorUser: makeActor(denied.user_id),
      team,
      teamMembership: denied,
      project,
      task,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'DIRECT_REASSIGNMENT_FORBIDDEN');
  }

  const adminNonMember = evaluateDirectTaskReassignment({
    actorUser: makeActor(99, ACCOUNT_ROLES.SYSTEM_ADMIN),
    team,
    teamMembership: null,
    project,
    task,
  });
  assert.equal(adminNonMember.ok, false);
  assert.equal(adminNonMember.code, 'FORBIDDEN');
});

test('evaluateRequestApprovalAuthority enforces complete Team, Project, Co-Leader & self-approval policy', () => {
  const team = makeTeam();
  const project = makeProject();

  // 1. Self-approval forbidden for every role (even Team Leader)
  const selfApproval = evaluateRequestApprovalAuthority({
    actorUser: makeActor(2),
    request: {
      id: 1,
      request_type: CANONICAL_REQUEST_TYPES.TASK_CREATION,
      scope_type: 'team',
      team_id: 10,
      project_id: null,
      requester_id: 2,
      status: 'pending',
    },
    team,
    teamMembership: makeTeamMembership(2, TEAM_ROLES.LEADER),
  });
  assert.equal(selfApproval.ok, false);
  assert.equal(selfApproval.status, 403);
  assert.equal(selfApproval.code, 'SELF_APPROVAL_FORBIDDEN');

  // 2. Non-pending blocked with 409
  const nonPending = evaluateRequestApprovalAuthority({
    actorUser: makeActor(2),
    request: {
      id: 2,
      request_type: CANONICAL_REQUEST_TYPES.TASK_CREATION,
      scope_type: 'team',
      team_id: 10,
      project_id: null,
      requester_id: 4,
      status: 'cancelled',
    },
    team,
    teamMembership: makeTeamMembership(2, TEAM_ROLES.LEADER),
  });
  assert.equal(nonPending.ok, false);
  assert.equal(nonPending.status, 409);
  assert.equal(nonPending.code, 'REQUEST_NOT_PENDING');

  // 3. Project Leader approves all 4 project-scoped request types (incl. task_reassignment)
  for (const requestType of Object.values(CANONICAL_REQUEST_TYPES)) {
    const res = evaluateRequestApprovalAuthority({
      actorUser: makeActor(3),
      request: {
        id: 10,
        request_type: requestType,
        scope_type: 'project',
        team_id: 10,
        project_id: 101,
        task_id: requestType === 'task_creation' ? null : 50,
        requester_id: 4,
        status: 'pending',
      },
      team,
      project,
      teamMembership: makeTeamMembership(3, TEAM_ROLES.MEMBER),
      projectMembership: makeProjectMembership(3, PROJECT_ROLES.LEADER),
      targetTask:
        requestType === 'task_creation'
          ? null
          : { id: 50, scope_type: 'project', team_id: 10, project_id: 101, is_archived: 0 },
    });
    assert.equal(res.ok, true);
    assert.equal(res.authoritySource, 'project_leader');
  }

  // 4. Co-Leader with workload_redistribution: allowed ONLY for task_reassignment
  const coLeaderTm = makeTeamMembership(5, TEAM_ROLES.MEMBER);
  const coLeaderDelegation = {
    id: 77,
    team_membership_id: coLeaderTm.id,
    category: 'workload_redistribution',
    status: 'active',
  };

  const coLeaderTeamReassign = evaluateRequestApprovalAuthority({
    actorUser: makeActor(5),
    request: {
      id: 11,
      request_type: CANONICAL_REQUEST_TYPES.TASK_REASSIGNMENT,
      scope_type: 'team',
      team_id: 10,
      project_id: null,
      task_id: 51,
      requester_id: 4,
      status: 'pending',
    },
    team,
    teamMembership: coLeaderTm,
    coLeaderDelegation,
    targetTask: { id: 51, scope_type: 'team', team_id: 10, project_id: null, is_archived: 0 },
  });
  assert.equal(coLeaderTeamReassign.ok, true);
  assert.equal(coLeaderTeamReassign.authoritySource, 'co_leader_delegation');

  // Co-Leader cannot approve project task_reassignment without active membership in THAT project
  const coLeaderNoProj = evaluateRequestApprovalAuthority({
    actorUser: makeActor(5),
    request: {
      id: 12,
      request_type: CANONICAL_REQUEST_TYPES.TASK_REASSIGNMENT,
      scope_type: 'project',
      team_id: 10,
      project_id: 101,
      task_id: 52,
      requester_id: 4,
      status: 'pending',
    },
    team,
    project,
    teamMembership: coLeaderTm,
    projectMembership: null,
    coLeaderDelegation,
    targetTask: { id: 52, scope_type: 'project', team_id: 10, project_id: 101, is_archived: 0 },
  });
  assert.equal(coLeaderNoProj.ok, false);
  assert.equal(coLeaderNoProj.status, 403);
  assert.equal(coLeaderNoProj.code, 'FORBIDDEN');

  // Co-Leader WITH project membership approves project task_reassignment
  const coLeaderWithProj = evaluateRequestApprovalAuthority({
    actorUser: makeActor(5),
    request: {
      id: 12,
      request_type: CANONICAL_REQUEST_TYPES.TASK_REASSIGNMENT,
      scope_type: 'project',
      team_id: 10,
      project_id: 101,
      task_id: 52,
      requester_id: 4,
      status: 'pending',
    },
    team,
    project,
    teamMembership: coLeaderTm,
    projectMembership: makeProjectMembership(5, PROJECT_ROLES.MEMBER),
    coLeaderDelegation,
    targetTask: { id: 52, scope_type: 'project', team_id: 10, project_id: 101, is_archived: 0 },
  });
  assert.equal(coLeaderWithProj.ok, true);
  assert.equal(coLeaderWithProj.authoritySource, 'co_leader_delegation');

  // Co-Leader denied for non-reassignment requests
  for (const deniedType of [
    CANONICAL_REQUEST_TYPES.TASK_CREATION,
    CANONICAL_REQUEST_TYPES.DEADLINE_PRIORITY_CHANGE,
    CANONICAL_REQUEST_TYPES.TASK_DELETION,
  ]) {
    const res = evaluateRequestApprovalAuthority({
      actorUser: makeActor(5),
      request: {
        id: 13,
        request_type: deniedType,
        scope_type: 'team',
        team_id: 10,
        project_id: null,
        task_id: deniedType === 'task_creation' ? null : 51,
        requester_id: 4,
        status: 'pending',
      },
      team,
      teamMembership: coLeaderTm,
      coLeaderDelegation,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'INSUFFICIENT_AUTHORITY');
  }
});

test('evaluateTeamAccess & evaluateProjectAccess reject Team Owner without Team Leader and System Admin', () => {
  const team = makeTeam({ owner_user_id: 1 });
  const project = makeProject();

  const ownerNotLeader = evaluateTeamAccess({
    actorUser: makeActor(1),
    team,
    teamMembership: makeTeamMembership(1, TEAM_ROLES.MEMBER),
    requireRole: TEAM_ROLES.LEADER,
  });
  assert.equal(ownerNotLeader.ok, false);
  assert.equal(ownerNotLeader.code, 'TEAM_LEADER_REQUIRED');

  const sysAdminOutside = evaluateProjectAccess({
    actorUser: makeActor(99, ACCOUNT_ROLES.SYSTEM_ADMIN),
    team,
    project,
    teamMembership: null,
    projectMembership: null,
    allowTeamLeader: true,
  });
  assert.equal(sysAdminOutside.ok, false);
  assert.equal(sysAdminOutside.code, 'FORBIDDEN');
});
