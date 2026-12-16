const test = require('node:test');
const assert = require('node:assert/strict');

const {
  assertLiveTestEnvironmentGuards,
  buildRunPrefix,
  seedPhase3AFixtures,
  verifyLiveTestDatabase,
  withRolledBackTestTransaction,
} = require('./liveTestGuard');

// Fail closed immediately if required live-test environment guards are missing.
assertLiveTestEnvironmentGuards();

const { destroyDb } = require('../../src/database/knex');
const { createProject } = require('../../src/services/projectService');
const { createProjectTask } = require('../../src/services/collaborativeTaskService');
const {
  approveTaskRequest,
  submitProjectTaskRequest,
} = require('../../src/services/taskRequestService');
const { listTeamActivity } = require('../../src/services/teamActivityService');
const { createNotification } = require('../../src/services/notificationService');
const {
  grantCoLeaderDelegation,
  listTeamDelegations,
  revokeCoLeaderDelegation,
} = require('../../src/services/coLeaderDelegationService');

let db = null;

test.before(async () => {
  db = await verifyLiveTestDatabase();
});

test.after(async () => {
  await destroyDb();
});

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

test('Live MySQL (smarttask_test): Co-Leader grant, duplicate constraint, revoke, re-grant, activity feed, Task Request enforcement, notifications & rollback', async () => {
  const prefix = buildRunPrefix('p4a2_deleg');

  const captured = await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedPhase3AFixtures(trx, prefix);

    // Extra member Bob in activeTeamId
    const bobUsername = `${prefix}_bob`.slice(0, 64);
    const [bobIdRaw] = await trx('users').insert({
      email: `${bobUsername}@example.test`.slice(0, 255),
      username: bobUsername,
      display_name: 'Bob Member',
      password_hash: null,
      account_role: 'standard_user',
      account_status: 'active',
      email_verified: 1,
      email_verified_at: fx.now,
      timezone: 'UTC',
      onboarding_completed_at: fx.now,
    });
    const bobUserId = Number(bobIdRaw);
    const [bobTmIdRaw] = await trx('team_memberships').insert({
      team_id: fx.teams.activeTeamId,
      user_id: bobUserId,
      team_role: 'team_member',
      status: 'active',
      added_by: fx.users.leader.userId,
      removed_at: null,
      removed_by: null,
      removal_reason: null,
    });
    const bobTmId = Number(bobTmIdRaw);

    const projRes = await createProject(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: { name: `${prefix} Delegation Project`, timezone: 'UTC' },
      },
      { dbOverride: trx },
    );
    assert.equal(projRes.ok, true);
    const projectId = projRes.project.id;

    // Seed project memberships for Alice & Bob
    await trx('project_memberships').insert([
      {
        project_id: projectId,
        team_id: fx.teams.activeTeamId,
        team_membership_id: fx.teamMembershipIds.aliceMembershipId,
        user_id: fx.users.alice.userId,
        project_role: 'project_member',
        status: 'active',
        added_by: fx.users.leader.userId,
      },
      {
        project_id: projectId,
        team_id: fx.teams.activeTeamId,
        team_membership_id: bobTmId,
        user_id: bobUserId,
        project_role: 'project_member',
        status: 'active',
        added_by: fx.users.leader.userId,
      },
    ]);

    // Verify chk_co_leader_delegations_state at DB level (revoked row missing revoked_by must fail CHECK 3819)
    await assert.rejects(
      () =>
        trx('co_leader_delegations').insert({
          team_membership_id: fx.teamMembershipIds.aliceMembershipId,
          category: 'workload_redistribution',
          status: 'revoked',
          granted_by: fx.users.leader.userId,
          revoked_by: null,
          revoked_at: fx.now,
        }),
      (err) => err && (err.errno === 3819 || err.code === 'ER_CHECK_CONSTRAINT_VIOLATED'),
    );

    // 1. Grant workload_redistribution to Alice
    const granted = await grantCoLeaderDelegation(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        targetUserId: fx.users.alice.userId,
        payload: {
          category: 'workload_redistribution',
          reason: 'Approve sprint reassignments',
        },
      },
      { dbOverride: trx },
    );
    assert.equal(granted.ok, true);
    assert.equal(granted.status, 201);
    const delegationId1 = granted.delegation.id;

    // Verify uq_co_leader_active_delegation blocks raw duplicate active insert
    await assert.rejects(
      () =>
        trx('co_leader_delegations').insert({
          team_membership_id: fx.teamMembershipIds.aliceMembershipId,
          category: 'workload_redistribution',
          status: 'active',
          granted_by: fx.users.leader.userId,
        }),
      (err) => err && (err.errno === 1062 || err.code === 'ER_DUP_ENTRY'),
    );

    // Notification idempotency check against uq_notifications_recipient_idempotency
    const dedup = await createNotification(trx, {
      recipientUserId: fx.users.alice.userId,
      actorUserId: fx.users.leader.userId,
      notificationType: 'co_leader_delegation_granted',
      entityType: 'co_leader_delegation',
      entityId: delegationId1,
      idempotencyKey: `co_leader_delegation_granted:${delegationId1}:${fx.users.alice.userId}`,
      title: 'Duplicate check',
      body: 'Should deduplicate cleanly',
    });
    assert.equal(dedup.ok, true);
    assert.equal(dedup.deduplicated, true);

    // 2. End-to-end check: Alice (delegated Co-Leader in projectId) approves Bob's task_reassignment
    const taskRes = await createProjectTask(
      {
        actorUser: fx.users.leader.actor,
        projectId,
        payload: { title: `${prefix} Reassign Target`, assigneeUserId: bobUserId },
      },
      { dbOverride: trx },
    );
    const taskId = taskRes.task.id;

    const bobActor = {
      id: bobUserId,
      accountRole: 'standard_user',
      accountStatus: 'active',
      emailVerified: true,
      timezone: 'UTC',
    };
    const req1 = await submitProjectTaskRequest(
      {
        actorUser: bobActor,
        projectId,
        payload: {
          requestType: 'task_reassignment',
          taskId,
          requesterReason: 'Shift task to Alice',
          payload: { assigneeUserId: fx.users.alice.userId },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(req1.ok, true);

    const approved1 = await approveTaskRequest(
      { actorUser: fx.users.alice.actor, requestId: req1.request.id, payload: {} },
      { dbOverride: trx },
    );
    assert.equal(approved1.ok, true);
    assert.equal(
      approved1.request.approvalDecision.authoritySource,
      'co_leader_delegation',
    );

    // 3. Revoke Alice's delegation -> Alice immediately loses reassignment approval authority
    const revoked = await revokeCoLeaderDelegation(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        targetUserId: fx.users.alice.userId,
        payload: { reason: 'Rotation complete' },
      },
      { dbOverride: trx },
    );
    assert.equal(revoked.ok, true);
    assert.equal(revoked.delegation.status, 'revoked');

    const req2 = await submitProjectTaskRequest(
      {
        actorUser: bobActor,
        projectId,
        payload: {
          requestType: 'task_reassignment',
          taskId,
          requesterReason: 'Shift task back to Bob',
          payload: { assigneeUserId: bobUserId },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(req2.ok, true);

    const deniedAfterRevoke = await approveTaskRequest(
      { actorUser: fx.users.alice.actor, requestId: req2.request.id, payload: {} },
      { dbOverride: trx },
    );
    assert.equal(deniedAfterRevoke.ok, false);
    assert.equal(deniedAfterRevoke.status, 403);
    assert.equal(deniedAfterRevoke.code, 'INSUFFICIENT_AUTHORITY');

    // 4. Re-grant after revocation succeeds as episode 2 & appears in Team Activity delegation feed
    const regranted = await grantCoLeaderDelegation(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        targetUserId: fx.users.alice.userId,
        payload: { reason: 'Re-granted for sprint 2' },
      },
      { dbOverride: trx },
    );
    assert.equal(regranted.ok, true);
    assert.notEqual(regranted.delegation.id, delegationId1);

    const listHistory = await listTeamDelegations(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        query: { includeRevoked: 'true' },
      },
      { dbOverride: trx },
    );
    assert.equal(listHistory.ok, true);
    assert.equal(listHistory.delegations.length, 2);

    const activityRes = await listTeamActivity(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        query: { category: 'delegation' },
      },
      { dbOverride: trx },
    );
    assert.equal(activityRes.ok, true);
    assert.equal(activityRes.activities.length, 3); // granted, revoked, granted

    // 5. Mid-transaction SAVEPOINT rollback when co_leader_delegation_events insert fails
    const injectedErr = new Error('Simulated event log failure');
    injectedErr.code = 'SIMULATED_EVENT_FAILURE';
    const failingDb = createTableInsertFailingDbOverride(
      trx,
      'co_leader_delegation_events',
      injectedErr,
    );
    await assert.rejects(
      () =>
        grantCoLeaderDelegation(
          {
            actorUser: fx.users.leader.actor,
            teamId: fx.teams.activeTeamId,
            targetUserId: bobUserId,
            payload: {},
          },
          { dbOverride: failingDb },
        ),
      (err) => err.code === 'SIMULATED_EVENT_FAILURE',
    );
    const bobDelegationsAfterFail = await trx('co_leader_delegations').where({
      team_membership_id: bobTmId,
    });
    assert.equal(bobDelegationsAfterFail.length, 0);

    return {
      delegationIds: [delegationId1, regranted.delegation.id],
      taskId,
      teamSlug: fx.teams.activeTeamSlug,
    };
  });

  // 6. Verify zero leftover rows persisted in smarttask_test after outer rollback
  assert.equal(
    (await db('co_leader_delegations').whereIn('id', captured.delegationIds)).length,
    0,
  );
  assert.equal(
    (
      await db('co_leader_delegation_events').whereIn(
        'co_leader_delegation_id',
        captured.delegationIds,
      )
    ).length,
    0,
  );
  assert.equal((await db('tasks').where({ id: captured.taskId })).length, 0);
  assert.equal(
    (await db('teams').where({ slug: captured.teamSlug })).length,
    0,
  );
});
