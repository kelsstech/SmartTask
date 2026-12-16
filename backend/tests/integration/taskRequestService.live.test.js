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
const { createNotification } = require('../../src/services/notificationService');
const {
  createProjectTask,
  createTeamTask,
} = require('../../src/services/collaborativeTaskService');
const {
  approveTaskRequest,
  cancelTaskRequest,
  getTaskRequestById,
  listProjectTaskRequests,
  listTeamTaskRequests,
  rejectTaskRequest,
  submitProjectTaskRequest,
  submitTeamTaskRequest,
} = require('../../src/services/taskRequestService');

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
  { addToActiveTeam = true, teamRole = 'team_member' } = {},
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
      team_role: teamRole,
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
  {
    projectId,
    teamId = fx.teams.activeTeamId,
    teamMembershipId,
    userId,
    role = 'project_member',
  },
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

async function seedWorkloadDelegation(trx, fx, { teamMembershipId }) {
  const [delIdRaw] = await trx('co_leader_delegations').insert({
    team_membership_id: teamMembershipId,
    category: 'workload_redistribution',
    status: 'active',
    granted_by: fx.users.leader.userId,
    revoked_by: null,
    revoked_at: null,
    revoke_reason: null,
  });
  return Number(delIdRaw);
}

test('Live MySQL (smarttask_test): Task creation & deadline/priority approval, self-approval block, duplicate lock, and rollback persistence', async () => {
  const prefix = buildRunPrefix('p4a1_create_dl');

  const captured = await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedPhase3AFixtures(trx, prefix);
    const bob = await seedExtraTeamUser(trx, fx, 'bob', 'Bob Member');
    const projLead = await seedExtraTeamUser(trx, fx, 'pl', 'Project Leader');

    const projRes = await createProject(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: { name: `${prefix} Atlas`, timezone: 'Asia/Manila' },
      },
      { dbOverride: trx },
    );
    assert.equal(projRes.ok, true);
    const projectId = projRes.project.id;

    await seedProjectMembership(trx, fx, {
      projectId,
      teamMembershipId: projLead.teamMembershipId,
      userId: projLead.userId,
      role: 'project_leader',
    });
    await seedProjectMembership(trx, fx, {
      projectId,
      teamMembershipId: fx.teamMembershipIds.aliceMembershipId,
      userId: fx.users.alice.userId,
      role: 'project_member',
    });
    await seedProjectMembership(trx, fx, {
      projectId,
      teamMembershipId: bob.teamMembershipId,
      userId: bob.userId,
      role: 'project_member',
    });

    // 1. Project task_creation submission by Alice (assigned to Bob)
    const createReq1 = await submitProjectTaskRequest(
      {
        actorUser: fx.users.alice.actor,
        projectId,
        payload: {
          requestType: 'task_creation',
          requesterReason: 'Create onboarding deliverable for project launch',
          payload: {
            title: `${prefix} Launch Deliverable`,
            description: 'Initial checklist',
            priority: 'high',
            dueDate: '2026-12-28',
            assigneeUserId: bob.userId,
          },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(createReq1.ok, true);
    assert.equal(createReq1.status, 201);
    assert.equal(createReq1.request.status, 'pending');
    assert.equal(createReq1.request.resultingTaskId, null);

    // 2. task_creation is not subject to duplicate pending block
    const teamCreateReq = await submitTeamTaskRequest(
      {
        actorUser: fx.users.alice.actor,
        teamId: fx.teams.activeTeamId,
        payload: {
          requestType: 'task_creation',
          requesterReason: 'Team coordination task',
          payload: {
            title: `${prefix} Team Coordination`,
            priority: 'low',
          },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(teamCreateReq.ok, true);

    // 3. Self-approval blocked for requester (even on team request if requester is Leader)
    const leaderOwnReq = await submitTeamTaskRequest(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: {
          requestType: 'task_creation',
          requesterReason: 'Leader submitted request for self-approval check',
          payload: { title: `${prefix} Self Approval Target` },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(leaderOwnReq.ok, true);

    const selfApproveDenied = await approveTaskRequest(
      {
        actorUser: fx.users.leader.actor,
        requestId: leaderOwnReq.request.id,
        payload: {},
      },
      { dbOverride: trx },
    );
    assert.equal(selfApproveDenied.ok, false);
    assert.equal(selfApproveDenied.status, 403);
    assert.equal(selfApproveDenied.code, 'SELF_APPROVAL_FORBIDDEN');

    // 4. Project Leader approves createReq1 -> resulting_task_id + fk_tasks_source_request + assignment + decision
    const approvedCreate = await approveTaskRequest(
      {
        actorUser: projLead.actor,
        requestId: createReq1.request.id,
        payload: { decisionNotes: 'Approved by PL' },
      },
      { dbOverride: trx },
    );
    assert.equal(approvedCreate.ok, true);
    assert.equal(approvedCreate.request.status, 'approved');
    assert.ok(approvedCreate.request.resultingTaskId > 0);
    assert.equal(
      approvedCreate.request.approvalDecision.authoritySource,
      'project_leader',
    );
    assert.equal(approvedCreate.task.id, approvedCreate.request.resultingTaskId);
    assert.equal(approvedCreate.task.sourceRequestId, createReq1.request.id);
    assert.equal(approvedCreate.task.assignee.userId, bob.userId);

    const createdTaskId = approvedCreate.task.id;

    // Team Leader approves teamCreateReq -> defaults assignee to active requester (Alice)
    const approvedTeamCreate = await approveTaskRequest(
      {
        actorUser: fx.users.leader.actor,
        requestId: teamCreateReq.request.id,
        payload: {},
      },
      { dbOverride: trx },
    );
    assert.equal(approvedTeamCreate.ok, true);
    assert.equal(
      approvedTeamCreate.request.approvalDecision.authoritySource,
      'team_leader',
    );
    assert.equal(approvedTeamCreate.task.assignee.userId, fx.users.alice.userId);

    // 5. Submit deadline_priority_change (only priority changed) + verify duplicate pending lock
    const dlChangeReq = await submitProjectTaskRequest(
      {
        actorUser: bob.actor,
        projectId,
        payload: {
          requestType: 'deadline_priority_change',
          taskId: createdTaskId,
          requesterReason: 'Escalate priority only? No, downgrade to medium.',
          payload: { priority: 'medium' },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(dlChangeReq.ok, true);

    const dupDlReq = await submitProjectTaskRequest(
      {
        actorUser: fx.users.alice.actor,
        projectId,
        payload: {
          requestType: 'deadline_priority_change',
          taskId: createdTaskId,
          requesterReason: 'Competing change request',
          payload: { dueDate: '2026-12-31' },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(dupDlReq.ok, false);
    assert.equal(dupDlReq.status, 409);
    assert.equal(dupDlReq.code, 'PENDING_REQUEST_EXISTS');

    const approvedDl = await approveTaskRequest(
      {
        actorUser: projLead.actor,
        requestId: dlChangeReq.request.id,
        payload: {},
      },
      { dbOverride: trx },
    );
    assert.equal(approvedDl.ok, true);
    assert.equal(approvedDl.task.priority, 'medium');
    assert.equal(approvedDl.task.dueDate, '2026-12-28');

    // Notification idempotency verification
    const createdNotifs = await trx('notifications').where({
      entity_type: 'task_request',
      entity_id: createReq1.request.id,
    });
    assert.ok(createdNotifs.length >= 2);
    for (const n of createdNotifs) {
      assert.equal(Number(n.is_read), 0);
      assert.equal(n.read_at, null);
    }

    const dedupCheck = await createNotification(trx, {
      recipientUserId: fx.users.alice.userId,
      actorUserId: projLead.userId,
      notificationType: 'task_request_approved',
      entityType: 'task_request',
      entityId: createReq1.request.id,
      idempotencyKey: `task_request_approved:${createReq1.request.id}:${fx.users.alice.userId}`,
      title: 'Duplicate check',
      body: 'Should deduplicate against existing notification row.',
    });
    assert.equal(dedupCheck.ok, true);
    assert.equal(dedupCheck.deduplicated, true);

    return {
      requestIds: [
        createReq1.request.id,
        teamCreateReq.request.id,
        leaderOwnReq.request.id,
        dlChangeReq.request.id,
      ],
      taskIds: [createdTaskId, approvedTeamCreate.task.id],
      projectId,
      teamSlug: fx.teams.activeTeamSlug,
      leaderUsername: fx.users.leader.username,
    };
  });

  // Verify outer rollback left zero rows in smarttask_test
  assert.equal(
    (await db('task_requests').whereIn('id', captured.requestIds)).length,
    0,
  );
  assert.equal(
    (await db('approval_decisions').whereIn('task_request_id', captured.requestIds)).length,
    0,
  );
  assert.equal(
    (await db('tasks').whereIn('id', captured.taskIds)).length,
    0,
  );
  assert.equal(
    (await db('projects').where({ id: captured.projectId })).length,
    0,
  );
  assert.equal(
    (await db('teams').where({ slug: captured.teamSlug })).length,
    0,
  );
  assert.equal(
    (await db('users').where({ username: captured.leaderUsername })).length,
    0,
  );
});

test('Live MySQL (smarttask_test): Co-Leader workload_redistribution isolation, assignment continuity, rejection & resubmission, cancellation, and sibling archival cancellation', async () => {
  const prefix = buildRunPrefix('p4a1_deleg_cancel');

  const captured = await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedPhase3AFixtures(trx, prefix);
    const coLead = await seedExtraTeamUser(trx, fx, 'colead', 'Co-Leader Reyes');
    const bob = await seedExtraTeamUser(trx, fx, 'bob', 'Bob Member');
    const outsider = await seedExtraTeamUser(trx, fx, 'outsider', 'Outsider', {
      addToActiveTeam: false,
    });

    await seedWorkloadDelegation(trx, fx, {
      teamMembershipId: coLead.teamMembershipId,
    });

    const p1 = await createProject(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: { name: `${prefix} Project One`, timezone: 'UTC' },
      },
      { dbOverride: trx },
    );
    const p2 = await createProject(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: { name: `${prefix} Project Two`, timezone: 'UTC' },
      },
      { dbOverride: trx },
    );
    const p1Id = p1.project.id;
    const p2Id = p2.project.id;

    // Co-Leader is member of p1 ONLY, NOT p2
    await seedProjectMembership(trx, fx, {
      projectId: p1Id,
      teamMembershipId: fx.teamMembershipIds.aliceMembershipId,
      userId: fx.users.alice.userId,
    });
    await seedProjectMembership(trx, fx, {
      projectId: p1Id,
      teamMembershipId: coLead.teamMembershipId,
      userId: coLead.userId,
    });
    await seedProjectMembership(trx, fx, {
      projectId: p1Id,
      teamMembershipId: bob.teamMembershipId,
      userId: bob.userId,
    });
    await seedProjectMembership(trx, fx, {
      projectId: p2Id,
      teamMembershipId: fx.teamMembershipIds.aliceMembershipId,
      userId: fx.users.alice.userId,
    });
    await seedProjectMembership(trx, fx, {
      projectId: p2Id,
      teamMembershipId: fx.teamMembershipIds.ownerMembershipId,
      userId: fx.users.owner.userId,
    });

    const p1TaskRes = await createProjectTask(
      {
        actorUser: fx.users.leader.actor,
        projectId: p1Id,
        payload: {
          title: `${prefix} P1 Task`,
          assigneeUserId: fx.users.alice.userId,
        },
      },
      { dbOverride: trx },
    );
    const p2TaskRes = await createProjectTask(
      {
        actorUser: fx.users.leader.actor,
        projectId: p2Id,
        payload: {
          title: `${prefix} P2 Task`,
          assigneeUserId: fx.users.alice.userId,
        },
      },
      { dbOverride: trx },
    );
    const teamTaskRes = await createTeamTask(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: {
          title: `${prefix} Team Task`,
          assigneeUserId: fx.users.alice.userId,
        },
      },
      { dbOverride: trx },
    );
    const p1TaskId = p1TaskRes.task.id;
    const p2TaskId = p2TaskRes.task.id;
    const teamTaskId = teamTaskRes.task.id;

    // Ineligible assignee outside project p2 rejected with 409 INELIGIBLE_ASSIGNEE
    const badAssigneeReq = await submitProjectTaskRequest(
      {
        actorUser: fx.users.alice.actor,
        projectId: p2Id,
        payload: {
          requestType: 'task_reassignment',
          taskId: p2TaskId,
          requesterReason: 'Try assigning outside project',
          payload: { assigneeUserId: bob.userId },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(badAssigneeReq.ok, false);
    assert.equal(badAssigneeReq.status, 409);
    assert.equal(badAssigneeReq.code, 'INELIGIBLE_ASSIGNEE');

    // Removed/outsider members cannot submit or read requests
    assert.equal(
      (
        await submitTeamTaskRequest(
          {
            actorUser: outsider.actor,
            teamId: fx.teams.activeTeamId,
            payload: {
              requestType: 'task_creation',
              requesterReason: 'Outsider probe',
              payload: { title: 'Blocked' },
            },
          },
          { dbOverride: trx },
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await submitTeamTaskRequest(
          {
            actorUser: fx.users.removedMember.actor,
            teamId: fx.teams.activeTeamId,
            payload: {
              requestType: 'task_creation',
              requesterReason: 'Removed member probe',
              payload: { title: 'Blocked' },
            },
          },
          { dbOverride: trx },
        )
      ).status,
      403,
    );

    // 1. Submit project reassignment on p1 (Alice -> Bob) & approve as Co-Leader
    const reassignP1 = await submitProjectTaskRequest(
      {
        actorUser: fx.users.alice.actor,
        projectId: p1Id,
        payload: {
          requestType: 'task_reassignment',
          taskId: p1TaskId,
          requesterReason: 'Reassign to Bob for capacity',
          payload: { assigneeUserId: bob.userId },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(reassignP1.ok, true);

    const coLeadApproveP1 = await approveTaskRequest(
      {
        actorUser: coLead.actor,
        requestId: reassignP1.request.id,
        payload: { decisionNotes: 'Approved under workload_redistribution' },
      },
      { dbOverride: trx },
    );
    assert.equal(coLeadApproveP1.ok, true);
    assert.equal(
      coLeadApproveP1.request.approvalDecision.authoritySource,
      'co_leader_delegation',
    );
    assert.equal(coLeadApproveP1.task.assignee.userId, bob.userId);

    const p1Assignments = await trx('task_assignments')
      .where({ task_id: p1TaskId })
      .orderBy('id', 'asc');
    assert.equal(p1Assignments.length, 2);
    assert.equal(Number(p1Assignments[0].is_current), 0);
    assert.ok(p1Assignments[0].unassigned_at !== null);
    assert.equal(Number(p1Assignments[1].is_current), 1);

    // 2. Submit project reassignment on p2 -> Co-Leader denied (not member of p2)
    const reassignP2 = await submitProjectTaskRequest(
      {
        actorUser: fx.users.alice.actor,
        projectId: p2Id,
        payload: {
          requestType: 'task_reassignment',
          taskId: p2TaskId,
          requesterReason: 'Shift p2 work to owner',
          payload: { assigneeUserId: fx.users.owner.userId },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(reassignP2.ok, true);

    const coLeadDeniedP2 = await approveTaskRequest(
      {
        actorUser: coLead.actor,
        requestId: reassignP2.request.id,
        payload: {},
      },
      { dbOverride: trx },
    );
    assert.equal(coLeadDeniedP2.ok, false);
    assert.equal(coLeadDeniedP2.status, 403);

    // Team Owner without team_leader also denied (403 INSUFFICIENT_AUTHORITY)
    const ownerDenied = await rejectTaskRequest(
      {
        actorUser: fx.users.owner.actor,
        requestId: reassignP2.request.id,
        payload: {},
      },
      { dbOverride: trx },
    );
    assert.equal(ownerDenied.ok, false);
    assert.equal(ownerDenied.status, 403);
    assert.equal(ownerDenied.code, 'INSUFFICIENT_AUTHORITY');

    // 3. Rejection & resubmission + requester cancellation on teamTaskId
    const dlTeamReq1 = await submitTeamTaskRequest(
      {
        actorUser: fx.users.alice.actor,
        teamId: fx.teams.activeTeamId,
        payload: {
          requestType: 'deadline_priority_change',
          taskId: teamTaskId,
          requesterReason: 'Need extension',
          payload: { dueDate: '2026-12-30' },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(dlTeamReq1.ok, true);

    // Co-Leader cannot reject non-reassignment request
    const coLeadRejectDl = await rejectTaskRequest(
      {
        actorUser: coLead.actor,
        requestId: dlTeamReq1.request.id,
        payload: {},
      },
      { dbOverride: trx },
    );
    assert.equal(coLeadRejectDl.ok, false);
    assert.equal(coLeadRejectDl.status, 403);

    const rejected = await rejectTaskRequest(
      {
        actorUser: fx.users.leader.actor,
        requestId: dlTeamReq1.request.id,
        payload: { decisionNotes: 'Keep sprint target' },
      },
      { dbOverride: trx },
    );
    assert.equal(rejected.ok, true);
    assert.equal(rejected.request.status, 'rejected');

    // Resubmission creates a new request row
    const dlTeamReq2 = await submitTeamTaskRequest(
      {
        actorUser: fx.users.alice.actor,
        teamId: fx.teams.activeTeamId,
        payload: {
          requestType: 'deadline_priority_change',
          taskId: teamTaskId,
          requesterReason: 'Resubmitting for priority adjustment only',
          payload: { priority: 'high' },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(dlTeamReq2.ok, true);
    assert.notEqual(dlTeamReq2.request.id, dlTeamReq1.request.id);

    // Requester cancels dlTeamReq2 -> zero approval_decisions created
    const nonRequesterCancel = await cancelTaskRequest(
      {
        actorUser: fx.users.leader.actor,
        requestId: dlTeamReq2.request.id,
        payload: {},
      },
      { dbOverride: trx },
    );
    assert.equal(nonRequesterCancel.ok, false);
    assert.equal(nonRequesterCancel.status, 403);

    const cancelled = await cancelTaskRequest(
      {
        actorUser: fx.users.alice.actor,
        requestId: dlTeamReq2.request.id,
        payload: { reason: 'Handled differently' },
      },
      { dbOverride: trx },
    );
    assert.equal(cancelled.ok, true);
    assert.equal(cancelled.request.status, 'cancelled');
    assert.equal(cancelled.request.approvalDecision, null);
    assert.equal(
      (
        await trx('approval_decisions').where({
          task_request_id: dlTeamReq2.request.id,
        })
      ).length,
      0,
    );

    // 4. Task deletion approval + sibling pending request cancellation on teamTaskId
    const sibDlReq = await submitTeamTaskRequest(
      {
        actorUser: fx.users.alice.actor,
        teamId: fx.teams.activeTeamId,
        payload: {
          requestType: 'deadline_priority_change',
          taskId: teamTaskId,
          requesterReason: 'Pending change before deletion',
          payload: { dueDate: '2026-12-29' },
        },
      },
      { dbOverride: trx },
    );
    const delTeamReq = await submitTeamTaskRequest(
      {
        actorUser: fx.users.alice.actor,
        teamId: fx.teams.activeTeamId,
        payload: {
          requestType: 'task_deletion',
          taskId: teamTaskId,
          requesterReason: 'Obsolete team task',
          payload: {},
        },
      },
      { dbOverride: trx },
    );
    assert.equal(sibDlReq.ok, true);
    assert.equal(delTeamReq.ok, true);

    const approvedDel = await approveTaskRequest(
      {
        actorUser: fx.users.leader.actor,
        requestId: delTeamReq.request.id,
        payload: { decisionNotes: 'Archiving obsolete task' },
      },
      { dbOverride: trx },
    );
    assert.equal(approvedDel.ok, true);
    assert.equal(approvedDel.task.isArchived, true);
    assert.deepEqual(approvedDel.cancelledRequestIds, [sibDlReq.request.id]);
    assert.equal(
      (
        await trx('approval_decisions').where({
          task_request_id: sibDlReq.request.id,
        })
      ).length,
      0,
    );

    // Submitting new request for archived task fails with 409 TASK_ARCHIVED
    const archivedTaskReq = await submitTeamTaskRequest(
      {
        actorUser: fx.users.alice.actor,
        teamId: fx.teams.activeTeamId,
        payload: {
          requestType: 'task_reassignment',
          taskId: teamTaskId,
          requesterReason: 'Try archived task',
          payload: { assigneeUserId: bob.userId },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(archivedTaskReq.ok, false);
    assert.equal(archivedTaskReq.status, 409);
    assert.equal(archivedTaskReq.code, 'TASK_ARCHIVED');

    // Listing & detail visibility checks
    const coLeadVisible = await listTeamTaskRequests(
      {
        actorUser: coLead.actor,
        teamId: fx.teams.activeTeamId,
        query: {},
      },
      { dbOverride: trx },
    );
    assert.equal(coLeadVisible.ok, true);
    const visibleIds = coLeadVisible.requests.map((r) => r.id);
    assert.ok(visibleIds.includes(reassignP1.request.id));
    assert.ok(!visibleIds.includes(reassignP2.request.id));
    assert.ok(!visibleIds.includes(delTeamReq.request.id));

    const p1List = await listProjectTaskRequests(
      {
        actorUser: fx.users.leader.actor,
        projectId: p1Id,
        query: {},
      },
      { dbOverride: trx },
    );
    assert.equal(p1List.ok, true);
    assert.equal(p1List.requests.length, 1);

    const detailDenied = await getTaskRequestById(
      { actorUser: coLead.actor, requestId: reassignP2.request.id },
      { dbOverride: trx },
    );
    assert.equal(detailDenied.ok, false);
    assert.equal(detailDenied.status, 403);

    return {
      requestIds: [
        reassignP1.request.id,
        reassignP2.request.id,
        dlTeamReq1.request.id,
        dlTeamReq2.request.id,
        sibDlReq.request.id,
        delTeamReq.request.id,
      ],
      taskIds: [p1TaskId, p2TaskId, teamTaskId],
    };
  });

  assert.equal(
    (await db('task_requests').whereIn('id', captured.requestIds)).length,
    0,
  );
  assert.equal(
    (await db('tasks').whereIn('id', captured.taskIds)).length,
    0,
  );
});

test('Live MySQL (smarttask_test): Archived scope blocks requests and SAVEPOINT rolls back mid-transaction SQL failure atomically', async () => {
  const prefix = buildRunPrefix('p4a1_atomic');

  const captured = await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedPhase3AFixtures(trx, prefix);
    const bob = await seedExtraTeamUser(trx, fx, 'bob', 'Bob Member');

    // Archived team blocks request submission (after active membership check passes)
    const archTeamSubmit = await submitTeamTaskRequest(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.archivedTeamId,
        payload: {
          requestType: 'task_creation',
          requesterReason: 'Archived team check',
          payload: { title: `${prefix} Archived` },
        },
      },
      { dbOverride: trx },
    );
    assert.equal(archTeamSubmit.ok, false);
    assert.equal(archTeamSubmit.status, 409);
    assert.equal(archTeamSubmit.code, 'TEAM_ARCHIVED');

    // Seed an active team task assigned to Alice & a pending reassignment to Bob
    const taskRes = await createTeamTask(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: {
          title: `${prefix} Atomic Rollback Task`,
          assigneeUserId: fx.users.alice.userId,
        },
      },
      { dbOverride: trx },
    );
    const taskId = taskRes.task.id;

    const reqRes = await submitTeamTaskRequest(
      {
        actorUser: fx.users.alice.actor,
        teamId: fx.teams.activeTeamId,
        payload: {
          requestType: 'task_reassignment',
          taskId,
          requesterReason: 'Trigger SAVEPOINT rollback verification',
          payload: { assigneeUserId: bob.userId },
        },
      },
      { dbOverride: trx },
    );
    const requestId = reqRes.request.id;

    // Pre-seed conflicting approval_decisions row inside trx so step 4 inside
    // approveTaskRequest triggers real MySQL ER_DUP_ENTRY (uq_approval_task_request)
    // AFTER task_assignments & task_requests mutations have executed in the SAVEPOINT.
    await trx('approval_decisions').insert({
      task_request_id: requestId,
      decided_by: fx.users.leader.userId,
      authority_source: 'team_leader',
      decision: 'rejected',
      decision_notes: 'Simulated conflict for SAVEPOINT rollback test',
    });

    await assert.rejects(
      () =>
        approveTaskRequest(
          {
            actorUser: fx.users.leader.actor,
            requestId,
            payload: {},
          },
          { dbOverride: trx },
        ),
      (err) => err && (err.code === 'ER_DUP_ENTRY' || err.errno === 1062),
    );

    // Verify SAVEPOINT rolled back task_assignments and task_requests mutations
    const reqAfter = await trx('task_requests').where({ id: requestId }).first();
    assert.equal(reqAfter.status, 'pending');

    const currentAssignments = await trx('task_assignments').where({
      task_id: taskId,
      is_current: 1,
    });
    assert.equal(currentAssignments.length, 1);
    assert.equal(
      Number(currentAssignments[0].assignee_user_id),
      fx.users.alice.userId,
    );

    return { taskId, requestId };
  });

  assert.equal(
    (await db('task_requests').where({ id: captured.requestId })).length,
    0,
  );
  assert.equal(
    (await db('tasks').where({ id: captured.taskId })).length,
    0,
  );
});
