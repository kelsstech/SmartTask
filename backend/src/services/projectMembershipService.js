const {
  PROJECT_ROLES,
  authFail,
  evaluateProjectAccess,
  findProjectById,
  findTeamById,
  isActiveProject,
  isActiveTeam,
  isActiveTeamLeader,
  normalizeActorContext,
  runLockedAuthorization,
  runReadAuthorization,
  verifyProjectAccess,
} = require('./authorizationService');
const { createNotification } = require('./notificationService');
const {
  parseProjectId,
  parseUserId,
  validateAddProjectMemberPayload,
  validateChangeProjectRolePayload,
  validateRemoveProjectMemberPayload,
} = require('../validators/projectValidators');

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

function serializeProjectMembershipSummary(row) {
  return {
    id: Number(row.id),
    projectId: Number(row.project_id),
    teamId: Number(row.team_id),
    teamMembershipId: Number(row.team_membership_id),
    userId: Number(row.user_id),
    projectRole: row.project_role,
    status: row.status,
    isProjectLeader:
      row.status === 'active' && row.project_role === PROJECT_ROLES.LEADER,
    joinedAt: serializeIsoTimestamp(row.joined_at),
    removedAt: serializeIsoTimestamp(row.removed_at),
  };
}

function serializeProjectMemberListItem(row) {
  return {
    membershipId: Number(row.id),
    projectId: Number(row.project_id),
    teamId: Number(row.team_id),
    teamMembershipId: Number(row.team_membership_id),
    userId: Number(row.user_id),
    username: row.username,
    displayName: row.display_name,
    projectRole: row.project_role,
    status: row.status,
    isProjectLeader:
      row.status === 'active' && row.project_role === PROJECT_ROLES.LEADER,
    joinedAt: serializeIsoTimestamp(row.joined_at),
  };
}

/**
 * Resolves team_id non-lockingly, then acquires locks in strict canonical order:
 * `teams` -> `team_memberships` -> `projects` -> `project_memberships`, and
 * revalidates `project.team_id === team.id`.
 */
async function loadAndLockProjectScope(
  trx,
  lockTracker,
  projectId,
  { includeHistoricalMemberships = false } = {},
) {
  const prelimProject = await trx('projects')
    .select('id', 'team_id')
    .where({ id: projectId })
    .first();

  if (!prelimProject) {
    return authFail(404, 'PROJECT_NOT_FOUND', 'Project was not found.');
  }

  const team = await findTeamById(trx, Number(prelimProject.team_id), {
    lock: true,
    lockTracker,
  });
  if (!team) {
    return authFail(404, 'PROJECT_NOT_FOUND', 'Project was not found.');
  }

  lockTracker.recordLock('team_memberships');
  const activeTeamMemberships = await trx('team_memberships')
    .select('*')
    .where({ team_id: team.id, status: 'active' })
    .orderBy('id', 'asc')
    .forUpdate();

  const project = await findProjectById(trx, projectId, {
    lock: true,
    lockTracker,
  });
  if (!project || Number(project.team_id) !== Number(team.id)) {
    return authFail(404, 'PROJECT_NOT_FOUND', 'Project was not found.');
  }

  lockTracker.recordLock('project_memberships');
  let pmQuery = trx('project_memberships')
    .select('*')
    .where({ project_id: project.id, team_id: team.id });
  if (!includeHistoricalMemberships) {
    pmQuery = pmQuery.where({ status: 'active' });
  }
  const projectMemberships = await pmQuery.orderBy('id', 'asc').forUpdate();

  return {
    ok: true,
    team,
    project,
    activeTeamMemberships,
    projectMemberships,
  };
}

/**
 * Lists active members of an active project.
 * - Accessible to active Project Members and active parent-team Team Leaders.
 */
async function listProjectMembers(
  { actorUser, projectId },
  { dbOverride = null } = {},
) {
  return runReadAuthorization(
    async (db) => {
      const auth = await verifyProjectAccess(db, {
        actorUser,
        projectId,
        allowTeamLeader: true,
        concealUnauthorized: false,
        lock: false,
      });

      if (!auth.ok) {
        return auth;
      }

      const rows = await db('project_memberships as pm')
        .innerJoin('team_memberships as tm', 'tm.id', 'pm.team_membership_id')
        .innerJoin('users as u', 'u.id', 'pm.user_id')
        .select(
          'pm.id',
          'pm.project_id',
          'pm.team_id',
          'pm.team_membership_id',
          'pm.user_id',
          'pm.project_role',
          'pm.status',
          'pm.joined_at',
          'u.username',
          'u.display_name',
        )
        .where({
          'pm.project_id': auth.authContext.projectId,
          'pm.team_id': auth.authContext.teamId,
          'pm.status': 'active',
          'tm.status': 'active',
        })
        .orderBy('pm.project_role', 'asc')
        .orderBy('pm.joined_at', 'asc')
        .orderBy('pm.id', 'asc');

      return {
        ok: true,
        status: 200,
        teamId: auth.authContext.teamId,
        projectId: auth.authContext.projectId,
        members: rows.map(serializeProjectMemberListItem),
      };
    },
    { dbOverride },
  );
}

/**
 * Adds an active parent-team member to an active project.
 * - Project Leader may add only `project_member`.
 * - Team Leader may add `project_member` or `project_leader` (if none active).
 * - Rejects duplicate active membership (`409 ALREADY_PROJECT_MEMBER`).
 * - Preserves historical removed rows and logs `'readded'` vs `'added'`.
 */
async function addProjectMember(
  { actorUser, projectId, payload },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const projectIdCheck = parseProjectId(projectId);
  if (!projectIdCheck.ok) {
    return projectIdCheck;
  }

  const payloadCheck = validateAddProjectMemberPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }

  const { userId: targetUserId, projectRole: requestedRole, reason } =
    payloadCheck.value;

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const scope = await loadAndLockProjectScope(
        trx,
        lockTracker,
        projectIdCheck.value,
        { includeHistoricalMemberships: true },
      );
      if (!scope.ok) {
        return scope;
      }

      const { team, project, activeTeamMemberships, projectMemberships } = scope;
      const actorTeamMembership = activeTeamMemberships.find(
        (m) => Number(m.user_id) === actorCheck.userId,
      );
      const activeProjectMemberships = projectMemberships.filter(
        (m) => m.status === 'active',
      );
      const actorProjectMembership = activeProjectMemberships.find(
        (m) => Number(m.user_id) === actorCheck.userId,
      );

      const auth = evaluateProjectAccess({
        actorUser,
        team,
        project,
        teamMembership: actorTeamMembership || null,
        projectMembership: actorProjectMembership || null,
        requireRole: null,
        allowTeamLeader: true,
        concealUnauthorized: false,
      });
      if (!auth.ok) {
        return auth;
      }

      const actorIsTeamLeader = isActiveTeamLeader(actorTeamMembership, team.id);
      if (!auth.authContext.isProjectLeader && !actorIsTeamLeader) {
        return authFail(
          403,
          'PROJECT_LEADER_REQUIRED',
          'Active Project Leader authority is required.',
        );
      }

      if (requestedRole === PROJECT_ROLES.LEADER && !actorIsTeamLeader) {
        return authFail(
          403,
          'TEAM_LEADER_REQUIRED',
          'Only an active Team Leader may add a member as Project Leader.',
        );
      }

      const targetTeamMembership = activeTeamMemberships.find(
        (m) => Number(m.user_id) === targetUserId,
      );
      if (!targetTeamMembership) {
        return authFail(
          409,
          'TEAM_MEMBERSHIP_REQUIRED',
          'Target user must hold an active membership in the parent team before joining this project.',
        );
      }

      const existingActive = activeProjectMemberships.find(
        (m) => Number(m.user_id) === targetUserId,
      );
      if (existingActive) {
        return authFail(
          409,
          'ALREADY_PROJECT_MEMBER',
          'User is already an active member of this project.',
        );
      }

      if (requestedRole === PROJECT_ROLES.LEADER) {
        const currentLeader = activeProjectMemberships.find(
          (m) => m.project_role === PROJECT_ROLES.LEADER,
        );
        if (currentLeader) {
          return authFail(
            409,
            'PROJECT_LEADER_ALREADY_EXISTS',
            'Project already has an active Project Leader. Use role management to replace the leader.',
          );
        }
      }

      const removedHistory = projectMemberships.filter(
        (m) => Number(m.user_id) === targetUserId && m.status === 'removed',
      );
      const priorRemoved =
        removedHistory.length > 0
          ? removedHistory[removedHistory.length - 1]
          : null;

      const [insertedId] = await trx('project_memberships').insert({
        project_id: project.id,
        team_id: team.id,
        team_membership_id: targetTeamMembership.id,
        user_id: targetUserId,
        project_role: requestedRole,
        status: 'active',
        added_by: actorCheck.userId,
        removed_at: null,
        removed_by: null,
        removal_reason: null,
      });
      const newMembershipId = Number(insertedId);

      await trx('project_membership_events').insert({
        project_membership_id: newMembershipId,
        project_id: project.id,
        team_id: team.id,
        user_id: targetUserId,
        event_type: priorRemoved ? 'readded' : 'added',
        previous_role: priorRemoved ? priorRemoved.project_role : null,
        new_role: requestedRole,
        previous_status: priorRemoved ? 'removed' : null,
        new_status: 'active',
        actor_user_id: actorCheck.userId,
        reason,
      });

      await createNotification(trx, {
        recipientUserId: targetUserId,
        actorUserId: actorCheck.userId,
        notificationType: 'project_member_added',
        entityType: 'project',
        entityId: project.id,
        idempotencyKey: `project_member_added:${project.id}:${newMembershipId}`,
        title: `Added to project: ${project.name}`,
        body: `You were added to "${project.name}" in ${team.name} as ${requestedRole === PROJECT_ROLES.LEADER ? 'Project Leader' : 'Project Member'}.`,
      });

      const createdRow = await trx('project_memberships')
        .select('*')
        .where({ id: newMembershipId })
        .first();

      return {
        ok: true,
        status: 201,
        readded: Boolean(priorRemoved),
        membership: serializeProjectMembershipSummary(createdRow),
      };
    },
    { dbOverride },
  );
}

/**
 * Changes an active project member's role (`project_leader` <-> `project_member`).
 * - Active Team Leader only (`Project Leader` and `Team Owner` without `team_leader` denied).
 * - Promoting a new `project_leader` atomically demotes any incumbent `project_leader`
 *   FIRST to preserve `uq_pm_active_leader`.
 * - Demoting an active `project_leader` may leave the project without a leader.
 */
async function changeProjectMemberRole(
  { actorUser, projectId, targetUserId, payload },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const projectIdCheck = parseProjectId(projectId);
  if (!projectIdCheck.ok) {
    return projectIdCheck;
  }

  const targetIdCheck = parseUserId(targetUserId);
  if (!targetIdCheck.ok) {
    return targetIdCheck;
  }

  const payloadCheck = validateChangeProjectRolePayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }

  const { projectRole: nextRole, reason } = payloadCheck.value;
  const resolvedTargetUserId = targetIdCheck.value;

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const scope = await loadAndLockProjectScope(
        trx,
        lockTracker,
        projectIdCheck.value,
      );
      if (!scope.ok) {
        return scope;
      }

      const {
        team,
        project,
        activeTeamMemberships,
        projectMemberships: activeProjectMemberships,
      } = scope;

      const actorTeamMembership = activeTeamMemberships.find(
        (m) => Number(m.user_id) === actorCheck.userId,
      );
      if (!actorTeamMembership) {
        return authFail(
          403,
          'FORBIDDEN',
          'Active parent team membership is required.',
        );
      }
      if (!isActiveTeamLeader(actorTeamMembership, team.id)) {
        return authFail(
          403,
          'TEAM_LEADER_REQUIRED',
          'Active Team Leader membership is required to change project roles.',
        );
      }
      if (!isActiveTeam(team)) {
        return authFail(409, 'TEAM_ARCHIVED', 'Parent team is archived and read-only.');
      }
      if (!isActiveProject(project, team.id)) {
        return authFail(409, 'PROJECT_ARCHIVED', 'This project is archived and read-only.');
      }

      const targetMembership = activeProjectMemberships.find(
        (m) => Number(m.user_id) === resolvedTargetUserId,
      );
      if (!targetMembership) {
        return authFail(
          404,
          'TARGET_MEMBER_NOT_FOUND',
          'Target user is not an active member of this project.',
        );
      }

      if (targetMembership.project_role === nextRole) {
        return {
          ok: true,
          status: 200,
          projectId: Number(project.id),
          changed: false,
          replacedLeaderUserId: null,
          membership: serializeProjectMembershipSummary(targetMembership),
        };
      }

      let replacedLeaderUserId = null;

      if (nextRole === PROJECT_ROLES.LEADER) {
        const incumbentLeader = activeProjectMemberships.find(
          (m) =>
            m.project_role === PROJECT_ROLES.LEADER &&
            Number(m.user_id) !== resolvedTargetUserId,
        );

        if (incumbentLeader) {
          // Demote incumbent leader FIRST to keep uq_pm_active_leader satisfied
          await trx('project_memberships')
            .where({ id: incumbentLeader.id, status: 'active' })
            .update({ project_role: PROJECT_ROLES.MEMBER });

          const [demoteEventId] = await trx('project_membership_events').insert({
            project_membership_id: incumbentLeader.id,
            project_id: project.id,
            team_id: team.id,
            user_id: incumbentLeader.user_id,
            event_type: 'role_changed',
            previous_role: PROJECT_ROLES.LEADER,
            new_role: PROJECT_ROLES.MEMBER,
            previous_status: 'active',
            new_status: 'active',
            actor_user_id: actorCheck.userId,
            reason: reason || 'project_leader_replaced',
          });

          await createNotification(trx, {
            recipientUserId: incumbentLeader.user_id,
            actorUserId: actorCheck.userId,
            notificationType: 'project_role_changed',
            entityType: 'project',
            entityId: project.id,
            idempotencyKey: `project_role_changed:${project.id}:${Number(demoteEventId)}`,
            title: `Project role updated in ${project.name}`,
            body: `Your role in "${project.name}" was updated to Project Member.`,
          });

          replacedLeaderUserId = Number(incumbentLeader.user_id);
        }
      }

      await trx('project_memberships')
        .where({ id: targetMembership.id, status: 'active' })
        .update({ project_role: nextRole });

      const [targetEventId] = await trx('project_membership_events').insert({
        project_membership_id: targetMembership.id,
        project_id: project.id,
        team_id: team.id,
        user_id: resolvedTargetUserId,
        event_type: 'role_changed',
        previous_role: targetMembership.project_role,
        new_role: nextRole,
        previous_status: 'active',
        new_status: 'active',
        actor_user_id: actorCheck.userId,
        reason,
      });

      await createNotification(trx, {
        recipientUserId: resolvedTargetUserId,
        actorUserId: actorCheck.userId,
        notificationType: 'project_role_changed',
        entityType: 'project',
        entityId: project.id,
        idempotencyKey: `project_role_changed:${project.id}:${Number(targetEventId)}`,
        title: `Project role updated in ${project.name}`,
        body: `Your role in "${project.name}" was updated to ${nextRole === PROJECT_ROLES.LEADER ? 'Project Leader' : 'Project Member'}.`,
      });

      const updatedMembership = await trx('project_memberships')
        .select('*')
        .where({ id: targetMembership.id })
        .first();

      return {
        ok: true,
        status: 200,
        projectId: Number(project.id),
        changed: true,
        replacedLeaderUserId,
        membership: serializeProjectMembershipSummary(updatedMembership),
      };
    },
    { dbOverride },
  );
}

/**
 * Removes an active member from a project via canonical Workflow A inside
 * one REPEATABLE READ transaction:
 * - Active Team Leader only.
 * - Requires eligible `replacementLeaderUserId` when removing an active
 *   `project_leader` while other active project members remain.
 * - Allows removing the sole active Project Leader/member without replacement.
 * - Requires explicit `taskHandovers` for all assigned unarchived incomplete
 *   `project`-scoped tasks (target must be active in parent team and project).
 * - Cancels pending project-scoped `task_requests` submitted by the removed user
 *   with `task_audit_logs` (zero `approval_decisions` rows).
 * - Preserves parent `team_memberships`.
 */
async function removeProjectMember(
  { actorUser, projectId, targetUserId, payload },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const projectIdCheck = parseProjectId(projectId);
  if (!projectIdCheck.ok) {
    return projectIdCheck;
  }

  const targetIdCheck = parseUserId(targetUserId);
  if (!targetIdCheck.ok) {
    return targetIdCheck;
  }

  const payloadCheck = validateRemoveProjectMemberPayload(payload);
  if (!payloadCheck.ok) {
    return payloadCheck;
  }

  const { reason, replacementLeaderUserId, taskHandovers } = payloadCheck.value;
  const departingUserId = targetIdCheck.value;

  return runLockedAuthorization(
    async (trx, { lockTracker }) => {
      const scope = await loadAndLockProjectScope(
        trx,
        lockTracker,
        projectIdCheck.value,
      );
      if (!scope.ok) {
        return scope;
      }

      const {
        team,
        project,
        activeTeamMemberships,
        projectMemberships: activeProjectMemberships,
      } = scope;

      const actorTeamMembership = activeTeamMemberships.find(
        (m) => Number(m.user_id) === actorCheck.userId,
      );
      if (!actorTeamMembership) {
        return authFail(
          403,
          'FORBIDDEN',
          'Active parent team membership is required.',
        );
      }
      if (!isActiveTeamLeader(actorTeamMembership, team.id)) {
        return authFail(
          403,
          'TEAM_LEADER_REQUIRED',
          'Active Team Leader membership is required to remove project members.',
        );
      }
      if (!isActiveTeam(team)) {
        return authFail(409, 'TEAM_ARCHIVED', 'Parent team is archived and read-only.');
      }
      if (!isActiveProject(project, team.id)) {
        return authFail(409, 'PROJECT_ARCHIVED', 'This project is archived and read-only.');
      }

      const targetMembership = activeProjectMemberships.find(
        (m) => Number(m.user_id) === departingUserId,
      );
      if (!targetMembership) {
        return authFail(
          404,
          'TARGET_MEMBER_NOT_FOUND',
          'Target user is not an active member of this project.',
        );
      }

      const remainingProjectMemberships = activeProjectMemberships.filter(
        (m) => Number(m.user_id) !== departingUserId,
      );
      const activeTeamUserIds = new Set(
        activeTeamMemberships.map((m) => Number(m.user_id)),
      );
      const remainingProjectMemberByUserId = new Map(
        remainingProjectMemberships.map((m) => [Number(m.user_id), m]),
      );

      let replacementLeaderMembership = null;
      const targetIsLeader =
        targetMembership.project_role === PROJECT_ROLES.LEADER;

      if (targetIsLeader && remainingProjectMemberships.length > 0) {
        if (replacementLeaderUserId === null) {
          return authFail(
            409,
            'PROJECT_LEADER_REPLACEMENT_REQUIRED',
            'An eligible active project member replacement is required before removing the Project Leader.',
          );
        }

        if (
          replacementLeaderUserId === departingUserId ||
          !activeTeamUserIds.has(replacementLeaderUserId) ||
          !remainingProjectMemberByUserId.has(replacementLeaderUserId)
        ) {
          return authFail(
            409,
            'INELIGIBLE_PROJECT_LEADER_REPLACEMENT',
            'Replacement leader must be another active member of both the parent team and this project.',
          );
        }

        replacementLeaderMembership =
          remainingProjectMemberByUserId.get(replacementLeaderUserId);
      } else if (replacementLeaderUserId !== null) {
        return authFail(
          422,
          'VALIDATION_ERROR',
          'replacementLeaderUserId is only applicable when removing a Project Leader while other active project members remain.',
        );
      }

      // Canonical lock order: tasks -> task_assignments -> task_requests
      lockTracker.recordLock('tasks');
      const openProjectTasks = await trx('tasks')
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
          team_id: team.id,
          project_id: project.id,
          scope_type: 'project',
          is_archived: 0,
        })
        .whereNot('workflow_status', 'completed')
        .orderBy('id', 'asc')
        .forUpdate();

      const openTaskIds = openProjectTasks.map((t) => Number(t.id));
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
      const pendingProjectRequests = await trx('task_requests')
        .select('*')
        .where({
          team_id: team.id,
          project_id: project.id,
          requester_id: departingUserId,
          status: 'pending',
        })
        .orderBy('id', 'asc')
        .forUpdate();

      const currentAssignmentByTaskId = new Map(
        currentAssignments.map((a) => [Number(a.task_id), a]),
      );

      const tasksRequiringHandover = [];
      for (const task of openProjectTasks) {
        const assignment = currentAssignmentByTaskId.get(Number(task.id));
        if (
          assignment &&
          Number(assignment.assignee_user_id) === departingUserId
        ) {
          tasksRequiringHandover.push({
            task,
            currentAssignment: assignment,
          });
        }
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
            `An eligible replacement assignee is required for project task "${task.title}".`,
          );
        }

        const handoverUserId = taskHandovers.get(taskId);
        if (
          handoverUserId === departingUserId ||
          !activeTeamUserIds.has(handoverUserId) ||
          !remainingProjectMemberByUserId.has(handoverUserId)
        ) {
          return authFail(
            409,
            'INELIGIBLE_TASK_REPLACEMENT',
            `Replacement assignee for task "${task.title}" must be an active member of both the parent team and this project.`,
          );
        }

        resolvedTaskHandovers.push({
          task,
          currentAssignment,
          replacementUserId: handoverUserId,
        });
      }

      // --- Execute atomic writes only after all locks and validations succeed ---

      // 1. Hand over assigned unarchived incomplete project tasks (is_current=0 before is_current=1)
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
            unassigned_by: actorCheck.userId,
          });

        await trx('task_assignments').insert({
          task_id: task.id,
          task_scope_type: 'project',
          assignee_user_id: replacementUserId,
          assigned_by: actorCheck.userId,
          is_current: 1,
          assignment_reason: 'project_member_removal_handover',
          unassigned_at: null,
          unassigned_by: null,
        });

        await trx('task_audit_logs').insert({
          task_id: task.id,
          task_request_id: null,
          actor_user_id: actorCheck.userId,
          action_type: 'reassigned',
          before_json: JSON.stringify({
            assignee_user_id: departingUserId,
            is_current: 1,
          }),
          after_json: JSON.stringify({
            assignee_user_id: replacementUserId,
            assignment_reason: 'project_member_removal_handover',
          }),
        });

        await createNotification(trx, {
          recipientUserId: replacementUserId,
          actorUserId: actorCheck.userId,
          notificationType: 'task_reassigned',
          entityType: 'task',
          entityId: task.id,
          idempotencyKey: `project_task_handover:${task.id}:${targetMembership.id}:${replacementUserId}`,
          title: `Task assigned to you: ${task.title}`,
          body: `Task "${task.title}" in project "${project.name}" was handed over to you.`,
        });

        reassignedTaskIds.push(Number(task.id));
      }

      // 2. Cancel departing user's pending project-scoped task_requests (zero approval_decisions)
      const cancelledRequestIds = [];
      for (const reqRow of pendingProjectRequests) {
        await trx('task_requests')
          .where({ id: reqRow.id, status: 'pending' })
          .update({
            status: 'cancelled',
            resolved_at: trx.fn.now(3),
          });

        await trx('task_audit_logs').insert({
          task_id: reqRow.task_id ?? null,
          task_request_id: reqRow.id,
          actor_user_id: actorCheck.userId,
          action_type: 'request_cancelled_project_member_removed',
          before_json: JSON.stringify({
            status: 'pending',
            requester_id: Number(reqRow.requester_id),
            project_id: Number(project.id),
          }),
          after_json: JSON.stringify({
            status: 'cancelled',
            reason: 'project_membership_removed',
          }),
        });

        cancelledRequestIds.push(Number(reqRow.id));
      }

      // 3. Remove departing member's project_memberships FIRST (frees uq_pm_active_leader)
      await trx('project_memberships')
        .where({ id: targetMembership.id, status: 'active' })
        .update({
          status: 'removed',
          removed_at: trx.fn.now(3),
          removed_by: actorCheck.userId,
          removal_reason: reason,
        });

      await trx('project_membership_events').insert({
        project_membership_id: targetMembership.id,
        project_id: project.id,
        team_id: team.id,
        user_id: departingUserId,
        event_type: 'removed',
        previous_role: targetMembership.project_role,
        new_role: null,
        previous_status: 'active',
        new_status: 'removed',
        actor_user_id: actorCheck.userId,
        reason,
      });

      await createNotification(trx, {
        recipientUserId: departingUserId,
        actorUserId: actorCheck.userId,
        notificationType: 'project_membership_removed',
        entityType: 'project',
        entityId: project.id,
        idempotencyKey: `project_member_removed:${project.id}:${targetMembership.id}`,
        title: `Removed from project: ${project.name}`,
        body: `You were removed from "${project.name}" in ${team.name}.`,
      });

      // 4. Promote replacement Project Leader AFTER old leader row is 'removed'
      let promotedReplacementLeaderId = null;
      if (replacementLeaderMembership) {
        const priorRole = replacementLeaderMembership.project_role;
        await trx('project_memberships')
          .where({ id: replacementLeaderMembership.id, status: 'active' })
          .update({
            project_role: PROJECT_ROLES.LEADER,
          });

        if (priorRole !== PROJECT_ROLES.LEADER) {
          await trx('project_membership_events').insert({
            project_membership_id: replacementLeaderMembership.id,
            project_id: project.id,
            team_id: team.id,
            user_id: replacementLeaderMembership.user_id,
            event_type: 'role_changed',
            previous_role: priorRole,
            new_role: PROJECT_ROLES.LEADER,
            previous_status: 'active',
            new_status: 'active',
            actor_user_id: actorCheck.userId,
            reason: 'project_leader_handover',
          });
        }

        await createNotification(trx, {
          recipientUserId: replacementLeaderMembership.user_id,
          actorUserId: actorCheck.userId,
          notificationType: 'project_leader_assigned',
          entityType: 'project',
          entityId: project.id,
          idempotencyKey: `project_leader_handover:${project.id}:${targetMembership.id}:${replacementLeaderMembership.user_id}`,
          title: `Appointed Project Leader: ${project.name}`,
          body: `You are now the active Project Leader for "${project.name}" in ${team.name}.`,
        });

        promotedReplacementLeaderId = Number(replacementLeaderMembership.user_id);
      }

      return {
        ok: true,
        status: 200,
        teamId: Number(team.id),
        projectId: Number(project.id),
        removedUserId: departingUserId,
        replacedLeaderUserId: promotedReplacementLeaderId,
        reassignedTaskIds,
        cancelledRequestIds,
      };
    },
    { dbOverride },
  );
}

module.exports = {
  listProjectMembers,
  addProjectMember,
  changeProjectMemberRole,
  removeProjectMember,
};
