const {
  TEAM_ROLES,
  authFail,
  findTeamById,
  isActiveTeam,
  isActiveTeamLeader,
  isTeamOwner,
  normalizeActorContext,
  runLockedAuthorization,
} = require('./authorizationService');
const { createNotification } = require('./notificationService');
const {
  parseTeamId,
  parseUserId,
  validateChangeTeamRolePayload,
  validateLeaveTeamPayload,
  validateRemoveMemberPayload,
} = require('../validators/teamValidators');

function serializeIsoTimestamp(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function serializeMembershipSummary(row, ownerUserId) {
  return {
    id: Number(row.id),
    teamId: Number(row.team_id),
    userId: Number(row.user_id),
    teamRole: row.team_role,
    status: row.status,
    isOwner: Number(row.user_id) === Number(ownerUserId),
    isTeamLeader: row.status === 'active' && row.team_role === TEAM_ROLES.LEADER,
    joinedAt: serializeIsoTimestamp(row.joined_at),
    removedAt: serializeIsoTimestamp(row.removed_at),
    updatedAt: serializeIsoTimestamp(row.updated_at),
  };
}

/**
 * Locks steps 3–8 for departing-member Workflow B / leave cleanup strictly
 * in CANONICAL_LOCK_ORDER (`co_leader_delegations` -> `projects` ->
 * `project_memberships` -> `tasks` -> `task_assignments` -> `task_requests`).
 */
async function lockDepartureDependencies(
  trx,
  lockTracker,
  { teamId, targetMembershipId, departingUserId },
) {
  lockTracker.recordLock('co_leader_delegations');
  const activeDelegations = await trx('co_leader_delegations')
    .select('*')
    .where({
      team_membership_id: targetMembershipId,
      status: 'active',
    })
    .orderBy('id', 'asc')
    .forUpdate();

  lockTracker.recordLock('projects');
  const teamProjects = await trx('projects')
    .select('id', 'team_id', 'name', 'status')
    .where({ team_id: teamId })
    .orderBy('id', 'asc')
    .forUpdate();

  lockTracker.recordLock('project_memberships');
  const activeProjectMemberships = await trx('project_memberships')
    .select('*')
    .where({
      team_id: teamId,
      status: 'active',
    })
    .orderBy('id', 'asc')
    .forUpdate();

  lockTracker.recordLock('tasks');
  const openTeamTasks = await trx('tasks')
    .select(
      'id',
      'scope_type',
      'team_id',
      'project_id',
      'title',
      'workflow_status',
      'is_archived',
    )
    .where({
      team_id: teamId,
      is_archived: 0,
    })
    .whereNot('workflow_status', 'completed')
    .orderBy('id', 'asc')
    .forUpdate();

  const openTaskIds = openTeamTasks
    .filter((t) => t.scope_type === 'team' || t.scope_type === 'project')
    .map((t) => Number(t.id));

  lockTracker.recordLock('task_assignments');
  let currentAssignments = [];
  if (openTaskIds.length > 0) {
    currentAssignments = await trx('task_assignments')
      .select('*')
      .where({ is_current: 1 })
      .whereIn('task_id', openTaskIds)
      .orderBy('id', 'asc')
      .forUpdate();
  }

  lockTracker.recordLock('task_requests');
  const pendingRequesterRequests = await trx('task_requests')
    .select('*')
    .where({
      team_id: teamId,
      requester_id: departingUserId,
      status: 'pending',
    })
    .orderBy('id', 'asc')
    .forUpdate();

  return {
    activeDelegations,
    teamProjects,
    activeProjectMemberships,
    openTeamTasks,
    currentAssignments,
    pendingRequesterRequests,
  };
}

function collectDepartingWork({
  departingUserId,
  teamProjects,
  activeProjectMemberships,
  openTeamTasks,
  currentAssignments,
}) {
  const projectById = new Map(teamProjects.map((p) => [Number(p.id), p]));
  const departingProjectMemberships = activeProjectMemberships.filter(
    (pm) => Number(pm.user_id) === departingUserId,
  );

  const affectedActiveLedProjects = departingProjectMemberships
    .filter((pm) => {
      const proj = projectById.get(Number(pm.project_id));
      return (
        proj &&
        proj.status === 'active' &&
        pm.project_role === 'project_leader'
      );
    })
    .map((pm) => ({
      project: projectById.get(Number(pm.project_id)),
      leaderMembership: pm,
    }));

  const currentAssignmentByTaskId = new Map(
    currentAssignments.map((a) => [Number(a.task_id), a]),
  );

  const tasksRequiringHandover = [];
  for (const task of openTeamTasks) {
    if (task.scope_type !== 'team' && task.scope_type !== 'project') {
      continue;
    }
    const currentAssignment = currentAssignmentByTaskId.get(Number(task.id));
    if (
      currentAssignment &&
      Number(currentAssignment.assignee_user_id) === departingUserId
    ) {
      tasksRequiringHandover.push({
        task,
        currentAssignment,
      });
    }
  }

  return {
    projectById,
    departingProjectMemberships,
    affectedActiveLedProjects,
    tasksRequiringHandover,
  };
}

function validateHandoverMappings({
  departingUserId,
  activeTeamMembershipByUserId,
  activeProjectMemberships,
  affectedActiveLedProjects,
  tasksRequiringHandover,
  projectLeaderReplacements,
  taskHandovers,
}) {
  const activeProjectMemberLookup = new Set(
    activeProjectMemberships.map(
      (pm) => `${Number(pm.project_id)}:${Number(pm.user_id)}`,
    ),
  );
  const projectMembershipByKey = new Map(
    activeProjectMemberships.map((pm) => [
      `${Number(pm.project_id)}:${Number(pm.user_id)}`,
      pm,
    ]),
  );

  const affectedProjectIds = new Set(
    affectedActiveLedProjects.map((item) => Number(item.project.id)),
  );
  for (const providedProjectId of projectLeaderReplacements.keys()) {
    if (!affectedProjectIds.has(providedProjectId)) {
      return authFail(
        422,
        'VALIDATION_ERROR',
        `Unexpected project replacement mapping for project ${providedProjectId}.`,
      );
    }
  }

  const resolvedProjectTransfers = [];
  for (const { project, leaderMembership } of affectedActiveLedProjects) {
    const projectId = Number(project.id);
    if (!projectLeaderReplacements.has(projectId)) {
      return authFail(
        409,
        'PROJECT_LEADER_REPLACEMENT_REQUIRED',
        `An eligible active project member replacement is required for active led project "${project.name}".`,
      );
    }

    const replacementUserId = projectLeaderReplacements.get(projectId);
    if (
      replacementUserId === departingUserId ||
      !activeTeamMembershipByUserId.has(replacementUserId)
    ) {
      return authFail(
        409,
        'INELIGIBLE_PROJECT_LEADER_REPLACEMENT',
        `Replacement leader for project "${project.name}" must be a different active member of this team.`,
      );
    }

    const replacementProjectMembership = projectMembershipByKey.get(
      `${projectId}:${replacementUserId}`,
    );
    if (!replacementProjectMembership) {
      return authFail(
        409,
        'INELIGIBLE_PROJECT_LEADER_REPLACEMENT',
        `Replacement leader for project "${project.name}" must already hold an active membership in that project.`,
      );
    }

    resolvedProjectTransfers.push({
      project,
      departingLeaderMembership: leaderMembership,
      replacementProjectMembership,
    });
  }

  const affectedTaskIds = new Set(
    tasksRequiringHandover.map((item) => Number(item.task.id)),
  );
  for (const providedTaskId of taskHandovers.keys()) {
    if (!affectedTaskIds.has(providedTaskId)) {
      return authFail(
        422,
        'VALIDATION_ERROR',
        `Unexpected task handover mapping for task ${providedTaskId}.`,
      );
    }
  }

  const resolvedTaskHandovers = [];
  for (const { task, currentAssignment } of tasksRequiringHandover) {
    const taskId = Number(task.id);
    if (!taskHandovers.has(taskId)) {
      return authFail(
        409,
        'TASK_HANDOVER_REQUIRED',
        `An eligible replacement assignee is required for task "${task.title}".`,
      );
    }

    const replacementUserId = taskHandovers.get(taskId);
    if (
      replacementUserId === departingUserId ||
      !activeTeamMembershipByUserId.has(replacementUserId)
    ) {
      return authFail(
        409,
        'INELIGIBLE_TASK_REPLACEMENT',
        `Replacement assignee for task "${task.title}" must be a different active member of this team.`,
      );
    }

    if (
      task.scope_type === 'project' &&
      !activeProjectMemberLookup.has(`${Number(task.project_id)}:${replacementUserId}`)
    ) {
      return authFail(
        409,
        'INELIGIBLE_TASK_REPLACEMENT',
        `Replacement assignee for project task "${task.title}" must hold active membership in that project.`,
      );
    }

    resolvedTaskHandovers.push({
      task,
      currentAssignment,
      replacementUserId,
    });
  }

  return {
    ok: true,
    resolvedProjectTransfers,
    resolvedTaskHandovers,
  };
}

/**
 * Shared atomic cleanup for departing memberships (`removed` or `left`) after
 * all locks and validations have succeeded.
 */
async function executeDepartureMutations(
  trx,
  {
    team,
    actorUserId,
    targetMembership,
    departureStatus, // 'removed' | 'left'
    reason,
    activeDelegations,
    projectById,
    departingProjectMemberships,
    resolvedProjectTransfers,
    resolvedTaskHandovers,
    pendingRequesterRequests,
    activeTeamMemberships,
  },
) {
  const departingUserId = Number(targetMembership.user_id);
  const cleanupReason =
    departureStatus === 'removed' ? 'team_membership_removed' : 'team_membership_left';
  const requestCancelActionType =
    departureStatus === 'removed'
      ? 'request_cancelled_member_removed'
      : 'request_cancelled_member_left';

  // 1. Hand over active unarchived incomplete collaborative tasks (old is_current=0 before new is_current=1)
  const reassignedTaskIds = [];
  for (const { task, currentAssignment, replacementUserId } of resolvedTaskHandovers) {
    await trx('task_assignments')
      .where({
        id: currentAssignment.id,
        task_id: task.id,
        is_current: 1,
      })
      .update({
        is_current: 0,
        unassigned_at: trx.fn.now(3),
        unassigned_by: actorUserId,
      });

    await trx('task_assignments').insert({
      task_id: task.id,
      task_scope_type: task.scope_type,
      assignee_user_id: replacementUserId,
      assigned_by: actorUserId,
      is_current: 1,
      assignment_reason: 'member_removal_handover',
      unassigned_at: null,
      unassigned_by: null,
    });

    await trx('task_audit_logs').insert({
      task_id: task.id,
      task_request_id: null,
      actor_user_id: actorUserId,
      action_type: 'reassigned',
      before_json: JSON.stringify({
        assignee_user_id: departingUserId,
        is_current: 1,
      }),
      after_json: JSON.stringify({
        assignee_user_id: replacementUserId,
        assignment_reason: 'member_removal_handover',
      }),
    });

    await createNotification(trx, {
      recipientUserId: replacementUserId,
      actorUserId,
      notificationType: 'task_reassigned',
      entityType: 'task',
      entityId: task.id,
      idempotencyKey: `task_handover:${task.id}:${targetMembership.id}:${replacementUserId}`,
      title: `Task assigned to you: ${task.title}`,
      body: `Task "${task.title}" in ${team.name} was handed over to you.`,
    });

    reassignedTaskIds.push(Number(task.id));
  }

  // 2. Revoke all active Co-Leader delegation episodes for the departing member
  const revokedDelegationIds = [];
  for (const delegation of activeDelegations) {
    await trx('co_leader_delegations')
      .where({ id: delegation.id, status: 'active' })
      .update({
        status: 'revoked',
        revoked_by: actorUserId,
        revoked_at: trx.fn.now(3),
        revoke_reason: cleanupReason,
      });

    await trx('co_leader_delegation_events').insert({
      co_leader_delegation_id: delegation.id,
      team_membership_id: targetMembership.id,
      team_id: team.id,
      user_id: departingUserId,
      category: delegation.category,
      event_type: 'revoked',
      actor_user_id: actorUserId,
      reason: cleanupReason,
    });

    revokedDelegationIds.push(Number(delegation.id));
  }

  // 3. Remove departing member's active project memberships FIRST (releases uq_pm_active_leader)
  // Includes both active projects and archived projects cleanly.
  for (const pm of departingProjectMemberships) {
    const project = projectById.get(Number(pm.project_id));
    await trx('project_memberships')
      .where({ id: pm.id, status: 'active' })
      .update({
        status: 'removed',
        removed_at: trx.fn.now(3),
        removed_by: actorUserId,
        removal_reason: cleanupReason,
      });

    await trx('project_membership_events').insert({
      project_membership_id: pm.id,
      project_id: pm.project_id,
      team_id: team.id,
      user_id: departingUserId,
      event_type: 'removed',
      previous_role: pm.project_role,
      new_role: null,
      previous_status: 'active',
      new_status: 'removed',
      actor_user_id: actorUserId,
      reason: project?.status === 'archived' ? `${cleanupReason}_archived_project` : cleanupReason,
    });
  }

  // 4. Promote replacement Project Leaders for active led projects (after uq_pm_active_leader freed)
  const replacedProjectLeaderProjectIds = [];
  for (const { project, replacementProjectMembership } of resolvedProjectTransfers) {
    const priorRole = replacementProjectMembership.project_role;
    await trx('project_memberships')
      .where({ id: replacementProjectMembership.id, status: 'active' })
      .update({
        project_role: 'project_leader',
      });

    if (priorRole !== 'project_leader') {
      await trx('project_membership_events').insert({
        project_membership_id: replacementProjectMembership.id,
        project_id: project.id,
        team_id: team.id,
        user_id: replacementProjectMembership.user_id,
        event_type: 'role_changed',
        previous_role: priorRole,
        new_role: 'project_leader',
        previous_status: 'active',
        new_status: 'active',
        actor_user_id: actorUserId,
        reason: cleanupReason,
      });
    }

    await createNotification(trx, {
      recipientUserId: replacementProjectMembership.user_id,
      actorUserId,
      notificationType: 'project_leader_assigned',
      entityType: 'project',
      entityId: project.id,
      idempotencyKey: `project_leader_handover:${project.id}:${targetMembership.id}:${replacementProjectMembership.user_id}`,
      title: `Appointed Project Leader: ${project.name}`,
      body: `You are now the active Project Leader for ${project.name} in ${team.name}.`,
    });

    replacedProjectLeaderProjectIds.push(Number(project.id));
  }

  // 5. Cancel departing user's own pending task_requests in this team (no approval_decisions row)
  const cancelledRequestIds = [];
  for (const req of pendingRequesterRequests) {
    await trx('task_requests')
      .where({ id: req.id, status: 'pending' })
      .update({
        status: 'cancelled',
        resolved_at: trx.fn.now(3),
      });

    await trx('task_audit_logs').insert({
      task_id: req.task_id ?? null,
      task_request_id: req.id,
      actor_user_id: actorUserId,
      action_type: requestCancelActionType,
      before_json: JSON.stringify({
        status: 'pending',
        requester_id: Number(req.requester_id),
      }),
      after_json: JSON.stringify({
        status: 'cancelled',
        reason: cleanupReason,
      }),
    });

    cancelledRequestIds.push(Number(req.id));
  }

  // 6. Finally transition team_memberships to 'removed' or 'left' + membership event + notifications
  await trx('team_memberships')
    .where({
      id: targetMembership.id,
      team_id: team.id,
      status: 'active',
    })
    .update({
      status: departureStatus,
      removed_at: trx.fn.now(3),
      removed_by: actorUserId,
      removal_reason: reason,
      updated_at: trx.fn.now(3),
    });

  await trx('team_membership_events').insert({
    team_membership_id: targetMembership.id,
    team_id: team.id,
    user_id: departingUserId,
    event_type: departureStatus,
    previous_role: targetMembership.team_role,
    new_role: null,
    previous_status: 'active',
    new_status: departureStatus,
    actor_user_id: actorUserId,
    reason,
  });

  if (departureStatus === 'removed') {
    await createNotification(trx, {
      recipientUserId: departingUserId,
      actorUserId,
      notificationType: 'team_membership_removed',
      entityType: 'team',
      entityId: team.id,
      idempotencyKey: `team_removed:${team.id}:${targetMembership.id}`,
      title: `Removed from ${team.name}`,
      body: `You were removed from ${team.name}.`,
    });
  } else {
    const remainingLeaders = activeTeamMemberships.filter(
      (m) =>
        Number(m.user_id) !== departingUserId &&
        m.team_role === TEAM_ROLES.LEADER,
    );
    for (const leader of remainingLeaders) {
      await createNotification(trx, {
        recipientUserId: leader.user_id,
        actorUserId: departingUserId,
        notificationType: 'team_member_left',
        entityType: 'team',
        entityId: team.id,
        idempotencyKey: `team_left:${team.id}:${targetMembership.id}:${leader.user_id}`,
        title: `Member left ${team.name}`,
        body: `A team member has voluntarily left ${team.name}.`,
      });
    }
  }

  return {
    reassignedTaskIds,
    replacedProjectLeaderProjectIds,
    revokedDelegationIds,
    removedProjectMembershipIds: departingProjectMemberships.map((pm) =>
      Number(pm.id),
    ),
    cancelledRequestIds,
  };
}

/**
 * Promotes/demotes an active team member's role (`team_leader` <-> `team_member`).
 * - Requires active `team_leader` authorization (Team Owner without `team_leader` is denied).
 * - Protects the Team Owner (`teams.owner_user_id`) from role changes/demotion here;
 *   ownership changes occur only via dedicated ownership transfer workflows.
 * - Prevents demoting the last active `team_leader`.
 * - Revokes any active `workload_redistribution` Co-Leader delegation when promoting to `team_leader`.
 */
async function changeTeamMemberRole(
  { actorUser, teamId, targetUserId, payload },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const teamIdCheck = parseTeamId(teamId);
  if (!teamIdCheck.ok) {
    return teamIdCheck;
  }

  const targetIdCheck = parseUserId(targetUserId);
  if (!targetIdCheck.ok) {
    return targetIdCheck;
  }

  const payloadCheck = validateChangeTeamRolePayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }

  const { teamRole: nextRole, reason } = payloadCheck.value;

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const team = await findTeamById(trx, teamIdCheck.value, {
        lock: true,
        lockTracker,
      });
      if (!team) {
        return authFail(404, 'TEAM_NOT_FOUND', 'Team was not found.');
      }

      lockTracker.recordLock('team_memberships');
      const activeMemberships = await trx('team_memberships')
        .select('*')
        .where({ team_id: team.id, status: 'active' })
        .orderBy('id', 'asc')
        .forUpdate();

      const actorMembership = activeMemberships.find(
        (m) => Number(m.user_id) === actorCheck.userId,
      );
      if (!actorMembership) {
        return authFail(403, 'FORBIDDEN', 'Active team membership is required.');
      }
      if (!isActiveTeamLeader(actorMembership, team.id)) {
        return authFail(
          403,
          'TEAM_LEADER_REQUIRED',
          'Active Team Leader membership is required.',
        );
      }

      if (!isActiveTeam(team)) {
        return authFail(409, 'TEAM_ARCHIVED', 'This team is archived and read-only.');
      }

      const targetMembership = activeMemberships.find(
        (m) => Number(m.user_id) === targetIdCheck.value,
      );
      if (!targetMembership) {
        return authFail(
          404,
          'TARGET_MEMBER_NOT_FOUND',
          'Target user is not an active member of this team.',
        );
      }

      if (isTeamOwner(team, targetIdCheck.value)) {
        return authFail(
          409,
          'TEAM_OWNER_ROLE_PROTECTED',
          'The Team Owner membership role cannot be changed through member role management.',
        );
      }

      if (targetMembership.team_role === nextRole) {
        return {
          ok: true,
          status: 200,
          teamId: Number(team.id),
          changed: false,
          revokedDelegationIds: [],
          membership: serializeMembershipSummary(
            targetMembership,
            team.owner_user_id,
          ),
        };
      }

      if (
        targetMembership.team_role === TEAM_ROLES.LEADER &&
        nextRole === TEAM_ROLES.MEMBER
      ) {
        const activeLeaderCount = activeMemberships.filter(
          (m) => m.team_role === TEAM_ROLES.LEADER,
        ).length;
        if (activeLeaderCount <= 1) {
          return authFail(
            409,
            'LAST_TEAM_LEADER',
            'Cannot demote the last active Team Leader in the team.',
          );
        }
      }

      const revokedDelegationIds = [];
      if (nextRole === TEAM_ROLES.LEADER) {
        lockTracker.recordLock('co_leader_delegations');
        const activeDelegations = await trx('co_leader_delegations')
          .select('*')
          .where({
            team_membership_id: targetMembership.id,
            status: 'active',
          })
          .orderBy('id', 'asc')
          .forUpdate();

        for (const delegation of activeDelegations) {
          await trx('co_leader_delegations')
            .where({ id: delegation.id, status: 'active' })
            .update({
              status: 'revoked',
              revoked_by: actorCheck.userId,
              revoked_at: trx.fn.now(3),
              revoke_reason: 'promoted_to_team_leader',
            });

          await trx('co_leader_delegation_events').insert({
            co_leader_delegation_id: delegation.id,
            team_membership_id: targetMembership.id,
            team_id: team.id,
            user_id: targetIdCheck.value,
            category: delegation.category,
            event_type: 'revoked',
            actor_user_id: actorCheck.userId,
            reason: 'promoted_to_team_leader',
          });

          revokedDelegationIds.push(Number(delegation.id));
        }
      }

      await trx('team_memberships')
        .where({
          id: targetMembership.id,
          team_id: team.id,
          status: 'active',
        })
        .update({
          team_role: nextRole,
          updated_at: trx.fn.now(3),
        });

      await trx('team_membership_events').insert({
        team_membership_id: targetMembership.id,
        team_id: team.id,
        user_id: targetIdCheck.value,
        event_type: 'role_changed',
        previous_role: targetMembership.team_role,
        new_role: nextRole,
        previous_status: 'active',
        new_status: 'active',
        actor_user_id: actorCheck.userId,
        reason,
      });

      await createNotification(trx, {
        recipientUserId: targetIdCheck.value,
        actorUserId: actorCheck.userId,
        notificationType: 'team_role_changed',
        entityType: 'team',
        entityId: team.id,
        idempotencyKey: `team_role_changed:${team.id}:${targetMembership.id}:${targetMembership.team_role}->${nextRole}`,
        title: `Team role updated in ${team.name}`,
        body: `Your role in ${team.name} was updated to ${nextRole === TEAM_ROLES.LEADER ? 'Team Leader' : 'Team Member'}.`,
      });

      const updatedMembership = await trx('team_memberships')
        .select('*')
        .where({ id: targetMembership.id })
        .first();

      return {
        ok: true,
        status: 200,
        teamId: Number(team.id),
        changed: true,
        revokedDelegationIds,
        membership: serializeMembershipSummary(
          updatedMembership,
          team.owner_user_id,
        ),
      };
    },
    { dbOverride },
  );
}

/**
 * Removes an active member from a team via canonical Workflow B inside one
 * Repeatable Read transaction. Requires active `team_leader` authorization.
 */
async function removeTeamMember(
  { actorUser, teamId, targetUserId, payload },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const teamIdCheck = parseTeamId(teamId);
  if (!teamIdCheck.ok) {
    return teamIdCheck;
  }

  const targetIdCheck = parseUserId(targetUserId);
  if (!targetIdCheck.ok) {
    return targetIdCheck;
  }

  const payloadCheck = validateRemoveMemberPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }

  const { reason, projectLeaderReplacements, taskHandovers } = payloadCheck.value;
  const departingUserId = targetIdCheck.value;

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const team = await findTeamById(trx, teamIdCheck.value, {
        lock: true,
        lockTracker,
      });
      if (!team) {
        return authFail(404, 'TEAM_NOT_FOUND', 'Team was not found.');
      }

      lockTracker.recordLock('team_memberships');
      const activeMemberships = await trx('team_memberships')
        .select('*')
        .where({ team_id: team.id, status: 'active' })
        .orderBy('id', 'asc')
        .forUpdate();

      const actorMembership = activeMemberships.find(
        (m) => Number(m.user_id) === actorCheck.userId,
      );
      if (!actorMembership) {
        return authFail(403, 'FORBIDDEN', 'Active team membership is required.');
      }
      if (!isActiveTeamLeader(actorMembership, team.id)) {
        return authFail(
          403,
          'TEAM_LEADER_REQUIRED',
          'Active Team Leader membership is required.',
        );
      }

      if (!isActiveTeam(team)) {
        return authFail(409, 'TEAM_ARCHIVED', 'This team is archived and read-only.');
      }

      if (departingUserId === actorCheck.userId) {
        return authFail(
          409,
          'SELF_REMOVAL_USE_LEAVE',
          'Use the voluntary leave endpoint to leave a team yourself.',
        );
      }

      const targetMembership = activeMemberships.find(
        (m) => Number(m.user_id) === departingUserId,
      );
      if (!targetMembership) {
        return authFail(
          404,
          'TARGET_MEMBER_NOT_FOUND',
          'Target user is not an active member of this team.',
        );
      }

      if (isTeamOwner(team, departingUserId)) {
        return authFail(
          409,
          'TEAM_OWNER_CANNOT_BE_REMOVED',
          'The Team Owner cannot be removed without transferring team ownership first.',
        );
      }

      if (targetMembership.team_role === TEAM_ROLES.LEADER) {
        const activeLeaderCount = activeMemberships.filter(
          (m) => m.team_role === TEAM_ROLES.LEADER,
        ).length;
        if (activeLeaderCount <= 1) {
          return authFail(
            409,
            'LAST_TEAM_LEADER',
            'Cannot remove the last active Team Leader without promoting a replacement first.',
          );
        }
      }

      const lockedDeps = await lockDepartureDependencies(trx, lockTracker, {
        teamId: team.id,
        targetMembershipId: targetMembership.id,
        departingUserId,
      });

      const work = collectDepartingWork({
        departingUserId,
        teamProjects: lockedDeps.teamProjects,
        activeProjectMemberships: lockedDeps.activeProjectMemberships,
        openTeamTasks: lockedDeps.openTeamTasks,
        currentAssignments: lockedDeps.currentAssignments,
      });

      const activeTeamMembershipByUserId = new Map(
        activeMemberships.map((m) => [Number(m.user_id), m]),
      );

      const validation = validateHandoverMappings({
        departingUserId,
        activeTeamMembershipByUserId,
        activeProjectMemberships: lockedDeps.activeProjectMemberships,
        affectedActiveLedProjects: work.affectedActiveLedProjects,
        tasksRequiringHandover: work.tasksRequiringHandover,
        projectLeaderReplacements,
        taskHandovers,
      });
      if (!validation.ok) {
        return validation;
      }

      const summary = await executeDepartureMutations(trx, {
        team,
        actorUserId: actorCheck.userId,
        targetMembership,
        departureStatus: 'removed',
        reason,
        activeDelegations: lockedDeps.activeDelegations,
        projectById: work.projectById,
        departingProjectMemberships: work.departingProjectMemberships,
        resolvedProjectTransfers: validation.resolvedProjectTransfers,
        resolvedTaskHandovers: validation.resolvedTaskHandovers,
        pendingRequesterRequests: lockedDeps.pendingRequesterRequests,
        activeTeamMemberships: activeMemberships,
      });

      return {
        ok: true,
        status: 200,
        teamId: Number(team.id),
        removedUserId: departingUserId,
        ...summary,
      };
    },
    { dbOverride },
  );
}

/**
 * Allows an active non-owner member (or secondary active Team Leader) to
 * voluntarily leave a team. Rejects leaving with `409 HANDOVER_REQUIRED` if
 * any active project leadership or active unarchived incomplete task assignment
 * requires handover first.
 */
async function leaveTeam(
  { actorUser, teamId, payload },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const teamIdCheck = parseTeamId(teamId);
  if (!teamIdCheck.ok) {
    return teamIdCheck;
  }

  const payloadCheck = validateLeaveTeamPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }

  const { reason } = payloadCheck.value;
  const departingUserId = actorCheck.userId;

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const team = await findTeamById(trx, teamIdCheck.value, {
        lock: true,
        lockTracker,
      });
      if (!team) {
        return authFail(404, 'TEAM_NOT_FOUND', 'Team was not found.');
      }

      lockTracker.recordLock('team_memberships');
      const activeMemberships = await trx('team_memberships')
        .select('*')
        .where({ team_id: team.id, status: 'active' })
        .orderBy('id', 'asc')
        .forUpdate();

      const actorMembership = activeMemberships.find(
        (m) => Number(m.user_id) === departingUserId,
      );
      if (!actorMembership) {
        return authFail(403, 'FORBIDDEN', 'Active team membership is required.');
      }

      if (!isActiveTeam(team)) {
        return authFail(409, 'TEAM_ARCHIVED', 'This team is archived and read-only.');
      }

      if (isTeamOwner(team, departingUserId)) {
        return authFail(
          409,
          'TEAM_OWNER_CANNOT_LEAVE',
          'The Team Owner cannot leave the team without transferring ownership first.',
        );
      }

      if (actorMembership.team_role === TEAM_ROLES.LEADER) {
        const activeLeaderCount = activeMemberships.filter(
          (m) => m.team_role === TEAM_ROLES.LEADER,
        ).length;
        if (activeLeaderCount <= 1) {
          return authFail(
            409,
            'LAST_TEAM_LEADER',
            'Cannot leave the team while you are the last active Team Leader.',
          );
        }
      }

      const lockedDeps = await lockDepartureDependencies(trx, lockTracker, {
        teamId: team.id,
        targetMembershipId: actorMembership.id,
        departingUserId,
      });

      const work = collectDepartingWork({
        departingUserId,
        teamProjects: lockedDeps.teamProjects,
        activeProjectMemberships: lockedDeps.activeProjectMemberships,
        openTeamTasks: lockedDeps.openTeamTasks,
        currentAssignments: lockedDeps.currentAssignments,
      });

      if (
        work.affectedActiveLedProjects.length > 0 ||
        work.tasksRequiringHandover.length > 0
      ) {
        return authFail(
          409,
          'HANDOVER_REQUIRED',
          'Active project leadership and assigned incomplete tasks must be handed over by a Team Leader before you can leave.',
        );
      }

      const summary = await executeDepartureMutations(trx, {
        team,
        actorUserId: departingUserId,
        targetMembership: actorMembership,
        departureStatus: 'left',
        reason,
        activeDelegations: lockedDeps.activeDelegations,
        projectById: work.projectById,
        departingProjectMemberships: work.departingProjectMemberships,
        resolvedProjectTransfers: [],
        resolvedTaskHandovers: [],
        pendingRequesterRequests: lockedDeps.pendingRequesterRequests,
        activeTeamMemberships: activeMemberships,
      });

      return {
        ok: true,
        status: 200,
        teamId: Number(team.id),
        userId: departingUserId,
        membershipStatus: 'left',
        ...summary,
      };
    },
    { dbOverride },
  );
}

module.exports = {
  changeTeamMemberRole,
  removeTeamMember,
  leaveTeam,
};
