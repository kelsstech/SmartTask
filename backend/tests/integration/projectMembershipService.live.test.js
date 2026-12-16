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
const {
  verifyProjectAccess,
  verifyTeamAccess,
} = require('../../src/services/authorizationService');
const {
  archiveProject,
  createProject,
} = require('../../src/services/projectService');
const {
  addProjectMember,
  changeProjectMemberRole,
  listProjectMembers,
  removeProjectMember,
} = require('../../src/services/projectMembershipService');
const {
  listProjectTasks,
} = require('../../src/services/collaborativeTaskService');

let db = null;

test.before(async () => {
  db = await verifyLiveTestDatabase();
});

test.after(async () => {
  await destroyDb();
});

async function seedExtraTeamUser(trx, fx, suffix, displayName, { addToActiveTeam = true } = {}) {
  const username = `${fx.prefix}_${suffix}`.slice(0, 64);
  const email = `${username}@example.test`.slice(0, 255);
  const [userIdRaw] = await trx('users').insert({
    email,
    username,
    display_name: displayName,
    password_hash: null,
    account_role: 'standard_user',
    account_status: 'active',
    email_verified: 1,
    email_verified_at: fx.now,
    timezone: 'UTC',
    onboarding_completed_at: fx.now,
  });
  const userId = Number(userIdRaw);

  let teamMembershipId = null;
  if (addToActiveTeam) {
    const [tmIdRaw] = await trx('team_memberships').insert({
      team_id: fx.teams.activeTeamId,
      user_id: userId,
      team_role: 'team_member',
      status: 'active',
      added_by: fx.users.leader.userId,
      removed_at: null,
      removed_by: null,
      removal_reason: null,
    });
    teamMembershipId = Number(tmIdRaw);
  }

  return {
    userId,
    username,
    teamMembershipId,
    actor: {
      id: userId,
      accountRole: 'standard_user',
      accountStatus: 'active',
      emailVerified: true,
      timezone: 'UTC',
    },
  };
}

test('Live MySQL (smarttask_test): Listing, adding, role permissions, duplicate block, and parent-team enforcement', async () => {
  const prefix = buildRunPrefix('p3b_add_list');

  await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedPhase3AFixtures(trx, prefix);
    const bob = await seedExtraTeamUser(trx, fx, 'bob', 'Bob Member');
    const carol = await seedExtraTeamUser(trx, fx, 'carol', 'Carol Peer');
    const outsider = await seedExtraTeamUser(trx, fx, 'outsider', 'Outsider User', {
      addToActiveTeam: false,
    });

    const p1Res = await createProject(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: { name: `${prefix} Project 1` },
      },
      { dbOverride: trx },
    );
    assert.equal(p1Res.ok, true);
    const p1Id = p1Res.project.id;

    const p2Res = await createProject(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: { name: `${prefix} Project 2` },
      },
      { dbOverride: trx },
    );
    assert.equal(p2Res.ok, true);
    const p2Id = p2Res.project.id;

    // Team Leader adds Alice as initial Project Leader on P1
    const addAlice = await addProjectMember(
      {
        actorUser: fx.users.leader.actor,
        projectId: p1Id,
        payload: {
          userId: fx.users.alice.userId,
          projectRole: 'project_leader',
          reason: 'Initial lead',
        },
      },
      { dbOverride: trx },
    );
    assert.equal(addAlice.ok, true);
    assert.equal(addAlice.status, 201);
    assert.equal(addAlice.readded, false);
    assert.equal(addAlice.membership.isProjectLeader, true);

    // Project Leader Alice CANNOT add Carol as project_leader -> 403 TEAM_LEADER_REQUIRED
    const aliceAddLeaderDenied = await addProjectMember(
      {
        actorUser: fx.users.alice.actor,
        projectId: p1Id,
        payload: { userId: carol.userId, projectRole: 'project_leader' },
      },
      { dbOverride: trx },
    );
    assert.equal(aliceAddLeaderDenied.status, 403);
    assert.equal(aliceAddLeaderDenied.code, 'TEAM_LEADER_REQUIRED');

    // Project Leader Alice CAN add Bob as project_member -> 201
    const aliceAddBob = await addProjectMember(
      {
        actorUser: fx.users.alice.actor,
        projectId: p1Id,
        payload: { userId: bob.userId },
      },
      { dbOverride: trx },
    );
    assert.equal(aliceAddBob.ok, true);
    assert.equal(aliceAddBob.status, 201);
    assert.equal(aliceAddBob.membership.projectRole, 'project_member');

    // Duplicate active membership rejected -> 409 ALREADY_PROJECT_MEMBER
    const dupAddBob = await addProjectMember(
      {
        actorUser: fx.users.leader.actor,
        projectId: p1Id,
        payload: { userId: bob.userId },
      },
      { dbOverride: trx },
    );
    assert.equal(dupAddBob.status, 409);
    assert.equal(dupAddBob.code, 'ALREADY_PROJECT_MEMBER');

    // Second project_leader rejected on add -> 409 PROJECT_LEADER_ALREADY_EXISTS
    const dupLeaderAdd = await addProjectMember(
      {
        actorUser: fx.users.leader.actor,
        projectId: p1Id,
        payload: { userId: carol.userId, projectRole: 'project_leader' },
      },
      { dbOverride: trx },
    );
    assert.equal(dupLeaderAdd.status, 409);
    assert.equal(dupLeaderAdd.code, 'PROJECT_LEADER_ALREADY_EXISTS');

    // Regular project_member Bob denied add -> 403 PROJECT_LEADER_REQUIRED
    const bobAddDenied = await addProjectMember(
      {
        actorUser: bob.actor,
        projectId: p1Id,
        payload: { userId: carol.userId },
      },
      { dbOverride: trx },
    );
    assert.equal(bobAddDenied.status, 403);
    assert.equal(bobAddDenied.code, 'PROJECT_LEADER_REQUIRED');

    // Non-project Owner / Carol denied -> 403 FORBIDDEN; System Admin -> 403 FORBIDDEN
    for (const nonProjActor of [
      fx.users.owner.actor,
      carol.actor,
      fx.users.sysAdmin.actor,
    ]) {
      const denied = await addProjectMember(
        {
          actorUser: nonProjActor,
          projectId: p1Id,
          payload: { userId: carol.userId },
        },
        { dbOverride: trx },
      );
      assert.equal(denied.status, 403);
      assert.equal(denied.code, 'FORBIDDEN');
    }

    // Outsider, removed team member, left team member cannot be added -> 409 TEAM_MEMBERSHIP_REQUIRED
    for (const badTargetId of [
      outsider.userId,
      fx.users.removedMember.userId,
      fx.users.leftMember.userId,
    ]) {
      const rejected = await addProjectMember(
        {
          actorUser: fx.users.leader.actor,
          projectId: p1Id,
          payload: { userId: badTargetId },
        },
        { dbOverride: trx },
      );
      assert.equal(rejected.status, 409);
      assert.equal(rejected.code, 'TEAM_MEMBERSHIP_REQUIRED');
    }

    // Listing enforcement: Alice, Bob, Team Leader allowed; Owner, Carol, Outsider, System Admin denied
    const listBob = await listProjectMembers(
      { actorUser: bob.actor, projectId: p1Id },
      { dbOverride: trx },
    );
    assert.equal(listBob.ok, true);
    assert.deepEqual(
      listBob.members.map((m) => [m.userId, m.projectRole]),
      [
        [fx.users.alice.userId, 'project_leader'],
        [bob.userId, 'project_member'],
      ],
    );

    const listLeaderP2 = await listProjectMembers(
      { actorUser: fx.users.leader.actor, projectId: p2Id },
      { dbOverride: trx },
    );
    assert.equal(listLeaderP2.ok, true);
    assert.deepEqual(listLeaderP2.members, []);

    for (const deniedActor of [
      fx.users.owner.actor,
      carol.actor,
      outsider.actor,
      fx.users.sysAdmin.actor,
    ]) {
      const deniedList = await listProjectMembers(
        { actorUser: deniedActor, projectId: p1Id },
        { dbOverride: trx },
      );
      assert.equal(deniedList.status, 403);
      assert.equal(deniedList.code, 'FORBIDDEN');
    }
  });
});

test('Live MySQL (smarttask_test): Role changes replace Project Leader under uq_pm_active_leader and allow unled demotion', async () => {
  const prefix = buildRunPrefix('p3b_roles');

  await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedPhase3AFixtures(trx, prefix);
    const bob = await seedExtraTeamUser(trx, fx, 'bob', 'Bob Member');

    const projRes = await createProject(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: { name: `${prefix} Role Project` },
      },
      { dbOverride: trx },
    );
    const projectId = projRes.project.id;

    await addProjectMember(
      {
        actorUser: fx.users.leader.actor,
        projectId,
        payload: { userId: fx.users.alice.userId, projectRole: 'project_leader' },
      },
      { dbOverride: trx },
    );
    await addProjectMember(
      {
        actorUser: fx.users.leader.actor,
        projectId,
        payload: { userId: bob.userId, projectRole: 'project_member' },
      },
      { dbOverride: trx },
    );

    // Project Leader Alice, Team Owner, and System Admin cannot change roles
    const aliceDenied = await changeProjectMemberRole(
      {
        actorUser: fx.users.alice.actor,
        projectId,
        targetUserId: bob.userId,
        payload: { projectRole: 'project_leader' },
      },
      { dbOverride: trx },
    );
    assert.equal(aliceDenied.status, 403);
    assert.equal(aliceDenied.code, 'TEAM_LEADER_REQUIRED');

    const ownerDenied = await changeProjectMemberRole(
      {
        actorUser: fx.users.owner.actor,
        projectId,
        targetUserId: bob.userId,
        payload: { projectRole: 'project_leader' },
      },
      { dbOverride: trx },
    );
    assert.equal(ownerDenied.status, 403);
    assert.equal(ownerDenied.code, 'TEAM_LEADER_REQUIRED');

    const adminDenied = await changeProjectMemberRole(
      {
        actorUser: fx.users.sysAdmin.actor,
        projectId,
        targetUserId: bob.userId,
        payload: { projectRole: 'project_leader' },
      },
      { dbOverride: trx },
    );
    assert.equal(adminDenied.status, 403);
    assert.equal(adminDenied.code, 'FORBIDDEN');

    // Promote Bob -> atomically demotes Alice FIRST in real MySQL (satisfies uq_pm_active_leader)
    const promoted = await changeProjectMemberRole(
      {
        actorUser: fx.users.leader.actor,
        projectId,
        targetUserId: bob.userId,
        payload: { projectRole: 'project_leader', reason: 'Live leader swap' },
      },
      { dbOverride: trx },
    );
    assert.equal(promoted.ok, true);
    assert.equal(promoted.status, 200);
    assert.equal(promoted.changed, true);
    assert.equal(promoted.replacedLeaderUserId, fx.users.alice.userId);
    assert.equal(promoted.membership.projectRole, 'project_leader');

    const roleEvents = await trx('project_membership_events')
      .where({ project_id: projectId, event_type: 'role_changed' })
      .orderBy('id', 'asc');
    assert.equal(roleEvents.length, 2);
    assert.equal(Number(roleEvents[0].user_id), fx.users.alice.userId);
    assert.equal(roleEvents[0].new_role, 'project_member');
    assert.equal(Number(roleEvents[1].user_id), bob.userId);
    assert.equal(roleEvents[1].new_role, 'project_leader');

    // Demote Bob -> leaves project cleanly with 0 active Project Leaders
    const demoted = await changeProjectMemberRole(
      {
        actorUser: fx.users.leader.actor,
        projectId,
        targetUserId: bob.userId,
        payload: { projectRole: 'project_member', reason: 'Unled state' },
      },
      { dbOverride: trx },
    );
    assert.equal(demoted.ok, true);
    assert.equal(demoted.changed, true);
    const activeLeaders = await trx('project_memberships').where({
      project_id: projectId,
      status: 'active',
      project_role: 'project_leader',
    });
    assert.equal(activeLeaders.length, 0);
  });
});

test('Live MySQL (smarttask_test): Workflow A removal enforces handovers, assignment history, request cancellation + audit, preserves team membership, and supports re-addition', async () => {
  const prefix = buildRunPrefix('p3b_workflow_a');

  await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedPhase3AFixtures(trx, prefix);
    const bob = await seedExtraTeamUser(trx, fx, 'bob', 'Bob Member');
    const carol = await seedExtraTeamUser(trx, fx, 'carol', 'Carol Peer');

    const projRes = await createProject(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: { name: `${prefix} Workflow A Project` },
      },
      { dbOverride: trx },
    );
    const projectId = projRes.project.id;

    await addProjectMember(
      {
        actorUser: fx.users.leader.actor,
        projectId,
        payload: { userId: fx.users.alice.userId, projectRole: 'project_leader' },
      },
      { dbOverride: trx },
    );
    await addProjectMember(
      {
        actorUser: fx.users.leader.actor,
        projectId,
        payload: { userId: bob.userId, projectRole: 'project_member' },
      },
      { dbOverride: trx },
    );

    // Seed open incomplete project task T1, completed project task T2, and team task T3 assigned to Alice
    const [t1IdRaw] = await trx('tasks').insert({
      scope_type: 'project',
      solo_workspace_id: null,
      team_id: fx.teams.activeTeamId,
      project_id: projectId,
      title: `${prefix} Open Project Task`,
      description: 'Needs handover on removal',
      priority: 'high',
      workflow_status: 'in_progress',
      progress_percent: 45,
      created_by: fx.users.leader.userId,
      is_archived: 0,
    });
    const t1Id = Number(t1IdRaw);

    const [t2IdRaw] = await trx('tasks').insert({
      scope_type: 'project',
      solo_workspace_id: null,
      team_id: fx.teams.activeTeamId,
      project_id: projectId,
      title: `${prefix} Completed Project Task`,
      priority: 'low',
      workflow_status: 'completed',
      progress_percent: 100,
      created_by: fx.users.leader.userId,
      completed_at: fx.now,
      completed_by: fx.users.alice.userId,
      is_archived: 0,
    });
    const t2Id = Number(t2IdRaw);

    const [t3IdRaw] = await trx('tasks').insert({
      scope_type: 'team',
      solo_workspace_id: null,
      team_id: fx.teams.activeTeamId,
      project_id: null,
      title: `${prefix} Open Team Task`,
      priority: 'medium',
      workflow_status: 'pending',
      progress_percent: 0,
      created_by: fx.users.leader.userId,
      is_archived: 0,
    });
    const t3Id = Number(t3IdRaw);

    await trx('task_assignments').insert([
      {
        task_id: t1Id,
        task_scope_type: 'project',
        assignee_user_id: fx.users.alice.userId,
        assigned_by: fx.users.leader.userId,
        is_current: 1,
        unassigned_at: null,
        unassigned_by: null,
      },
      {
        task_id: t2Id,
        task_scope_type: 'project',
        assignee_user_id: fx.users.alice.userId,
        assigned_by: fx.users.leader.userId,
        is_current: 1,
        unassigned_at: null,
        unassigned_by: null,
      },
      {
        task_id: t3Id,
        task_scope_type: 'team',
        assignee_user_id: fx.users.alice.userId,
        assigned_by: fx.users.leader.userId,
        is_current: 1,
        unassigned_at: null,
        unassigned_by: null,
      },
    ]);

    // Seed pending requests: Alice's project request R1 (cancelled), Alice's team request R2 (kept), Bob's project request R3 (kept)
    const [r1IdRaw] = await trx('task_requests').insert({
      request_type: 'deadline_priority_change',
      scope_type: 'project',
      team_id: fx.teams.activeTeamId,
      project_id: projectId,
      task_id: t1Id,
      resulting_task_id: null,
      requester_id: fx.users.alice.userId,
      status: 'pending',
      payload_json: JSON.stringify({ priority: 'high' }),
      requester_reason: 'Alice pending project request',
      resolved_at: null,
    });
    const r1Id = Number(r1IdRaw);

    const [r2IdRaw] = await trx('task_requests').insert({
      request_type: 'deadline_priority_change',
      scope_type: 'team',
      team_id: fx.teams.activeTeamId,
      project_id: null,
      task_id: t3Id,
      resulting_task_id: null,
      requester_id: fx.users.alice.userId,
      status: 'pending',
      payload_json: JSON.stringify({ priority: 'high' }),
      requester_reason: 'Alice pending team request',
      resolved_at: null,
    });
    const r2Id = Number(r2IdRaw);

    const [r3IdRaw] = await trx('task_requests').insert({
      request_type: 'deadline_priority_change',
      scope_type: 'project',
      team_id: fx.teams.activeTeamId,
      project_id: projectId,
      task_id: t1Id,
      resulting_task_id: null,
      requester_id: bob.userId,
      status: 'pending',
      payload_json: JSON.stringify({ priority: 'low' }),
      requester_reason: 'Bob pending project request',
      resolved_at: null,
    });
    const r3Id = Number(r3IdRaw);

    // Missing leader replacement blocked
    const missingLeader = await removeProjectMember(
      {
        actorUser: fx.users.leader.actor,
        projectId,
        targetUserId: fx.users.alice.userId,
        payload: { taskHandovers: { [String(t1Id)]: bob.userId } },
      },
      { dbOverride: trx },
    );
    assert.equal(missingLeader.status, 409);
    assert.equal(missingLeader.code, 'PROJECT_LEADER_REPLACEMENT_REQUIRED');

    // Missing task handover blocked
    const missingTask = await removeProjectMember(
      {
        actorUser: fx.users.leader.actor,
        projectId,
        targetUserId: fx.users.alice.userId,
        payload: { replacementLeaderUserId: bob.userId },
      },
      { dbOverride: trx },
    );
    assert.equal(missingTask.status, 409);
    assert.equal(missingTask.code, 'TASK_HANDOVER_REQUIRED');

    // Ineligible handover target Carol (in team, NOT in project) blocked
    const badHandover = await removeProjectMember(
      {
        actorUser: fx.users.leader.actor,
        projectId,
        targetUserId: fx.users.alice.userId,
        payload: {
          replacementLeaderUserId: bob.userId,
          taskHandovers: { [String(t1Id)]: carol.userId },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(badHandover.status, 409);
    assert.equal(badHandover.code, 'INELIGIBLE_TASK_REPLACEMENT');

    // Phase 3C-5 Task Handover lookup via listProjectTasks matches open assigned task T1 and excludes completed T2 & team T3
    const liveTaskCheckBefore = await listProjectTasks(
      {
        actorUser: fx.users.leader.actor,
        projectId,
        query: { assigneeUserId: String(fx.users.alice.userId) },
      },
      { dbOverride: trx },
    );
    assert.equal(liveTaskCheckBefore.ok, true);
    assert.deepEqual(
      liveTaskCheckBefore.tasks
        .filter((t) => !t.isArchived && t.status !== 'completed')
        .map((t) => [t.id, t.assignee?.userId]),
      [[t1Id, fx.users.alice.userId]],
    );

    // Valid Workflow A removal of Alice -> hands T1 & leadership to Bob, cancels R1 with audit log, keeps team membership
    const removed = await removeProjectMember(
      {
        actorUser: fx.users.leader.actor,
        projectId,
        targetUserId: fx.users.alice.userId,
        payload: {
          reason: 'Completed sprint rotation',
          replacementLeaderUserId: bob.userId,
          taskHandovers: { [String(t1Id)]: bob.userId },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(removed.ok, true);
    assert.equal(removed.status, 200);
    assert.equal(removed.removedUserId, fx.users.alice.userId);
    assert.equal(removed.replacedLeaderUserId, bob.userId);
    assert.deepEqual(removed.reassignedTaskIds, [t1Id]);
    assert.deepEqual(removed.cancelledRequestIds, [r1Id]);

    // Verify listProjectTasks reflects handover from Alice to Bob
    const liveTaskCheckAfter = await listProjectTasks(
      {
        actorUser: fx.users.leader.actor,
        projectId,
        query: { assigneeUserId: String(bob.userId) },
      },
      { dbOverride: trx },
    );
    assert.equal(liveTaskCheckAfter.ok, true);
    assert.deepEqual(
      liveTaskCheckAfter.tasks.map((t) => [t.id, t.assignee?.userId]),
      [[t1Id, bob.userId]],
    );

    // Parent team membership of Alice stays active!
    const aliceTm = await trx('team_memberships')
      .where({ team_id: fx.teams.activeTeamId, user_id: fx.users.alice.userId })
      .first();
    assert.equal(aliceTm.status, 'active');

    // Assignment history consistency on T1
    const t1Assignments = await trx('task_assignments')
      .where({ task_id: t1Id })
      .orderBy('id', 'asc');
    assert.equal(t1Assignments.length, 2);
    assert.equal(Number(t1Assignments[0].assignee_user_id), fx.users.alice.userId);
    assert.equal(Number(t1Assignments[0].is_current), 0);
    assert.ok(t1Assignments[0].unassigned_at !== null);
    assert.equal(Number(t1Assignments[0].unassigned_by), fx.users.leader.userId);
    assert.equal(Number(t1Assignments[1].assignee_user_id), bob.userId);
    assert.equal(Number(t1Assignments[1].is_current), 1);
    assert.equal(t1Assignments[1].unassigned_at, null);
    assert.equal(t1Assignments[1].assignment_reason, 'project_member_removal_handover');

    // Completed task T2 & team task T3 untouched
    const t2Current = await trx('task_assignments').where({ task_id: t2Id, is_current: 1 }).first();
    assert.equal(Number(t2Current.assignee_user_id), fx.users.alice.userId);
    const t3Current = await trx('task_assignments').where({ task_id: t3Id, is_current: 1 }).first();
    assert.equal(Number(t3Current.assignee_user_id), fx.users.alice.userId);

    // Pending project request R1 cancelled + audit log, 0 approval_decisions; R2 and R3 kept pending
    assert.equal((await trx('task_requests').where({ id: r1Id }).first()).status, 'cancelled');
    assert.equal((await trx('task_requests').where({ id: r2Id }).first()).status, 'pending');
    assert.equal((await trx('task_requests').where({ id: r3Id }).first()).status, 'pending');
    assert.equal(
      (await trx('approval_decisions').whereIn('task_request_id', [r1Id, r2Id, r3Id])).length,
      0,
    );

    const cancelAudit = await trx('task_audit_logs')
      .where({ task_request_id: r1Id, action_type: 'request_cancelled_project_member_removed' })
      .first();
    assert.ok(cancelAudit);
    const reassignAudit = await trx('task_audit_logs')
      .where({ task_id: t1Id, action_type: 'reassigned' })
      .first();
    assert.ok(reassignAudit);

    // Immediate post-removal project access denied, team access still allowed
    assert.equal(
      (await verifyProjectAccess(trx, { actorUser: fx.users.alice.actor, projectId })).status,
      403,
    );
    assert.equal(
      (await verifyTeamAccess(trx, { actorUser: fx.users.alice.actor, teamId: fx.teams.activeTeamId })).ok,
      true,
    );

    // Re-add previously removed Alice -> inserts NEW active row while preserving historical removed row + 'readded' event
    const readded = await addProjectMember(
      {
        actorUser: fx.users.leader.actor,
        projectId,
        payload: { userId: fx.users.alice.userId, reason: 'Back onto project' },
      },
      { dbOverride: trx },
    );
    assert.equal(readded.ok, true);
    assert.equal(readded.status, 201);
    assert.equal(readded.readded, true);
    assert.equal(readded.membership.projectRole, 'project_member');

    const aliceHistoryRows = await trx('project_memberships')
      .where({ project_id: projectId, user_id: fx.users.alice.userId })
      .orderBy('id', 'asc');
    assert.equal(aliceHistoryRows.length, 2);
    assert.equal(aliceHistoryRows[0].status, 'removed');
    assert.equal(aliceHistoryRows[1].status, 'active');

    const eventTypes = (
      await trx('project_membership_events')
        .where({ project_id: projectId, user_id: fx.users.alice.userId })
        .orderBy('id', 'asc')
    ).map((e) => e.event_type);
    assert.deepEqual(eventTypes, ['added', 'removed', 'readded']);
  });
});

test('Live MySQL (smarttask_test): Archived teams/projects reject mutations and outer transaction rolls back completely', async () => {
  const prefix = buildRunPrefix('p3b_arch_rb');
  const projectName = `${prefix} Rolled Back Project`;

  const captured = await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedPhase3AFixtures(trx, prefix);
    const bob = await seedExtraTeamUser(trx, fx, 'bob', 'Bob Member');

    const pRes = await createProject(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: { name: projectName },
      },
      { dbOverride: trx },
    );
    const projectId = pRes.project.id;

    await addProjectMember(
      {
        actorUser: fx.users.leader.actor,
        projectId,
        payload: { userId: fx.users.alice.userId, projectRole: 'project_leader' },
      },
      { dbOverride: trx },
    );

    const archRes = await archiveProject(
      { actorUser: fx.users.leader.actor, projectId, payload: {} },
      { dbOverride: trx },
    );
    assert.equal(archRes.ok, true);

    // Mutations on archived project rejected (409 PROJECT_ARCHIVED)
    assert.equal(
      (
        await addProjectMember(
          {
            actorUser: fx.users.leader.actor,
            projectId,
            payload: { userId: bob.userId },
          },
          { dbOverride: trx },
        )
      ).code,
      'PROJECT_ARCHIVED',
    );
    assert.equal(
      (
        await changeProjectMemberRole(
          {
            actorUser: fx.users.leader.actor,
            projectId,
            targetUserId: fx.users.alice.userId,
            payload: { projectRole: 'project_member' },
          },
          { dbOverride: trx },
        )
      ).code,
      'PROJECT_ARCHIVED',
    );
    assert.equal(
      (
        await removeProjectMember(
          {
            actorUser: fx.users.leader.actor,
            projectId,
            targetUserId: fx.users.alice.userId,
            payload: {},
          },
          { dbOverride: trx },
        )
      ).code,
      'PROJECT_ARCHIVED',
    );

    // Seed project under archived team and verify TEAM_ARCHIVED rejection
    const [archTeamProjIdRaw] = await trx('projects').insert({
      team_id: fx.teams.archivedTeamId,
      name: `${prefix} Archived Team Proj`,
      status: 'active',
      created_by: fx.users.leader.userId,
    });
    assert.equal(
      (
        await addProjectMember(
          {
            actorUser: fx.users.leader.actor,
            projectId: Number(archTeamProjIdRaw),
            payload: { userId: fx.users.leader.userId },
          },
          { dbOverride: trx },
        )
      ).code,
      'TEAM_ARCHIVED',
    );

    return {
      projectId,
      teamSlug: fx.teams.activeTeamSlug,
      aliceUsername: fx.users.alice.username,
    };
  });

  // Verify zero persisted rows after outer transaction rollback
  assert.equal((await db('projects').where({ id: captured.projectId })).length, 0);
  assert.equal((await db('teams').where({ slug: captured.teamSlug })).length, 0);
  assert.equal((await db('users').where({ username: captured.aliceUsername })).length, 0);
  assert.equal((await db('project_memberships').where({ project_id: captured.projectId })).length, 0);
});
