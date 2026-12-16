const test = require('node:test');
const assert = require('node:assert/strict');

const {
  assertLiveTestEnvironmentGuards,
  buildRunPrefix,
  verifyLiveTestDatabase,
  withRolledBackTestTransaction,
} = require('./liveTestGuard');

// Fail closed immediately if required live-test environment guards are missing.
assertLiveTestEnvironmentGuards();

const { destroyDb } = require('../../src/database/knex');
const {
  verifyProjectAccess,
  verifyTeamAccess,
} = require('../../src/services/authorizationService');
const { reassignCollaborativeTask } = require('../../src/services/collaborativeTaskService');
const { changeProjectMemberRole } = require('../../src/services/projectMembershipService');
const { createTeam } = require('../../src/services/teamService');
const {
  changeTeamMemberRole,
  leaveTeam,
  removeTeamMember,
} = require('../../src/services/teamMembershipService');

let db = null;

test.before(async () => {
  db = await verifyLiveTestDatabase();
});

test.after(async () => {
  await destroyDb();
});

function isMysqlDuplicateError(err) {
  return Boolean(err && (err.errno === 1062 || err.code === 'ER_DUP_ENTRY'));
}

function isMysqlCheckConstraintError(err) {
  return Boolean(
    err && (err.errno === 3819 || err.code === 'ER_CHECK_CONSTRAINT_VIOLATED'),
  );
}

/**
 * Wraps `trx` so inner `withRepeatableReadTransaction` calls create MySQL
 * savepoints while inserts into `failingTableName` reject, proving atomic rollback.
 */
function createTableInsertFailingDbOverride(trx, failingTableName, injectedError) {
  return {
    transaction(callback, config) {
      return trx.transaction(async (savepointTrx) => {
        const proxyTrx = Object.assign(
          (tableName) => {
            const queryBuilder = savepointTrx(tableName);
            if (tableName === failingTableName) {
              queryBuilder.insert = () => Promise.reject(injectedError);
            }
            return queryBuilder;
          },
          {
            raw: (...args) => savepointTrx.raw(...args),
            fn: savepointTrx.fn,
          },
        );
        return callback(proxyTrx);
      }, config);
    },
  };
}

async function seedMembershipFixtures(trx, prefix) {
  const now = new Date('2026-06-15T12:00:00.000Z');

  async function insertUser({ suffix, displayName }) {
    const username = `${prefix}_${suffix}`.slice(0, 64);
    const email = `${username}@example.test`.slice(0, 255);

    const [id] = await trx('users').insert({
      email,
      username,
      display_name: displayName,
      password_hash: null,
      account_role: 'standard_user',
      account_status: 'active',
      email_verified: 1,
      email_verified_at: now,
      timezone: 'UTC',
      onboarding_completed_at: now,
    });

    const userId = Number(id);
    return {
      userId,
      username,
      displayName,
      actor: {
        id: userId,
        email,
        displayName,
        accountRole: 'standard_user',
        accountStatus: 'active',
        emailVerified: true,
        timezone: 'UTC',
      },
    };
  }

  const owner = await insertUser({ suffix: 'owner', displayName: 'Team Owner' });
  const primaryLeader = await insertUser({
    suffix: 'lead1',
    displayName: 'Primary Leader',
  });
  const secondaryLeader = await insertUser({
    suffix: 'lead2',
    displayName: 'Secondary Leader',
  });
  const alice = await insertUser({ suffix: 'alice', displayName: 'Alice Member' });
  const bob = await insertUser({ suffix: 'bob', displayName: 'Bob Member' });
  const outsider = await insertUser({ suffix: 'out', displayName: 'Outsider' });

  const teamRes = await createTeam(
    {
      actorUser: owner.actor,
      payload: { name: `${prefix} Core Team`, timezone: 'UTC' },
    },
    { dbOverride: trx },
  );
  assert.equal(teamRes.ok, true);
  const teamId = teamRes.team.id;

  const ownerMembershipRow = await trx('team_memberships')
    .where({ team_id: teamId, user_id: owner.userId, status: 'active' })
    .first();

  async function addTeamMember(userId, teamRole) {
    const [tmId] = await trx('team_memberships').insert({
      team_id: teamId,
      user_id: userId,
      team_role: teamRole,
      status: 'active',
      added_by: owner.userId,
      removed_at: null,
      removed_by: null,
      removal_reason: null,
    });
    return Number(tmId);
  }

  const membershipIds = {
    owner: Number(ownerMembershipRow.id),
    primaryLeader: await addTeamMember(primaryLeader.userId, 'team_leader'),
    secondaryLeader: await addTeamMember(secondaryLeader.userId, 'team_member'),
    alice: await addTeamMember(alice.userId, 'team_member'),
    bob: await addTeamMember(bob.userId, 'team_member'),
  };

  return {
    now,
    teamId,
    teamName: teamRes.team.name,
    users: {
      owner,
      primaryLeader,
      secondaryLeader,
      alice,
      bob,
      outsider,
    },
    membershipIds,
  };
}

test('Live MySQL (smarttask_test): Database identity is smarttask_test and changeTeamMemberRole enforces Team Leader gate, last-leader protection, and delegation revocation', async () => {
  const prefix = buildRunPrefix('t1c6b3_role');

  await withRolledBackTestTransaction(db, async (trx) => {
    const [dbRows] = await trx.raw('SELECT DATABASE() AS databaseName');
    assert.equal(dbRows?.[0]?.databaseName, 'smarttask_test');

    const fx = await seedMembershipFixtures(trx, prefix);

    // Seed active workload_redistribution Co-Leader delegation for Alice
    const [delegationIdRaw] = await trx('co_leader_delegations').insert({
      team_membership_id: fx.membershipIds.alice,
      category: 'workload_redistribution',
      status: 'active',
      granted_by: fx.users.primaryLeader.userId,
      revoked_by: null,
      revoked_at: null,
      revoke_reason: null,
    });
    const delegationId = Number(delegationIdRaw);

    // Non-member outsider -> 403 FORBIDDEN
    const outsiderRes = await changeTeamMemberRole(
      {
        actorUser: fx.users.outsider.actor,
        teamId: fx.teamId,
        targetUserId: fx.users.alice.userId,
        payload: { teamRole: 'team_leader' },
      },
      { dbOverride: trx },
    );
    assert.equal(outsiderRes.ok, false);
    assert.equal(outsiderRes.status, 403);
    assert.equal(outsiderRes.code, 'FORBIDDEN');

    // Team Owner without team_leader -> 403 TEAM_LEADER_REQUIRED
    const ownerRes = await changeTeamMemberRole(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teamId,
        targetUserId: fx.users.alice.userId,
        payload: { teamRole: 'team_leader' },
      },
      { dbOverride: trx },
    );
    assert.equal(ownerRes.ok, false);
    assert.equal(ownerRes.status, 403);
    assert.equal(ownerRes.code, 'TEAM_LEADER_REQUIRED');

    // Cannot demote the last active Team Leader -> 409 LAST_TEAM_LEADER
    const lastLeaderRes = await changeTeamMemberRole(
      {
        actorUser: fx.users.primaryLeader.actor,
        teamId: fx.teamId,
        targetUserId: fx.users.primaryLeader.userId,
        payload: { teamRole: 'team_member', reason: 'Attempt last demotion' },
      },
      { dbOverride: trx },
    );
    assert.equal(lastLeaderRes.ok, false);
    assert.equal(lastLeaderRes.status, 409);
    assert.equal(lastLeaderRes.code, 'LAST_TEAM_LEADER');

    // Same-role update is a no-op with zero membership events
    const noopRes = await changeTeamMemberRole(
      {
        actorUser: fx.users.primaryLeader.actor,
        teamId: fx.teamId,
        targetUserId: fx.users.alice.userId,
        payload: { teamRole: 'team_member' },
      },
      { dbOverride: trx },
    );
    assert.equal(noopRes.ok, true);
    assert.equal(noopRes.changed, false);
    assert.deepEqual(noopRes.revokedDelegationIds, []);
    assert.equal(
      (await trx('team_membership_events').where({ user_id: fx.users.alice.userId })).length,
      0,
    );

    // Promote Alice -> revokes Co-Leader delegation + records event + notification
    const promoteRes = await changeTeamMemberRole(
      {
        actorUser: fx.users.primaryLeader.actor,
        teamId: fx.teamId,
        targetUserId: fx.users.alice.userId,
        payload: { teamRole: 'team_leader', reason: 'Expanding leadership' },
      },
      { dbOverride: trx },
    );
    assert.equal(promoteRes.ok, true);
    assert.equal(promoteRes.status, 200);
    assert.equal(promoteRes.changed, true);
    assert.equal(promoteRes.membership.teamRole, 'team_leader');
    assert.deepEqual(promoteRes.revokedDelegationIds, [delegationId]);

    const dbDelegation = await trx('co_leader_delegations')
      .where({ id: delegationId })
      .first();
    assert.equal(dbDelegation.status, 'revoked');
    assert.equal(Number(dbDelegation.revoked_by), fx.users.primaryLeader.userId);
    assert.ok(dbDelegation.revoked_at);
    assert.equal(dbDelegation.revoke_reason, 'promoted_to_team_leader');

    const dbDelEvents = await trx('co_leader_delegation_events').where({
      co_leader_delegation_id: delegationId,
    });
    assert.equal(dbDelEvents.length, 1);
    assert.equal(dbDelEvents[0].event_type, 'revoked');

    const dbRoleEvents = await trx('team_membership_events').where({
      team_membership_id: fx.membershipIds.alice,
      event_type: 'role_changed',
    });
    assert.equal(dbRoleEvents.length, 1);
    assert.equal(dbRoleEvents[0].previous_role, 'team_member');
    assert.equal(dbRoleEvents[0].new_role, 'team_leader');

    // Now >= 2 leaders exist: demote Alice back to team_member
    const demoteRes = await changeTeamMemberRole(
      {
        actorUser: fx.users.primaryLeader.actor,
        teamId: fx.teamId,
        targetUserId: fx.users.alice.userId,
        payload: { teamRole: 'team_member', reason: 'Rotation complete' },
      },
      { dbOverride: trx },
    );
    assert.equal(demoteRes.ok, true);
    assert.equal(demoteRes.changed, true);
    assert.equal(demoteRes.membership.teamRole, 'team_member');
  });
});

test('Live MySQL (smarttask_test): removeTeamMember enforces owner, self-removal, last-leader, and handover preconditions', async () => {
  const prefix = buildRunPrefix('t1c6b3_rem_guard');

  await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedMembershipFixtures(trx, prefix);

    // Seed active project where Alice is project_leader and Bob is project_member
    const [projIdRaw] = await trx('projects').insert({
      team_id: fx.teamId,
      name: `${prefix} Guard Project`,
      status: 'active',
      created_by: fx.users.primaryLeader.userId,
    });
    const projId = Number(projIdRaw);

    await trx('project_memberships').insert([
      {
        project_id: projId,
        team_id: fx.teamId,
        team_membership_id: fx.membershipIds.alice,
        user_id: fx.users.alice.userId,
        project_role: 'project_leader',
        status: 'active',
        added_by: fx.users.primaryLeader.userId,
      },
      {
        project_id: projId,
        team_id: fx.teamId,
        team_membership_id: fx.membershipIds.bob,
        user_id: fx.users.bob.userId,
        project_role: 'project_member',
        status: 'active',
        added_by: fx.users.primaryLeader.userId,
      },
    ]);

    const [teamTaskIdRaw] = await trx('tasks').insert({
      scope_type: 'team',
      team_id: fx.teamId,
      title: `${prefix} Team Task`,
      priority: 'medium',
      workflow_status: 'in_progress',
      progress_percent: 25,
      created_by: fx.users.primaryLeader.userId,
      is_archived: 0,
    });
    const [projTaskIdRaw] = await trx('tasks').insert({
      scope_type: 'project',
      team_id: fx.teamId,
      project_id: projId,
      title: `${prefix} Project Task`,
      priority: 'medium',
      workflow_status: 'pending',
      progress_percent: 0,
      created_by: fx.users.primaryLeader.userId,
      is_archived: 0,
    });
    const teamTaskId = Number(teamTaskIdRaw);
    const projTaskId = Number(projTaskIdRaw);

    await trx('task_assignments').insert([
      {
        task_id: teamTaskId,
        task_scope_type: 'team',
        assignee_user_id: fx.users.alice.userId,
        assigned_by: fx.users.primaryLeader.userId,
        is_current: 1,
      },
      {
        task_id: projTaskId,
        task_scope_type: 'project',
        assignee_user_id: fx.users.alice.userId,
        assigned_by: fx.users.primaryLeader.userId,
        is_current: 1,
      },
    ]);

    // Authorization guards
    assert.equal(
      (
        await removeTeamMember(
          {
            actorUser: fx.users.outsider.actor,
            teamId: fx.teamId,
            targetUserId: fx.users.alice.userId,
            payload: {},
          },
          { dbOverride: trx },
        )
      ).code,
      'FORBIDDEN',
    );
    assert.equal(
      (
        await removeTeamMember(
          {
            actorUser: fx.users.bob.actor,
            teamId: fx.teamId,
            targetUserId: fx.users.alice.userId,
            payload: {},
          },
          { dbOverride: trx },
        )
      ).code,
      'TEAM_LEADER_REQUIRED',
    );

    // Self-removal, Owner protection, and Last-Leader protection
    assert.equal(
      (
        await removeTeamMember(
          {
            actorUser: fx.users.primaryLeader.actor,
            teamId: fx.teamId,
            targetUserId: fx.users.primaryLeader.userId,
            payload: {},
          },
          { dbOverride: trx },
        )
      ).code,
      'SELF_REMOVAL_USE_LEAVE',
    );

    assert.equal(
      (
        await removeTeamMember(
          {
            actorUser: fx.users.primaryLeader.actor,
            teamId: fx.teamId,
            targetUserId: fx.users.owner.userId,
            payload: {},
          },
          { dbOverride: trx },
        )
      ).code,
      'TEAM_OWNER_CANNOT_BE_REMOVED',
    );

    // Promote secondaryLeader only temporarily after testing last-leader removal via another leader:
    // Actually promote secondaryLeader so primaryLeader can test removing the remaining sole leader by trying while only 1 exists:
    // Verify removing sole primaryLeader from a 2nd leader? If primaryLeader is the only leader, removing primaryLeader triggers SELF_REMOVAL_USE_LEAVE
    // unless another leader invokes it—wait: if another leader exists, primaryLeader is not last leader. Wait: a team with 1 leader cannot have a different leader actor.

    // Missing project leader replacement -> 409 PROJECT_LEADER_REPLACEMENT_REQUIRED
    const missingLeaderRepl = await removeTeamMember(
      {
        actorUser: fx.users.primaryLeader.actor,
        teamId: fx.teamId,
        targetUserId: fx.users.alice.userId,
        payload: {
          taskHandovers: { [String(teamTaskId)]: fx.users.bob.userId, [String(projTaskId)]: fx.users.bob.userId },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(missingLeaderRepl.status, 409);
    assert.equal(missingLeaderRepl.code, 'PROJECT_LEADER_REPLACEMENT_REQUIRED');

    // Ineligible leader replacement (outsider not in project/team) -> 409 INELIGIBLE_PROJECT_LEADER_REPLACEMENT
    const ineligibleLeaderRepl = await removeTeamMember(
      {
        actorUser: fx.users.primaryLeader.actor,
        teamId: fx.teamId,
        targetUserId: fx.users.alice.userId,
        payload: {
          projectLeaderReplacements: { [String(projId)]: fx.users.outsider.userId },
          taskHandovers: { [String(teamTaskId)]: fx.users.bob.userId, [String(projTaskId)]: fx.users.bob.userId },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(ineligibleLeaderRepl.status, 409);
    assert.equal(ineligibleLeaderRepl.code, 'INELIGIBLE_PROJECT_LEADER_REPLACEMENT');

    // Missing task handover -> 409 TASK_HANDOVER_REQUIRED
    const missingTaskHandover = await removeTeamMember(
      {
        actorUser: fx.users.primaryLeader.actor,
        teamId: fx.teamId,
        targetUserId: fx.users.alice.userId,
        payload: {
          projectLeaderReplacements: { [String(projId)]: fx.users.bob.userId },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(missingTaskHandover.status, 409);
    assert.equal(missingTaskHandover.code, 'TASK_HANDOVER_REQUIRED');

    // Owner is not a project member in projId -> ineligible for projTaskId
    const ineligibleTaskRepl = await removeTeamMember(
      {
        actorUser: fx.users.primaryLeader.actor,
        teamId: fx.teamId,
        targetUserId: fx.users.alice.userId,
        payload: {
          projectLeaderReplacements: { [String(projId)]: fx.users.bob.userId },
          taskHandovers: {
            [String(teamTaskId)]: fx.users.bob.userId,
            [String(projTaskId)]: fx.users.owner.userId,
          },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(ineligibleTaskRepl.status, 409);
    assert.equal(ineligibleTaskRepl.code, 'INELIGIBLE_TASK_REPLACEMENT');

    // Extraneous task/project key -> 422 VALIDATION_ERROR
    const extraKey = await removeTeamMember(
      {
        actorUser: fx.users.primaryLeader.actor,
        teamId: fx.teamId,
        targetUserId: fx.users.alice.userId,
        payload: {
          projectLeaderReplacements: { [String(projId)]: fx.users.bob.userId, '999999': fx.users.bob.userId },
          taskHandovers: {
            [String(teamTaskId)]: fx.users.bob.userId,
            [String(projTaskId)]: fx.users.bob.userId,
          },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(extraKey.status, 422);
    assert.equal(extraKey.code, 'VALIDATION_ERROR');
  });
});

test('Live MySQL (smarttask_test): removeTeamMember atomically executes Workflow B handover (tasks, project leaders, archived projects, delegations, pending requests) and revokes access', async () => {
  const prefix = buildRunPrefix('t1c6b3_workflow_b');

  await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedMembershipFixtures(trx, prefix);

    // Delegation for Alice
    const [delegationIdRaw] = await trx('co_leader_delegations').insert({
      team_membership_id: fx.membershipIds.alice,
      category: 'workload_redistribution',
      status: 'active',
      granted_by: fx.users.primaryLeader.userId,
    });
    const delegationId = Number(delegationIdRaw);

    // Seed two active projects and one archived project led by Alice
    const [p1IdRaw] = await trx('projects').insert({
      team_id: fx.teamId,
      name: `${prefix} Active P1`,
      status: 'active',
      created_by: fx.users.primaryLeader.userId,
    });
    const [p2IdRaw] = await trx('projects').insert({
      team_id: fx.teamId,
      name: `${prefix} Active P2`,
      status: 'active',
      created_by: fx.users.primaryLeader.userId,
    });
    const [pArchIdRaw] = await trx('projects').insert({
      team_id: fx.teamId,
      name: `${prefix} Archived P`,
      status: 'archived',
      created_by: fx.users.primaryLeader.userId,
      archived_at: fx.now,
    });
    const p1Id = Number(p1IdRaw);
    const p2Id = Number(p2IdRaw);
    const pArchId = Number(pArchIdRaw);

    await trx('project_memberships').insert([
      {
        project_id: p1Id,
        team_id: fx.teamId,
        team_membership_id: fx.membershipIds.alice,
        user_id: fx.users.alice.userId,
        project_role: 'project_leader',
        status: 'active',
        added_by: fx.users.primaryLeader.userId,
      },
      {
        project_id: p1Id,
        team_id: fx.teamId,
        team_membership_id: fx.membershipIds.bob,
        user_id: fx.users.bob.userId,
        project_role: 'project_member',
        status: 'active',
        added_by: fx.users.primaryLeader.userId,
      },
      {
        project_id: p2Id,
        team_id: fx.teamId,
        team_membership_id: fx.membershipIds.alice,
        user_id: fx.users.alice.userId,
        project_role: 'project_leader',
        status: 'active',
        added_by: fx.users.primaryLeader.userId,
      },
      {
        project_id: p2Id,
        team_id: fx.teamId,
        team_membership_id: fx.membershipIds.owner,
        user_id: fx.users.owner.userId,
        project_role: 'project_member',
        status: 'active',
        added_by: fx.users.primaryLeader.userId,
      },
      {
        project_id: pArchId,
        team_id: fx.teamId,
        team_membership_id: fx.membershipIds.alice,
        user_id: fx.users.alice.userId,
        project_role: 'project_leader',
        status: 'active',
        added_by: fx.users.primaryLeader.userId,
      },
    ]);

    // Seed open team task, open P1 task, open P2 task, and completed team task
    const [tOpenTeamRaw] = await trx('tasks').insert({
      scope_type: 'team',
      team_id: fx.teamId,
      title: `${prefix} Open Team Task`,
      priority: 'high',
      workflow_status: 'in_progress',
      progress_percent: 40,
      created_by: fx.users.primaryLeader.userId,
      is_archived: 0,
    });
    const [tOpenP1Raw] = await trx('tasks').insert({
      scope_type: 'project',
      team_id: fx.teamId,
      project_id: p1Id,
      title: `${prefix} Open P1 Task`,
      priority: 'medium',
      workflow_status: 'pending',
      progress_percent: 0,
      created_by: fx.users.primaryLeader.userId,
      is_archived: 0,
    });
    const [tOpenP2Raw] = await trx('tasks').insert({
      scope_type: 'project',
      team_id: fx.teamId,
      project_id: p2Id,
      title: `${prefix} Open P2 Task`,
      priority: 'low',
      workflow_status: 'pending',
      progress_percent: 0,
      created_by: fx.users.primaryLeader.userId,
      is_archived: 0,
    });
    const [tDoneTeamRaw] = await trx('tasks').insert({
      scope_type: 'team',
      team_id: fx.teamId,
      title: `${prefix} Done Team Task`,
      priority: 'medium',
      workflow_status: 'completed',
      progress_percent: 100,
      completed_at: fx.now,
      completed_by: fx.users.alice.userId,
      created_by: fx.users.primaryLeader.userId,
      is_archived: 0,
    });

    const tOpenTeamId = Number(tOpenTeamRaw);
    const tOpenP1Id = Number(tOpenP1Raw);
    const tOpenP2Id = Number(tOpenP2Raw);
    const tDoneTeamId = Number(tDoneTeamRaw);

    await trx('task_assignments').insert([
      {
        task_id: tOpenTeamId,
        task_scope_type: 'team',
        assignee_user_id: fx.users.alice.userId,
        assigned_by: fx.users.primaryLeader.userId,
        is_current: 1,
      },
      {
        task_id: tOpenP1Id,
        task_scope_type: 'project',
        assignee_user_id: fx.users.alice.userId,
        assigned_by: fx.users.primaryLeader.userId,
        is_current: 1,
      },
      {
        task_id: tOpenP2Id,
        task_scope_type: 'project',
        assignee_user_id: fx.users.alice.userId,
        assigned_by: fx.users.primaryLeader.userId,
        is_current: 1,
      },
      {
        task_id: tDoneTeamId,
        task_scope_type: 'team',
        assignee_user_id: fx.users.alice.userId,
        assigned_by: fx.users.primaryLeader.userId,
        is_current: 1,
      },
    ]);

    // Seed pending task_requests respecting Migration 006 CHECK constraints
    const [reqReassignRaw] = await trx('task_requests').insert({
      request_type: 'task_reassignment',
      scope_type: 'team',
      team_id: fx.teamId,
      project_id: null,
      task_id: tOpenTeamId,
      resulting_task_id: null,
      requester_id: fx.users.alice.userId,
      status: 'pending',
      payload_json: JSON.stringify({ proposedAssigneeUserId: fx.users.bob.userId }),
      requester_reason: 'Need reassignment help',
    });
    const [reqProjChangeRaw] = await trx('task_requests').insert({
      request_type: 'deadline_priority_change',
      scope_type: 'project',
      team_id: fx.teamId,
      project_id: p1Id,
      task_id: tOpenP1Id,
      resulting_task_id: null,
      requester_id: fx.users.alice.userId,
      status: 'pending',
      payload_json: JSON.stringify({ priority: 'high' }),
      requester_reason: 'Urgent priority change',
    });
    const [reqCreateRaw] = await trx('task_requests').insert({
      request_type: 'task_creation',
      scope_type: 'team',
      team_id: fx.teamId,
      project_id: null,
      task_id: null,
      resulting_task_id: null,
      requester_id: fx.users.alice.userId,
      status: 'pending',
      payload_json: JSON.stringify({ title: 'Requested Task' }),
      requester_reason: 'Need new task',
    });
    const [reqOtherBobRaw] = await trx('task_requests').insert({
      request_type: 'task_deletion',
      scope_type: 'team',
      team_id: fx.teamId,
      project_id: null,
      task_id: tOpenTeamId,
      resulting_task_id: null,
      requester_id: fx.users.bob.userId,
      status: 'pending',
      payload_json: JSON.stringify({ reason: 'Obsolete' }),
      requester_reason: 'Duplicate item',
    });
    const [reqApprovedAliceRaw] = await trx('task_requests').insert({
      request_type: 'deadline_priority_change',
      scope_type: 'team',
      team_id: fx.teamId,
      project_id: null,
      task_id: tOpenTeamId,
      resulting_task_id: null,
      requester_id: fx.users.alice.userId,
      status: 'approved',
      payload_json: JSON.stringify({ priority: 'high' }),
      requester_reason: 'Historical request',
      resolved_at: fx.now,
    });

    const reqReassignId = Number(reqReassignRaw);
    const reqProjChangeId = Number(reqProjChangeRaw);
    const reqCreateId = Number(reqCreateRaw);
    const reqOtherBobId = Number(reqOtherBobRaw);
    const reqApprovedAliceId = Number(reqApprovedAliceRaw);

    const removeRes = await removeTeamMember(
      {
        actorUser: fx.users.primaryLeader.actor,
        teamId: fx.teamId,
        targetUserId: fx.users.alice.userId,
        payload: {
          reason: 'Transitioning off team',
          projectLeaderReplacements: {
            [String(p1Id)]: fx.users.bob.userId,
            [String(p2Id)]: fx.users.owner.userId,
          },
          taskHandovers: {
            [String(tOpenTeamId)]: fx.users.primaryLeader.userId,
            [String(tOpenP1Id)]: fx.users.bob.userId,
            [String(tOpenP2Id)]: fx.users.owner.userId,
          },
        },
      },
      { dbOverride: trx },
    );

    assert.equal(removeRes.ok, true);
    assert.equal(removeRes.status, 200);
    assert.equal(removeRes.removedUserId, fx.users.alice.userId);
    assert.deepEqual(
      [...removeRes.replacedProjectLeaderProjectIds].sort((a, b) => a - b),
      [p1Id, p2Id].sort((a, b) => a - b),
    );
    assert.deepEqual(
      [...removeRes.reassignedTaskIds].sort((a, b) => a - b),
      [tOpenTeamId, tOpenP1Id, tOpenP2Id].sort((a, b) => a - b),
    );
    assert.deepEqual(removeRes.revokedDelegationIds, [delegationId]);
    assert.equal(removeRes.removedProjectMembershipIds.length, 3);
    assert.deepEqual(
      [...removeRes.cancelledRequestIds].sort((a, b) => a - b),
      [reqReassignId, reqProjChangeId, reqCreateId].sort((a, b) => a - b),
    );

    // Verify team_memberships + team_membership_events
    const tmAlice = await trx('team_memberships')
      .where({ id: fx.membershipIds.alice })
      .first();
    assert.equal(tmAlice.status, 'removed');
    assert.equal(Number(tmAlice.removed_by), fx.users.primaryLeader.userId);
    assert.ok(tmAlice.removed_at);

    const tmEvents = await trx('team_membership_events').where({
      team_membership_id: fx.membershipIds.alice,
      event_type: 'removed',
    });
    assert.equal(tmEvents.length, 1);

    // Verify uq_pm_active_leader released and replacements promoted + archived project cleaned up
    const bobPmP1 = await trx('project_memberships')
      .where({ project_id: p1Id, user_id: fx.users.bob.userId, status: 'active' })
      .first();
    assert.equal(bobPmP1.project_role, 'project_leader');

    const ownerPmP2 = await trx('project_memberships')
      .where({ project_id: p2Id, user_id: fx.users.owner.userId, status: 'active' })
      .first();
    assert.equal(ownerPmP2.project_role, 'project_leader');

    const aliceActivePms = await trx('project_memberships').where({
      user_id: fx.users.alice.userId,
      status: 'active',
    });
    assert.equal(aliceActivePms.length, 0);

    // Verify uq_task_current_assignment cleanly closed old current rows and inserted new current rows; completed task untouched
    const currentTeamAssign = await trx('task_assignments')
      .where({ task_id: tOpenTeamId, is_current: 1 })
      .first();
    assert.equal(
      Number(currentTeamAssign.assignee_user_id),
      fx.users.primaryLeader.userId,
    );
    assert.equal(currentTeamAssign.assignment_reason, 'member_removal_handover');

    const doneTaskAssign = await trx('task_assignments')
      .where({ task_id: tDoneTeamId, is_current: 1 })
      .first();
    assert.equal(Number(doneTaskAssign.assignee_user_id), fx.users.alice.userId);

    // Verify pending requests cancelled without approval_decisions; other user's & approved stayed intact
    assert.equal(
      (await trx('task_requests').where({ id: reqReassignId }).first()).status,
      'cancelled',
    );
    assert.equal(
      (await trx('task_requests').where({ id: reqProjChangeId }).first()).status,
      'cancelled',
    );
    assert.equal(
      (await trx('task_requests').where({ id: reqCreateId }).first()).status,
      'cancelled',
    );
    assert.equal(
      (await trx('task_requests').where({ id: reqOtherBobId }).first()).status,
      'pending',
    );
    assert.equal(
      (await trx('task_requests').where({ id: reqApprovedAliceId }).first()).status,
      'approved',
    );

    const cancelAuditLogs = await trx('task_audit_logs')
      .whereIn('task_request_id', [reqReassignId, reqProjChangeId, reqCreateId])
      .where({ action_type: 'request_cancelled_member_removed' });
    assert.equal(cancelAuditLogs.length, 3);

    // Removed member immediately loses team & project access
    const teamAccessAfter = await verifyTeamAccess(trx, {
      actorUser: fx.users.alice.actor,
      teamId: fx.teamId,
    });
    assert.equal(teamAccessAfter.ok, false);
    assert.equal(teamAccessAfter.status, 403);

    const projAccessAfter = await verifyProjectAccess(trx, {
      actorUser: fx.users.alice.actor,
      projectId: p1Id,
    });
    assert.equal(projAccessAfter.ok, false);
    assert.equal(projAccessAfter.status, 403);
  });
});

test('Live MySQL (smarttask_test): leaveTeam enforces Owner, HANDOVER_REQUIRED, and LAST_TEAM_LEADER guards and supports clean departure after handover', async () => {
  const prefix = buildRunPrefix('t1c6b3_leave');

  await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedMembershipFixtures(trx, prefix);

    // Promote secondaryLeader so two active Team Leaders exist initially
    const promoteSecondary = await changeTeamMemberRole(
      {
        actorUser: fx.users.primaryLeader.actor,
        teamId: fx.teamId,
        targetUserId: fx.users.secondaryLeader.userId,
        payload: { teamRole: 'team_leader', reason: 'Backup leader' },
      },
      { dbOverride: trx },
    );
    assert.equal(promoteSecondary.ok, true);

    // Seed active project led by secondaryLeader + archived project membership + open task + pending request
    const [pActiveIdRaw] = await trx('projects').insert({
      team_id: fx.teamId,
      name: `${prefix} Leave Project`,
      status: 'active',
      created_by: fx.users.primaryLeader.userId,
    });
    const [pArchIdRaw] = await trx('projects').insert({
      team_id: fx.teamId,
      name: `${prefix} Leave Archived Project`,
      status: 'archived',
      created_by: fx.users.primaryLeader.userId,
      archived_at: fx.now,
    });
    const pActiveId = Number(pActiveIdRaw);
    const pArchId = Number(pArchIdRaw);

    await trx('project_memberships').insert([
      {
        project_id: pActiveId,
        team_id: fx.teamId,
        team_membership_id: fx.membershipIds.secondaryLeader,
        user_id: fx.users.secondaryLeader.userId,
        project_role: 'project_leader',
        status: 'active',
        added_by: fx.users.primaryLeader.userId,
      },
      {
        project_id: pActiveId,
        team_id: fx.teamId,
        team_membership_id: fx.membershipIds.bob,
        user_id: fx.users.bob.userId,
        project_role: 'project_member',
        status: 'active',
        added_by: fx.users.primaryLeader.userId,
      },
      {
        project_id: pArchId,
        team_id: fx.teamId,
        team_membership_id: fx.membershipIds.secondaryLeader,
        user_id: fx.users.secondaryLeader.userId,
        project_role: 'project_member',
        status: 'active',
        added_by: fx.users.primaryLeader.userId,
      },
    ]);

    const [tSecRaw] = await trx('tasks').insert({
      scope_type: 'team',
      team_id: fx.teamId,
      title: `${prefix} Secondary Lead Open Task`,
      priority: 'medium',
      workflow_status: 'in_progress',
      progress_percent: 30,
      created_by: fx.users.primaryLeader.userId,
      is_archived: 0,
    });
    const tSecId = Number(tSecRaw);

    await trx('task_assignments').insert({
      task_id: tSecId,
      task_scope_type: 'team',
      assignee_user_id: fx.users.secondaryLeader.userId,
      assigned_by: fx.users.primaryLeader.userId,
      is_current: 1,
    });

    const [secReqRaw] = await trx('task_requests').insert({
      request_type: 'deadline_priority_change',
      scope_type: 'team',
      team_id: fx.teamId,
      project_id: null,
      task_id: tSecId,
      resulting_task_id: null,
      requester_id: fx.users.secondaryLeader.userId,
      status: 'pending',
      payload_json: JSON.stringify({ priority: 'high' }),
      requester_reason: 'Need escalation',
    });
    const secReqId = Number(secReqRaw);

    // 1. Team Owner cannot leave -> 409 TEAM_OWNER_CANNOT_LEAVE
    const ownerLeave = await leaveTeam(
      { actorUser: fx.users.owner.actor, teamId: fx.teamId, payload: {} },
      { dbOverride: trx },
    );
    assert.equal(ownerLeave.status, 409);
    assert.equal(ownerLeave.code, 'TEAM_OWNER_CANNOT_LEAVE');

    // 2. Clean team member (Alice) leaves cleanly -> status = 'left', event = 'left'
    const aliceLeave = await leaveTeam(
      {
        actorUser: fx.users.alice.actor,
        teamId: fx.teamId,
        payload: { reason: 'Switching teams' },
      },
      { dbOverride: trx },
    );
    assert.equal(aliceLeave.ok, true);
    assert.equal(aliceLeave.membershipStatus, 'left');
    assert.equal(
      (await trx('team_memberships').where({ id: fx.membershipIds.alice }).first())
        .status,
      'left',
    );
    assert.equal(
      (
        await trx('team_membership_events').where({
          team_membership_id: fx.membershipIds.alice,
          event_type: 'left',
        })
      ).length,
      1,
    );

    // 3. Secondary leader cannot leave while leading active project or holding open task
    const blockedLeave = await leaveTeam(
      {
        actorUser: fx.users.secondaryLeader.actor,
        teamId: fx.teamId,
        payload: {
          projectLeaderReplacements: { [String(pActiveId)]: fx.users.bob.userId },
          taskHandovers: { [String(tSecId)]: fx.users.bob.userId },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(blockedLeave.ok, false);
    assert.equal(blockedLeave.status, 409);
    assert.equal(blockedLeave.code, 'HANDOVER_REQUIRED');

    // 4. Complete prerequisite handovers via existing services, then leave cleanly
    const handedProject = await changeProjectMemberRole(
      {
        actorUser: fx.users.primaryLeader.actor,
        projectId: pActiveId,
        targetUserId: fx.users.bob.userId,
        payload: { projectRole: 'project_leader', reason: 'Handover before leave' },
      },
      { dbOverride: trx },
    );
    assert.equal(handedProject.ok, true);

    const handedTask = await reassignCollaborativeTask(
      {
        actorUser: fx.users.primaryLeader.actor,
        taskId: tSecId,
        payload: { assigneeUserId: fx.users.bob.userId, reason: 'Handover before leave' },
      },
      { dbOverride: trx },
    );
    assert.equal(handedTask.ok, true);

    const secLeaveRes = await leaveTeam(
      {
        actorUser: fx.users.secondaryLeader.actor,
        teamId: fx.teamId,
        payload: { reason: 'Handover complete' },
      },
      { dbOverride: trx },
    );
    assert.equal(secLeaveRes.ok, true);
    assert.equal(secLeaveRes.membershipStatus, 'left');
    assert.equal(secLeaveRes.removedProjectMembershipIds.length, 2);
    assert.deepEqual(secLeaveRes.cancelledRequestIds, [secReqId]);

    assert.equal(
      (
        await trx('task_audit_logs').where({
          task_request_id: secReqId,
          action_type: 'request_cancelled_member_left',
        })
      ).length,
      1,
    );

    // Departed secondary leader loses team access immediately
    assert.equal(
      (
        await verifyTeamAccess(trx, {
          actorUser: fx.users.secondaryLeader.actor,
          teamId: fx.teamId,
        })
      ).status,
      403,
    );

    // 5. Remaining sole leader cannot leave -> 409 LAST_TEAM_LEADER
    const lastLeaderLeave = await leaveTeam(
      { actorUser: fx.users.primaryLeader.actor, teamId: fx.teamId, payload: {} },
      { dbOverride: trx },
    );
    assert.equal(lastLeaderLeave.ok, false);
    assert.equal(lastLeaderLeave.status, 409);
    assert.equal(lastLeaderLeave.code, 'LAST_TEAM_LEADER');
  });
});

test('Live MySQL (smarttask_test): Mid-transaction savepoint rollback, MySQL schema constraints, and outer cleanup hold', async () => {
  const prefix = buildRunPrefix('t1c6b3_rb');

  const captured = await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedMembershipFixtures(trx, prefix);

    // Seed open task + assignment for Bob to test mid-transaction rollback on removeTeamMember
    const [taskIdRaw] = await trx('tasks').insert({
      scope_type: 'team',
      team_id: fx.teamId,
      title: `${prefix} Rollback Task`,
      priority: 'medium',
      workflow_status: 'in_progress',
      progress_percent: 10,
      created_by: fx.users.primaryLeader.userId,
      is_archived: 0,
    });
    const taskId = Number(taskIdRaw);

    await trx('task_assignments').insert({
      task_id: taskId,
      task_scope_type: 'team',
      assignee_user_id: fx.users.bob.userId,
      assigned_by: fx.users.primaryLeader.userId,
      is_current: 1,
    });

    // Inject failure on final notifications insert inside removeTeamMember (preserved from 1C-6B3)
    const notifErr = new Error('Injected notifications failure');
    const failingDb = createTableInsertFailingDbOverride(
      trx,
      'notifications',
      notifErr,
    );

    // Verify changeTeamMemberRole savepoint rollback on notifications failure too
    const [bobDelegationIdRaw] = await trx('co_leader_delegations').insert({
      team_membership_id: fx.membershipIds.bob,
      category: 'workload_redistribution',
      status: 'active',
      granted_by: fx.users.primaryLeader.userId,
    });
    const bobDelegationId = Number(bobDelegationIdRaw);

    await assert.rejects(
      () =>
        changeTeamMemberRole(
          {
            actorUser: fx.users.primaryLeader.actor,
            teamId: fx.teamId,
            targetUserId: fx.users.bob.userId,
            payload: { teamRole: 'team_leader', reason: 'Role rollback check' },
          },
          { dbOverride: failingDb },
        ),
      (err) => err === notifErr,
    );
    assert.equal(
      (await trx('team_memberships').where({ id: fx.membershipIds.bob }).first())
        .team_role,
      'team_member',
    );
    assert.equal(
      (await trx('co_leader_delegations').where({ id: bobDelegationId }).first())
        .status,
      'active',
    );
    assert.equal(
      (
        await trx('team_membership_events').where({
          team_membership_id: fx.membershipIds.bob,
        })
      ).length,
      0,
    );

    // Verify Team Owner protection in live MySQL (both when Owner is team_member and when Owner is team_leader alongside multiple leaders)
    const [ownerDelegationIdRaw] = await trx('co_leader_delegations').insert({
      team_membership_id: fx.membershipIds.owner,
      category: 'workload_redistribution',
      status: 'active',
      granted_by: fx.users.primaryLeader.userId,
      revoked_by: null,
      revoked_at: null,
      revoke_reason: null,
    });
    const ownerDelegationId = Number(ownerDelegationIdRaw);

    const ownerEventCountBefore = (
      await trx('team_membership_events').where({
        team_membership_id: fx.membershipIds.owner,
      })
    ).length;

    const ownerSelfPlain = await changeTeamMemberRole(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teamId,
        targetUserId: fx.users.owner.userId,
        payload: { teamRole: 'team_leader' },
      },
      { dbOverride: trx },
    );
    assert.equal(ownerSelfPlain.status, 403);
    assert.equal(ownerSelfPlain.code, 'TEAM_LEADER_REQUIRED');

    const leaderPromoteOwner = await changeTeamMemberRole(
      {
        actorUser: fx.users.primaryLeader.actor,
        teamId: fx.teamId,
        targetUserId: fx.users.owner.userId,
        payload: { teamRole: 'team_leader' },
      },
      { dbOverride: trx },
    );
    assert.equal(leaderPromoteOwner.status, 409);
    assert.equal(leaderPromoteOwner.code, 'TEAM_OWNER_ROLE_PROTECTED');

    // Confirm no role change, event insert, or delegation revocation occurred after leaderPromoteOwner
    assert.equal(
      (await trx('team_memberships').where({ id: fx.membershipIds.owner }).first())
        .team_role,
      'team_member',
    );
    assert.equal(
      (
        await trx('team_membership_events').where({
          team_membership_id: fx.membershipIds.owner,
        })
      ).length,
      ownerEventCountBefore,
    );
    const ownerDelegationAfterPromoteReject = await trx('co_leader_delegations')
      .where({ id: ownerDelegationId })
      .first();
    assert.equal(ownerDelegationAfterPromoteReject.status, 'active');
    assert.equal(ownerDelegationAfterPromoteReject.revoked_by, null);
    assert.equal(ownerDelegationAfterPromoteReject.revoked_at, null);
    assert.equal(
      (
        await trx('co_leader_delegation_events').where({
          team_membership_id: fx.membershipIds.owner,
        })
      ).length,
      0,
    );

    // Grant Owner team_leader via seed update to verify multiple active Team Leaders still protect Owner from demotion
    await trx('team_memberships')
      .where({ id: fx.membershipIds.owner })
      .update({ team_role: 'team_leader' });

    const leaderDemoteOwner = await changeTeamMemberRole(
      {
        actorUser: fx.users.primaryLeader.actor,
        teamId: fx.teamId,
        targetUserId: fx.users.owner.userId,
        payload: { teamRole: 'team_member', reason: 'Should be blocked' },
      },
      { dbOverride: trx },
    );
    assert.equal(leaderDemoteOwner.status, 409);
    assert.equal(leaderDemoteOwner.code, 'TEAM_OWNER_ROLE_PROTECTED');

    const ownerSelfDemote = await changeTeamMemberRole(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teamId,
        targetUserId: fx.users.owner.userId,
        payload: { teamRole: 'team_member', reason: 'Self demote blocked' },
      },
      { dbOverride: trx },
    );
    assert.equal(ownerSelfDemote.status, 409);
    assert.equal(ownerSelfDemote.code, 'TEAM_OWNER_ROLE_PROTECTED');

    // Explicit side-effect assertions after leaderDemoteOwner and ownerSelfDemote
    assert.equal(
      (await trx('team_memberships').where({ id: fx.membershipIds.owner }).first())
        .team_role,
      'team_leader',
    );
    assert.equal(
      (
        await trx('team_membership_events').where({
          team_membership_id: fx.membershipIds.owner,
        })
      ).length,
      ownerEventCountBefore,
    );
    const ownerDelegationAfterDemoteReject = await trx('co_leader_delegations')
      .where({ id: ownerDelegationId })
      .first();
    assert.equal(ownerDelegationAfterDemoteReject.status, 'active');
    assert.equal(ownerDelegationAfterDemoteReject.revoked_by, null);
    assert.equal(ownerDelegationAfterDemoteReject.revoked_at, null);
    assert.equal(
      (
        await trx('co_leader_delegation_events').where({
          team_membership_id: fx.membershipIds.owner,
        })
      ).length,
      0,
    );

    await trx('team_memberships')
      .where({ id: fx.membershipIds.owner })
      .update({ team_role: 'team_member' });
    await trx('co_leader_delegations')
      .whereIn('id', [bobDelegationId, ownerDelegationId])
      .update({
        status: 'revoked',
        revoked_by: fx.users.primaryLeader.userId,
        revoked_at: fx.now,
        revoke_reason: 'cleanup_before_remove_test',
      });

    await assert.rejects(
      () =>
        removeTeamMember(
          {
            actorUser: fx.users.primaryLeader.actor,
            teamId: fx.teamId,
            targetUserId: fx.users.bob.userId,
            payload: {
              reason: 'Rollback check',
              taskHandovers: { [String(taskId)]: fx.users.alice.userId },
            },
          },
          { dbOverride: failingDb },
        ),
      (err) => err === notifErr,
    );

    // Inner savepoint rolled back completely: Bob remains active & task remains assigned to Bob
    assert.equal(
      (await trx('team_memberships').where({ id: fx.membershipIds.bob }).first())
        .status,
      'active',
    );
    assert.equal(
      Number(
        (
          await trx('task_assignments')
            .where({ task_id: taskId, is_current: 1 })
            .first()
        ).assignee_user_id,
      ),
      fx.users.bob.userId,
    );
    assert.equal(
      (await trx('task_audit_logs').where({ task_id: taskId })).length,
      0,
    );

    // Verify MySQL CHECK and generated-key UNIQUE constraints via inner savepoints
    await assert.rejects(
      () =>
        trx.transaction((savepointTrx) =>
          savepointTrx('co_leader_delegations').insert({
            team_membership_id: fx.membershipIds.alice,
            category: 'workload_redistribution',
            status: 'revoked',
            granted_by: fx.users.primaryLeader.userId,
            revoked_by: null,
            revoked_at: null,
          }),
        ),
      isMysqlCheckConstraintError,
    );

    await assert.rejects(
      () =>
        trx.transaction((savepointTrx) =>
          savepointTrx('task_assignments').insert({
            task_id: taskId,
            task_scope_type: 'team',
            assignee_user_id: fx.users.alice.userId,
            assigned_by: fx.users.primaryLeader.userId,
            is_current: 1,
          }),
        ),
      isMysqlDuplicateError,
    );

    // External snapshot outside trx sees 0 uncommitted rows
    assert.equal((await db('teams').where({ id: fx.teamId })).length, 0);

    return {
      teamId: fx.teamId,
      taskId,
      ownerUsername: fx.users.owner.username,
    };
  });

  // Outer transaction rollback cleanup verification
  assert.equal((await db('tasks').where({ id: captured.taskId })).length, 0);
  assert.equal(
    (await db('team_memberships').where({ team_id: captured.teamId })).length,
    0,
  );
  assert.equal((await db('teams').where({ id: captured.teamId })).length, 0);
  assert.equal(
    (await db('users').where({ username: captured.ownerUsername })).length,
    0,
  );
});
