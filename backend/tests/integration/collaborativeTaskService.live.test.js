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
const {
  archiveCollaborativeTask,
  completeCollaborativeTask,
  createProjectTask,
  createTeamTask,
  getCollaborativeTaskById,
  listProjectTasks,
  listTeamTasks,
  reassignCollaborativeTask,
  reopenCollaborativeTask,
  restoreCollaborativeTask,
  updateCollaborativeTaskDetails,
  updateCollaborativeTaskProgress,
} = require('../../src/services/collaborativeTaskService');

let db = null;

test.before(async () => {
  db = await verifyLiveTestDatabase();
});

test.after(async () => {
  await destroyDb();
});

async function seedExtraTeamUser(
  trx,
  fx,
  suffix,
  displayName,
  { addToActiveTeam = true } = {},
) {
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

async function seedProjectMembership(
  trx,
  fx,
  { projectId, teamId = fx.teams.activeTeamId, teamMembershipId, userId, role = 'project_member' },
) {
  const [pmIdRaw] = await trx('project_memberships').insert({
    project_id: projectId,
    team_id: teamId,
    team_membership_id: teamMembershipId,
    user_id: userId,
    project_role: role,
    status: 'active',
    added_by: fx.users.leader.userId,
    removed_at: null,
    removed_by: null,
    removal_reason: null,
  });
  return Number(pmIdRaw);
}

test('Live MySQL (smarttask_test): Team/project task creation, scoped listing (project_id: null), IDOR isolation, authorization, and assignee eligibility', async () => {
  const prefix = buildRunPrefix('p4a_create_list');

  await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedPhase3AFixtures(trx, prefix);
    const bob = await seedExtraTeamUser(trx, fx, 'bob', 'Bob Member');
    const outsider = await seedExtraTeamUser(trx, fx, 'outsider', 'Outsider User', {
      addToActiveTeam: false,
    });

    // Create two active projects: one with explicit Asia/Manila timezone, one inheriting team UTC timezone
    const p1Res = await createProject(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: { name: `${prefix} Manila Project`, timezone: 'Asia/Manila' },
      },
      { dbOverride: trx },
    );
    assert.equal(p1Res.ok, true);
    const p1Id = p1Res.project.id;

    const p2Res = await createProject(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: { name: `${prefix} Inherit TZ Project` },
      },
      { dbOverride: trx },
    );
    assert.equal(p2Res.ok, true);
    const p2Id = p2Res.project.id;

    // Seed Alice as Project Leader on P1 and Bob only on P2 (not P1)
    await seedProjectMembership(trx, fx, {
      projectId: p1Id,
      teamMembershipId: fx.teamMembershipIds.aliceMembershipId,
      userId: fx.users.alice.userId,
      role: 'project_leader',
    });
    await seedProjectMembership(trx, fx, {
      projectId: p2Id,
      teamMembershipId: bob.teamMembershipId,
      userId: bob.userId,
      role: 'project_member',
    });

    // Seed a Solo Workspace + Solo task for leader to verify collaborative APIs isolate Solo tasks
    const [soloWsIdRaw] = await trx('solo_workspaces').insert({
      owner_user_id: fx.users.leader.userId,
      name: `${prefix} Personal`,
      timezone: 'UTC',
    });
    const [soloTaskIdRaw] = await trx('tasks').insert({
      scope_type: 'solo',
      solo_workspace_id: Number(soloWsIdRaw),
      team_id: null,
      project_id: null,
      title: `${prefix} Secret Solo Task`,
      description: 'Private solo item',
      priority: 'high',
      workflow_status: 'pending',
      progress_percent: 0,
      due_date: '2026-12-10',
      created_by: fx.users.leader.userId,
      source_request_id: null,
      is_archived: 0,
      archived_at: null,
      archived_by: null,
      completed_at: null,
      completed_by: null,
    });
    const soloTaskId = Number(soloTaskIdRaw);

    // Non-Team Leaders cannot create Team or Project tasks:
    // - On team scope, active team members (owner, alice) receive TEAM_LEADER_REQUIRED.
    // - On project scope, non-project-member owner receives FORBIDDEN while active project_leader alice receives TEAM_LEADER_REQUIRED.
    for (const [deniedActor, expectedProjCode] of [
      [fx.users.owner.actor, 'FORBIDDEN'],
      [fx.users.alice.actor, 'TEAM_LEADER_REQUIRED'],
    ]) {
      const deniedTeam = await createTeamTask(
        {
          actorUser: deniedActor,
          teamId: fx.teams.activeTeamId,
          payload: { title: 'Unauthorized Team Task' },
        },
        { dbOverride: trx },
      );
      assert.equal(deniedTeam.status, 403);
      assert.equal(deniedTeam.code, 'TEAM_LEADER_REQUIRED');

      const deniedProj = await createProjectTask(
        {
          actorUser: deniedActor,
          projectId: p1Id,
          payload: { title: 'Unauthorized Project Task' },
        },
        { dbOverride: trx },
      );
      assert.equal(deniedProj.status, 403);
      assert.equal(deniedProj.code, expectedProjCode);
    }

    const sysAdminDenied = await createTeamTask(
      {
        actorUser: fx.users.sysAdmin.actor,
        teamId: fx.teams.activeTeamId,
        payload: { title: 'SysAdmin Blocked' },
      },
      { dbOverride: trx },
    );
    assert.equal(sysAdminDenied.status, 403);
    assert.equal(sysAdminDenied.code, 'FORBIDDEN');

    // Removed/left/outsider cannot be assigned team tasks; team member Bob (not in P1) cannot be assigned P1 tasks
    for (const badAssigneeId of [
      fx.users.removedMember.userId,
      fx.users.leftMember.userId,
      outsider.userId,
    ]) {
      const badTeamAssign = await createTeamTask(
        {
          actorUser: fx.users.leader.actor,
          teamId: fx.teams.activeTeamId,
          payload: { title: 'Bad Assignee', assigneeUserId: badAssigneeId },
        },
        { dbOverride: trx },
      );
      assert.equal(badTeamAssign.status, 409);
      assert.equal(badTeamAssign.code, 'INELIGIBLE_ASSIGNEE');
    }

    const bobNotInP1 = await createProjectTask(
      {
        actorUser: fx.users.leader.actor,
        projectId: p1Id,
        payload: { title: 'Cross-Project Assignee', assigneeUserId: bob.userId },
      },
      { dbOverride: trx },
    );
    assert.equal(bobNotInP1.status, 409);
    assert.equal(bobNotInP1.code, 'INELIGIBLE_ASSIGNEE');

    // Boundary moment: 2026-12-14T16:30:00Z => 2026-12-14 in UTC (team/P2), 2026-12-15 in Asia/Manila (P1)
    const boundaryNow = new Date('2026-12-14T16:30:00.000Z');

    // Create Team task (project_id IS NULL) assigned to Alice
    const teamTaskRes = await createTeamTask(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: {
          title: `${prefix} Team Task`,
          description: 'Team level deliverable',
          priority: 'high',
          dueDate: '2026-12-14',
          assigneeUserId: fx.users.alice.userId,
          assignmentReason: 'Initial owner',
        },
      },
      { dbOverride: trx, now: boundaryNow },
    );
    assert.equal(teamTaskRes.ok, true);
    assert.equal(teamTaskRes.status, 201);
    assert.equal(teamTaskRes.task.scopeType, 'team');
    assert.equal(teamTaskRes.task.projectId, null);
    assert.equal(teamTaskRes.task.assignee.userId, fx.users.alice.userId);
    assert.equal(teamTaskRes.task.isOverdue, false);

    // Create Project 1 task assigned to Alice with same dueDate '2026-12-14' (overdue in Asia/Manila!)
    const p1TaskRes = await createProjectTask(
      {
        actorUser: fx.users.leader.actor,
        projectId: p1Id,
        payload: {
          title: `${prefix} Atlas Task`,
          priority: 'medium',
          dueDate: '2026-12-14',
          assigneeUserId: fx.users.alice.userId,
        },
      },
      { dbOverride: trx, now: boundaryNow },
    );
    assert.equal(p1TaskRes.ok, true);
    assert.equal(p1TaskRes.status, 201);
    assert.equal(p1TaskRes.task.scopeType, 'project');
    assert.equal(p1TaskRes.task.projectId, p1Id);
    assert.equal(p1TaskRes.task.effectiveTimezone, 'Asia/Manila');
    assert.equal(p1TaskRes.task.isOverdue, true);

    // Create Project 2 task unassigned (inherits team UTC timezone -> not overdue)
    const p2TaskRes = await createProjectTask(
      {
        actorUser: fx.users.leader.actor,
        projectId: p2Id,
        payload: {
          title: `${prefix} Inherit TZ Task`,
          dueDate: '2026-12-14',
        },
      },
      { dbOverride: trx, now: boundaryNow },
    );
    assert.equal(p2TaskRes.ok, true);
    assert.equal(p2TaskRes.task.assignee, null);
    assert.equal(p2TaskRes.task.effectiveTimezone, 'UTC');
    assert.equal(p2TaskRes.task.isOverdue, false);

    // Explicitly exercise listTeamTasks (.where({ scope_type: 'team', team_id, project_id: null })) on real MySQL
    const teamList = await listTeamTasks(
      { actorUser: bob.actor, teamId: fx.teams.activeTeamId },
      { dbOverride: trx, now: boundaryNow },
    );
    assert.equal(teamList.ok, true);
    assert.deepEqual(
      teamList.tasks.map((t) => t.id),
      [teamTaskRes.task.id],
    );

    // Project list isolation: Bob is not in P1 (403); Alice is in P1 (sees only P1 task)
    const bobP1Denied = await listProjectTasks(
      { actorUser: bob.actor, projectId: p1Id },
      { dbOverride: trx, now: boundaryNow },
    );
    assert.equal(bobP1Denied.status, 403);
    assert.equal(bobP1Denied.code, 'FORBIDDEN');

    const aliceP1List = await listProjectTasks(
      { actorUser: fx.users.alice.actor, projectId: p1Id },
      { dbOverride: trx, now: boundaryNow },
    );
    assert.equal(aliceP1List.ok, true);
    assert.deepEqual(
      aliceP1List.tasks.map((t) => t.id),
      [p1TaskRes.task.id],
    );

    // Detail endpoint blocks Solo task ID (404) and cross-team outsider (403)
    const soloViaCollab = await getCollaborativeTaskById(
      { actorUser: fx.users.leader.actor, taskId: soloTaskId },
      { dbOverride: trx, now: boundaryNow },
    );
    assert.equal(soloViaCollab.status, 404);
    assert.equal(soloViaCollab.code, 'TASK_NOT_FOUND');

    const outsiderGet = await getCollaborativeTaskById(
      { actorUser: outsider.actor, taskId: p1TaskRes.task.id },
      { dbOverride: trx, now: boundaryNow },
    );
    assert.equal(outsiderGet.status, 403);
    assert.equal(outsiderGet.code, 'FORBIDDEN');
  });
});

test('Live MySQL (smarttask_test): Detail edits, reassignment constraint order, progress (0-99%), dependency completion block, and reopen preserving due_date', async () => {
  const prefix = buildRunPrefix('p4a_lifecycle');

  await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedPhase3AFixtures(trx, prefix);
    const bob = await seedExtraTeamUser(trx, fx, 'bob', 'Bob Member');

    const pRes = await createProject(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: { name: `${prefix} Lifecycle Project`, timezone: 'UTC' },
      },
      { dbOverride: trx },
    );
    const projectId = pRes.project.id;

    await seedProjectMembership(trx, fx, {
      projectId,
      teamMembershipId: fx.teamMembershipIds.aliceMembershipId,
      userId: fx.users.alice.userId,
      role: 'project_leader',
    });
    await seedProjectMembership(trx, fx, {
      projectId,
      teamMembershipId: bob.teamMembershipId,
      userId: bob.userId,
      role: 'project_member',
    });

    const prereqRes = await createProjectTask(
      {
        actorUser: fx.users.leader.actor,
        projectId,
        payload: { title: `${prefix} Prereq Task` },
      },
      { dbOverride: trx },
    );
    const mainRes = await createProjectTask(
      {
        actorUser: fx.users.leader.actor,
        projectId,
        payload: {
          title: `${prefix} Main Task`,
          priority: 'medium',
          dueDate: '2026-12-10',
          assigneeUserId: fx.users.alice.userId,
        },
      },
      { dbOverride: trx },
    );
    assert.equal(prereqRes.ok, true);
    assert.equal(mainRes.ok, true);
    const prereqId = prereqRes.task.id;
    const mainId = mainRes.task.id;

    // Seed prerequisite dependency: mainId depends on prereqId
    await trx('task_dependencies').insert({
      task_id: mainId,
      prerequisite_task_id: prereqId,
      created_by: fx.users.leader.userId,
    });

    // Project Leader Alice cannot edit details or directly reassign
    const plEditDenied = await updateCollaborativeTaskDetails(
      {
        actorUser: fx.users.alice.actor,
        taskId: mainId,
        payload: { title: 'Unauthorized Edit' },
      },
      { dbOverride: trx },
    );
    assert.equal(plEditDenied.status, 403);
    assert.equal(plEditDenied.code, 'TEAM_LEADER_REQUIRED');

    const plReassignDenied = await reassignCollaborativeTask(
      {
        actorUser: fx.users.alice.actor,
        taskId: mainId,
        payload: { assigneeUserId: bob.userId },
      },
      { dbOverride: trx },
    );
    assert.equal(plReassignDenied.status, 403);
    assert.equal(plReassignDenied.code, 'DIRECT_REASSIGNMENT_FORBIDDEN');

    // Team Leader edits details and reassigns Alice -> Bob
    const updated = await updateCollaborativeTaskDetails(
      {
        actorUser: fx.users.leader.actor,
        taskId: mainId,
        payload: { title: `${prefix} Main Task Updated`, priority: 'high' },
      },
      { dbOverride: trx },
    );
    assert.equal(updated.ok, true);
    assert.equal(updated.task.priority, 'high');

    const reassigned = await reassignCollaborativeTask(
      {
        actorUser: fx.users.leader.actor,
        taskId: mainId,
        payload: { assigneeUserId: bob.userId, reason: 'Handover to Bob' },
      },
      { dbOverride: trx },
    );
    assert.equal(reassigned.ok, true);
    assert.equal(reassigned.task.assignee.userId, bob.userId);

    // Verify uq_task_current_assignment history rows in MySQL
    const assignmentRows = await trx('task_assignments')
      .where({ task_id: mainId })
      .orderBy('id', 'asc');
    assert.equal(assignmentRows.length, 2);
    assert.equal(Number(assignmentRows[0].assignee_user_id), fx.users.alice.userId);
    assert.equal(Number(assignmentRows[0].is_current), 0);
    assert.ok(assignmentRows[0].unassigned_at !== null);
    assert.equal(Number(assignmentRows[0].unassigned_by), fx.users.leader.userId);
    assert.equal(Number(assignmentRows[1].assignee_user_id), bob.userId);
    assert.equal(Number(assignmentRows[1].is_current), 1);
    assert.equal(assignmentRows[1].unassigned_at, null);
    assert.equal(assignmentRows[1].assignment_reason, 'Handover to Bob');

    // Old assignee Alice (even as Project Leader) can no longer update progress on Bob's task
    const aliceProgressDenied = await updateCollaborativeTaskProgress(
      { actorUser: fx.users.alice.actor, taskId: mainId, payload: { progress: 40 } },
      { dbOverride: trx },
    );
    assert.equal(aliceProgressDenied.status, 403);
    assert.equal(aliceProgressDenied.code, 'TASK_ACTION_FORBIDDEN');

    // Progress 100 rejected; progress 75 moves task to in_progress
    assert.equal(
      (
        await updateCollaborativeTaskProgress(
          { actorUser: bob.actor, taskId: mainId, payload: { progress: 100 } },
          { dbOverride: trx },
        )
      ).status,
      422,
    );

    const pct75 = await updateCollaborativeTaskProgress(
      { actorUser: bob.actor, taskId: mainId, payload: { progress: 75 } },
      { dbOverride: trx },
    );
    assert.equal(pct75.ok, true);
    assert.equal(pct75.task.status, 'in_progress');
    assert.equal(pct75.task.progress, 75);

    // Incomplete prerequisite blocks completion (409 DEPENDENCY_BLOCKED)
    const blocked = await completeCollaborativeTask(
      { actorUser: bob.actor, taskId: mainId },
      { dbOverride: trx },
    );
    assert.equal(blocked.status, 409);
    assert.equal(blocked.code, 'DEPENDENCY_BLOCKED');

    // Complete prerequisite (unassigned -> assigneeUserIdAtCompletion null), then complete main task as Bob
    const prereqDone = await completeCollaborativeTask(
      { actorUser: fx.users.leader.actor, taskId: prereqId },
      { dbOverride: trx },
    );
    assert.equal(prereqDone.ok, true);
    assert.equal(prereqDone.task.completionHistory[0].assigneeUserIdAtCompletion, null);

    const mainDone = await completeCollaborativeTask(
      { actorUser: bob.actor, taskId: mainId },
      { dbOverride: trx },
    );
    assert.equal(mainDone.ok, true);
    assert.equal(mainDone.task.status, 'completed');
    assert.equal(mainDone.task.progress, 100);
    assert.equal(mainDone.task.completedBy, bob.userId);
    assert.equal(mainDone.task.completionHistory[0].assigneeUserIdAtCompletion, bob.userId);
    assert.equal(mainDone.task.completionHistory[0].previousProgress, 75);

    // Reopen requires valid reason + 1-99 progress, preserves due_date ('2026-12-10') and prior completion row
    assert.equal(
      (
        await reopenCollaborativeTask(
          {
            actorUser: bob.actor,
            taskId: mainId,
            payload: { progress: 50, reason: '  ' },
          },
          { dbOverride: trx },
        )
      ).status,
      422,
    );

    const reopened = await reopenCollaborativeTask(
      {
        actorUser: bob.actor,
        taskId: mainId,
        payload: { progress: 60, reason: 'QA found edge case in MySQL query' },
      },
      { dbOverride: trx },
    );
    assert.equal(reopened.ok, true);
    assert.equal(reopened.task.status, 'in_progress');
    assert.equal(reopened.task.progress, 60);
    assert.equal(reopened.task.dueDate, '2026-12-10');
    assert.equal(reopened.task.completionHistory.length, 1);
    assert.equal(reopened.task.reopenHistory.length, 1);
    assert.equal(reopened.task.reopenHistory[0].reason, 'QA found edge case in MySQL query');
  });
});

test('Live MySQL (smarttask_test): Archive cancels pending task_requests with audit history and restore enforces assignee eligibility & handover', async () => {
  const prefix = buildRunPrefix('p4a_arch_restore');

  await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedPhase3AFixtures(trx, prefix);
    const bob = await seedExtraTeamUser(trx, fx, 'bob', 'Bob Member');

    const pRes = await createProject(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: { name: `${prefix} Archive Project`, timezone: 'UTC' },
      },
      { dbOverride: trx },
    );
    const projectId = pRes.project.id;

    await seedProjectMembership(trx, fx, {
      projectId,
      teamMembershipId: fx.teamMembershipIds.aliceMembershipId,
      userId: fx.users.alice.userId,
      role: 'project_leader',
    });
    const bobPmId = await seedProjectMembership(trx, fx, {
      projectId,
      teamMembershipId: bob.teamMembershipId,
      userId: bob.userId,
      role: 'project_member',
    });

    const created = await createProjectTask(
      {
        actorUser: fx.users.leader.actor,
        projectId,
        payload: {
          title: `${prefix} Archive Target`,
          assigneeUserId: bob.userId,
        },
      },
      { dbOverride: trx },
    );
    const taskId = created.task.id;

    // Seed pending task_request referencing taskId using canonical Migration 006 constraints
    const [reqIdRaw] = await trx('task_requests').insert({
      request_type: 'deadline_priority_change',
      scope_type: 'project',
      team_id: fx.teams.activeTeamId,
      project_id: projectId,
      task_id: taskId,
      resulting_task_id: null,
      requester_id: bob.userId,
      status: 'pending',
      payload_json: JSON.stringify({ priority: 'high' }),
      requester_reason: 'Need higher priority before milestone freeze',
      resolved_at: null,
    });
    const reqId = Number(reqIdRaw);

    // Project Leader cannot archive
    assert.equal(
      (
        await archiveCollaborativeTask(
          { actorUser: fx.users.alice.actor, taskId },
          { dbOverride: trx },
        )
      ).code,
      'TEAM_LEADER_REQUIRED',
    );

    // Team Leader archives -> task archived, pending request cancelled, audit logs recorded, 0 approval_decisions
    const archived = await archiveCollaborativeTask(
      { actorUser: fx.users.leader.actor, taskId },
      { dbOverride: trx },
    );
    assert.equal(archived.ok, true);
    assert.equal(archived.task.isArchived, true);
    assert.deepEqual(archived.cancelledRequestIds, [reqId]);

    const reqAfter = await trx('task_requests').where({ id: reqId }).first();
    assert.equal(reqAfter.status, 'cancelled');
    assert.ok(reqAfter.resolved_at !== null);
    assert.equal(
      (await trx('approval_decisions').where({ task_request_id: reqId })).length,
      0,
    );

    const auditTypes = (
      await trx('task_audit_logs').where({ task_id: taskId }).orderBy('id', 'asc')
    ).map((r) => r.action_type);
    assert.ok(auditTypes.includes('request_cancelled_task_archived'));
    assert.ok(auditTypes.includes('archived'));

    // Simulate Bob losing project membership while task was archived -> restore requires handover
    await trx('project_memberships')
      .where({ id: bobPmId })
      .update({
        status: 'removed',
        removed_at: fx.now,
        removed_by: fx.users.leader.userId,
        removal_reason: 'test_removed_while_archived',
      });

    const restoreBlocked = await restoreCollaborativeTask(
      { actorUser: fx.users.leader.actor, taskId },
      { dbOverride: trx },
    );
    assert.equal(restoreBlocked.status, 409);
    assert.equal(restoreBlocked.code, 'ASSIGNEE_HANDOVER_REQUIRED');

    // Restore with eligible replacementAssigneeUserId = Alice
    const restored = await restoreCollaborativeTask(
      {
        actorUser: fx.users.leader.actor,
        taskId,
        payload: {
          replacementAssigneeUserId: fx.users.alice.userId,
          reason: 'Reassign during restore',
        },
      },
      { dbOverride: trx },
    );
    assert.equal(restored.ok, true);
    assert.equal(restored.task.isArchived, false);
    assert.equal(restored.task.archivedAt, null);
    assert.equal(restored.task.archivedBy, null);
    assert.equal(restored.task.assignee.userId, fx.users.alice.userId);
    assert.equal(restored.task.assignee.assignmentReason, 'Reassign during restore');

    const assignments = await trx('task_assignments')
      .where({ task_id: taskId })
      .orderBy('id', 'asc');
    assert.equal(assignments.length, 2);
    assert.equal(Number(assignments[0].is_current), 0);
    assert.equal(Number(assignments[1].is_current), 1);
    assert.equal(Number(assignments[1].assignee_user_id), fx.users.alice.userId);
  });
});

test('Live MySQL (smarttask_test): Archived parent rejection and complete transaction rollback leave zero persisted rows', async () => {
  const prefix = buildRunPrefix('p4a_rollback');

  const captured = await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedPhase3AFixtures(trx, prefix);

    const createdTeamTask = await createTeamTask(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: {
          title: `${prefix} Rollback Team Task`,
          assigneeUserId: fx.users.alice.userId,
        },
      },
      { dbOverride: trx },
    );
    assert.equal(createdTeamTask.ok, true);
    const taskId = createdTeamTask.task.id;

    // Complete once to also generate task_completion_events & task_audit_logs inside trx
    const completed = await completeCollaborativeTask(
      { actorUser: fx.users.alice.actor, taskId },
      { dbOverride: trx },
    );
    assert.equal(completed.ok, true);

    // Seed archived team task directly to confirm TEAM_ARCHIVED enforcement
    const [archTaskIdRaw] = await trx('tasks').insert({
      scope_type: 'team',
      solo_workspace_id: null,
      team_id: fx.teams.archivedTeamId,
      project_id: null,
      title: `${prefix} Archived Team Task`,
      description: null,
      priority: 'low',
      workflow_status: 'pending',
      progress_percent: 0,
      due_date: null,
      created_by: fx.users.leader.userId,
      source_request_id: null,
      is_archived: 0,
      archived_at: null,
      archived_by: null,
      completed_at: null,
      completed_by: null,
    });
    const archTaskId = Number(archTaskIdRaw);

    const archTeamBlocked = await updateCollaborativeTaskDetails(
      {
        actorUser: fx.users.leader.actor,
        taskId: archTaskId,
        payload: { title: 'Should Fail On Archived Team' },
      },
      { dbOverride: trx },
    );
    assert.equal(archTeamBlocked.status, 409);
    assert.equal(archTeamBlocked.code, 'TEAM_ARCHIVED');

    return {
      taskId,
      archTaskId,
      teamSlug: fx.teams.activeTeamSlug,
      leaderUsername: fx.users.leader.username,
    };
  });

  // Confirm outer transaction rolled back every fixture, task, assignment, event, and audit row
  assert.equal((await db('tasks').where({ id: captured.taskId })).length, 0);
  assert.equal((await db('tasks').where({ id: captured.archTaskId })).length, 0);
  assert.equal((await db('task_assignments').where({ task_id: captured.taskId })).length, 0);
  assert.equal((await db('task_completion_events').where({ task_id: captured.taskId })).length, 0);
  assert.equal((await db('task_audit_logs').where({ task_id: captured.taskId })).length, 0);
  assert.equal((await db('teams').where({ slug: captured.teamSlug })).length, 0);
  assert.equal((await db('users').where({ username: captured.leaderUsername })).length, 0);
});
