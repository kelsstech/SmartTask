/*
 * SmartTask Projects — Pure UI Preview Permissions, Membership & Assignment Selectors
 *
 * IMPORTANT: These helpers govern local UI presentation and preview state
 * validation only. Real authentication, role checks, membership enforcement,
 * and transactional task handovers MUST be enforced on the Express backend
 * and MySQL database.
 */

import {
  isTaskOverdue,
  PREVIEW_ROLES,
  REQUEST_TYPES,
  TASK_STATUSES,
} from './taskPermissions.js';

export const PROJECT_STATUSES = {
  ACTIVE: 'active',
  ARCHIVED: 'archived',
};

export const PROJECT_REQUEST_TYPES = {
  ...REQUEST_TYPES,
};

const VALID_PROJECT_REQUEST_TYPES = new Set(
  Object.values(PROJECT_REQUEST_TYPES),
);

export const REQUESTER_REASON_MIN_LENGTH = 1;
export const REQUESTER_REASON_MAX_LENGTH = 1000;

/**
 * Validates mandatory requester_reason across all four request types
 * (task_creation, deadline_priority_change, task_deletion, task_reassignment).
 * Returns a consistent validation object without mutating inputs.
 */
export function validateRequesterReason(value) {
  const trimmed = String(value ?? '').trim();
  const length = trimmed.length;

  if (length < REQUESTER_REASON_MIN_LENGTH) {
    return {
      ok: false,
      trimmed,
      length,
      error: 'A request reason is required (1–1,000 characters).',
    };
  }

  if (length > REQUESTER_REASON_MAX_LENGTH) {
    return {
      ok: false,
      trimmed,
      length,
      error: 'Request reason must be 1,000 characters or fewer.',
    };
  }

  return {
    ok: true,
    trimmed,
    length,
    error: null,
  };
}

/**
 * Returns a project's effective timezone following COALESCE(projects.timezone, teams.timezone).
 */
export function getEffectiveProjectTimezone(project, teams = []) {
  if (!project) return 'UTC';
  if (project.timezone) {
    return project.timezone;
  }
  const parentTeam = teams.find((team) => team.id === project.teamId);
  return parentTeam?.timezone || 'UTC';
}

export function getActiveTeam(teams = [], teamId) {
  if (!teamId) return null;
  const team = teams.find((item) => item.id === teamId);
  return team && team.status === 'active' ? team : null;
}

export function getActiveTeamMembership(teamMemberships = [], teamId, userId) {
  if (!teamId || !userId) return null;
  return (
    teamMemberships.find(
      (tm) =>
        tm.teamId === teamId && tm.userId === userId && tm.status === 'active',
    ) || null
  );
}

export function getActiveProjectMembership(
  projectMemberships = [],
  projectId,
  userId,
) {
  if (!projectId || !userId) return null;
  return (
    projectMemberships.find(
      (pm) =>
        pm.projectId === projectId &&
        pm.userId === userId &&
        pm.status === 'active',
    ) || null
  );
}

/**
 * Enforces the 0-or-1 active Project Leader invariant in selector checks.
 * Explicitly flags invalid states with multiple active Project Leaders.
 */
export function getProjectLeaderState(projectMemberships = [], projectId) {
  if (!projectId) {
    return { ok: true, leaderMembership: null, count: 0, error: null };
  }

  const activeLeaders = projectMemberships.filter(
    (pm) =>
      pm.projectId === projectId &&
      pm.status === 'active' &&
      pm.projectRole === 'project_leader',
  );

  if (activeLeaders.length > 1) {
    return {
      ok: false,
      leaderMembership: null,
      count: activeLeaders.length,
      error: `Project ${projectId} has ${activeLeaders.length} active Project Leaders (maximum 1 allowed).`,
    };
  }

  return {
    ok: true,
    leaderMembership: activeLeaders[0] || null,
    count: activeLeaders.length,
    error: null,
  };
}

export function getActiveCoLeaderDelegations(
  coLeaderDelegations = [],
  teamId,
  userId,
) {
  if (!teamId || !userId) return [];
  return coLeaderDelegations.filter(
    (del) =>
      del.teamId === teamId &&
      del.userId === userId &&
      del.status === 'active',
  );
}

/**
 * Resolves a compatibility persona object from selectedPersonaId plus live
 * relational preview state (teamMemberships, projectMemberships, coLeaderDelegations).
 */
export function resolvePersonaProfile(
  selectedPersonaId,
  {
    teams = [],
    teamMemberships = [],
    projectMemberships = [],
    coLeaderDelegations = [],
    projects = [],
  } = {},
) {
  const basePersona =
    PREVIEW_ROLES.find((role) => role.id === selectedPersonaId) ||
    PREVIEW_ROLES[0];

  if (basePersona.id === 'individual_user') {
    return {
      ...basePersona,
      teamRole: null,
      authorizedProjectIds: [],
      managedProjectIds: [],
      delegatedCategories: [],
    };
  }

  const activeTeamMembership = teamMemberships.find(
    (tm) => tm.userId === basePersona.userId && tm.status === 'active',
  );
  const resolvedTeamId = activeTeamMembership?.teamId || null;
  const resolvedTeam = teams.find((team) => team.id === resolvedTeamId) || null;

  const activeProjectIds = resolvedTeamId
    ? projectMemberships
        .filter(
          (pm) =>
            pm.userId === basePersona.userId &&
            pm.teamId === resolvedTeamId &&
            pm.status === 'active',
        )
        .map((pm) => pm.projectId)
    : [];

  const authorizedProjectIds =
    basePersona.id === 'team_leader' && activeTeamMembership?.teamRole === 'team_leader'
      ? projects
          .filter((project) => project.teamId === resolvedTeamId)
          .map((project) => project.id)
      : activeProjectIds;

  const managedProjectIds = resolvedTeamId
    ? projectMemberships
        .filter(
          (pm) =>
            pm.userId === basePersona.userId &&
            pm.teamId === resolvedTeamId &&
            pm.status === 'active' &&
            pm.projectRole === 'project_leader',
        )
        .map((pm) => pm.projectId)
    : [];

  const delegatedCategories =
    basePersona.id === 'co_leader' && resolvedTeamId
      ? getActiveCoLeaderDelegations(
          coLeaderDelegations,
          resolvedTeamId,
          basePersona.userId,
        ).map((del) => del.category)
      : [];

  return {
    ...basePersona,
    teamId: resolvedTeamId,
    teamName: resolvedTeam?.name || basePersona.teamName || null,
    teamRole: activeTeamMembership?.teamRole || null,
    authorizedProjectIds,
    managedProjectIds,
    delegatedCategories,
  };
}

/**
 * Project visibility selector:
 * - Individual User cannot access any project.
 * - Team Leader can view all projects in their active parent team.
 * - All other roles require BOTH active parent-team membership AND active project membership.
 */
export function canViewProject(
  project,
  persona,
  teamMemberships = [],
  projectMemberships = [],
) {
  if (!project || !persona || persona.id === 'individual_user') {
    return false;
  }

  const teamMembership = getActiveTeamMembership(
    teamMemberships,
    project.teamId,
    persona.userId,
  );
  if (!teamMembership) {
    return false;
  }

  if (
    persona.id === 'team_leader' &&
    teamMembership.teamRole === 'team_leader'
  ) {
    return true;
  }

  return Boolean(
    getActiveProjectMembership(
      projectMemberships,
      project.id,
      persona.userId,
    ),
  );
}

export function getVisibleProjects(
  projects = [],
  persona,
  teamMemberships = [],
  projectMemberships = [],
) {
  return projects.filter((project) =>
    canViewProject(project, persona, teamMemberships, projectMemberships),
  );
}

/**
 * Collaborative task visibility selector:
 * - Team Leader: all tasks in their active parent team.
 * - Project-scoped tasks: ALWAYS requires active parent-team membership AND active project membership.
 * - Team-scoped tasks (projectId === null): allowed for active team_member / co_leader in that team.
 */
export function canViewCollaborativeTask(
  task,
  persona,
  teamMemberships = [],
  projectMemberships = [],
) {
  if (!task || !persona || persona.id === 'individual_user') {
    return false;
  }

  const teamMembership = getActiveTeamMembership(
    teamMemberships,
    task.teamId,
    persona.userId,
  );
  if (!teamMembership) {
    return false;
  }

  if (
    persona.id === 'team_leader' &&
    teamMembership.teamRole === 'team_leader'
  ) {
    return true;
  }

  if (task.scopeType === 'project' || Boolean(task.projectId)) {
    if (!task.projectId) return false;
    return Boolean(
      getActiveProjectMembership(
        projectMemberships,
        task.projectId,
        persona.userId,
      ),
    );
  }

  if (task.scopeType === 'team') {
    return persona.id === 'team_member' || persona.id === 'co_leader';
  }

  return false;
}

export function getVisibleCollaborativeTasks(
  collaborativeTasks = [],
  persona,
  teamMemberships = [],
  projectMemberships = [],
) {
  return collaborativeTasks.filter((task) =>
    canViewCollaborativeTask(task, persona, teamMemberships, projectMemberships),
  );
}

/**
 * Single current assignment invariant selector.
 * Explicitly detects 0 or >1 active assignments; never silently picks [0].
 */
export function getCurrentTaskAssignment(taskAssignments = [], taskId) {
  if (!taskId) {
    return {
      ok: false,
      count: 0,
      assignment: null,
      error: 'Task ID is required to resolve current assignment.',
    };
  }

  const currentRows = taskAssignments.filter(
    (row) => row.taskId === taskId && row.isCurrent === 1,
  );

  if (currentRows.length === 0) {
    return {
      ok: false,
      count: 0,
      assignment: null,
      error: `Collaborative task ${taskId} has zero current assignments (expected exactly 1).`,
    };
  }

  if (currentRows.length > 1) {
    return {
      ok: false,
      count: currentRows.length,
      assignment: null,
      error: `Collaborative task ${taskId} has ${currentRows.length} current assignments (expected exactly 1).`,
    };
  }

  return {
    ok: true,
    count: 1,
    assignment: currentRows[0],
    error: null,
  };
}

export function validateCollaborativeTaskAssignments(
  collaborativeTasks = [],
  taskAssignments = [],
) {
  const violations = [];

  for (const task of collaborativeTasks) {
    const result = getCurrentTaskAssignment(taskAssignments, task.id);
    if (!result.ok) {
      violations.push({
        taskId: task.id,
        count: result.count,
        error: result.error,
      });
    }
  }

  return {
    ok: violations.length === 0,
    violations,
  };
}

export function canManageProjectDefinitions(
  teamId,
  persona,
  teams = [],
  teamMemberships = [],
  project = null,
) {
  if (!persona || persona.id !== 'team_leader') {
    return false;
  }
  if (!getActiveTeam(teams, teamId)) {
    return false;
  }
  const teamMembership = getActiveTeamMembership(
    teamMemberships,
    teamId,
    persona.userId,
  );
  if (!teamMembership || teamMembership.teamRole !== 'team_leader') {
    return false;
  }
  if (project !== null && project !== undefined) {
    if (
      typeof project !== 'object' ||
      !project.id ||
      project.teamId !== teamId ||
      project.status !== PROJECT_STATUSES.ACTIVE
    ) {
      return false;
    }
  }
  return true;
}

export function canManageProjectLeadership(
  project,
  persona,
  teams = [],
  teamMemberships = [],
) {
  if (!project || project.status !== PROJECT_STATUSES.ACTIVE) {
    return false;
  }
  return canManageProjectDefinitions(
    project.teamId,
    persona,
    teams,
    teamMemberships,
    project,
  );
}

/**
 * Approved Policy:
 * - Team Leader can add active parent-team members to any active team project.
 * - Project Leader can add existing active members of the same parent team
 *   only to their assigned active project.
 */
export function canAddProjectMember(
  project,
  persona,
  teams = [],
  teamMemberships = [],
  projectMemberships = [],
) {
  if (!project || !persona || project.status !== PROJECT_STATUSES.ACTIVE) {
    return false;
  }
  if (!getActiveTeam(teams, project.teamId)) {
    return false;
  }

  const teamMembership = getActiveTeamMembership(
    teamMemberships,
    project.teamId,
    persona.userId,
  );
  if (!teamMembership) {
    return false;
  }

  if (
    persona.id === 'team_leader' &&
    teamMembership.teamRole === 'team_leader'
  ) {
    return true;
  }

  if (persona.id === 'project_leader') {
    const projectMembership = getActiveProjectMembership(
      projectMemberships,
      project.id,
      persona.userId,
    );
    return (
      Boolean(projectMembership) &&
      projectMembership.projectRole === 'project_leader'
    );
  }

  return false;
}

/**
 * Approved Policy: Project member removal is a direct Team Leader action.
 */
export function canRemoveProjectMember(
  project,
  persona,
  teams = [],
  teamMemberships = [],
) {
  if (!project || project.status !== PROJECT_STATUSES.ACTIVE) {
    return false;
  }
  return canManageProjectDefinitions(
    project.teamId,
    persona,
    teams,
    teamMemberships,
    project,
  );
}

export function canCreateDirectProjectTask(
  project,
  persona,
  teams = [],
  teamMemberships = [],
) {
  if (!project || project.status !== PROJECT_STATUSES.ACTIVE) {
    return false;
  }
  return canManageProjectDefinitions(
    project.teamId,
    persona,
    teams,
    teamMemberships,
    project,
  );
}

export function canSubmitProjectTaskRequest(
  project,
  persona,
  teams = [],
  teamMemberships = [],
  projectMemberships = [],
) {
  if (
    !project ||
    !persona ||
    persona.id === 'individual_user' ||
    project.status !== PROJECT_STATUSES.ACTIVE
  ) {
    return false;
  }
  if (!getActiveTeam(teams, project.teamId)) {
    return false;
  }

  const teamMembership = getActiveTeamMembership(
    teamMemberships,
    project.teamId,
    persona.userId,
  );
  if (!teamMembership) {
    return false;
  }

  return Boolean(
    getActiveProjectMembership(projectMemberships, project.id, persona.userId),
  );
}

/**
 * Approved Policy: Direct task reassignment is exclusively Team Leader authority.
 * Co-Leader delegation and Project Leader role do not grant direct reassignment.
 */
export function canDirectReassignTask(
  task,
  project,
  persona,
  teams = [],
  teamMemberships = [],
) {
  if (!task || !persona || persona.id !== 'team_leader' || task.isArchived) {
    return false;
  }
  if (task.scopeType !== 'team' && task.scopeType !== 'project') {
    return false;
  }
  if (!getActiveTeam(teams, task.teamId)) {
    return false;
  }
  if (task.scopeType === 'project' || Boolean(task.projectId)) {
    if (
      !task.projectId ||
      !project ||
      typeof project !== 'object' ||
      project.id !== task.projectId ||
      project.teamId !== task.teamId ||
      project.status !== PROJECT_STATUSES.ACTIVE
    ) {
      return false;
    }
  }
  const teamMembership = getActiveTeamMembership(
    teamMemberships,
    task.teamId,
    persona.userId,
  );
  return Boolean(teamMembership && teamMembership.teamRole === 'team_leader');
}

/**
 * Approved Request Authority Matrix:
 * - Only status === 'pending' requests can be decided (final decisions immutable).
 * - Self-approval is prohibited across all roles.
 * - Parent team (and target project if project-scoped) must be active.
 * - Optional `collaborativeTasks` defaults to `undefined` (NOT `[]`) to avoid
 *   ambiguous empty-array vs omitted-collection behavior:
 *   - When supplied (`collaborativeTasks !== undefined`), validates array type,
 *     ensures task_creation has taskId == null, and for existing-task requests
 *     fails closed if target task is missing, archived, cross-team, or
 *     mismatches projectId/scopeType (preserving valid projectId === null team requests).
 * - Project Leader: primary approver for project-scoped task_creation,
 *   deadline_priority_change, and task_deletion in their active managed projects.
 * - Team Leader: may approve/reject/override while request remains 'pending'.
 * - Co-Leader: ONLY task_reassignment with active 'workload_redistribution' delegation
 *   (team-scoped requires active team membership; project-scoped requires active
 *    parent-team membership AND active project membership).
 */
export function canApproveProjectOrTeamRequest(
  request,
  persona,
  {
    teams = [],
    projects = [],
    teamMemberships = [],
    projectMemberships = [],
    coLeaderDelegations = [],
    collaborativeTasks,
  } = {},
) {
  if (!request || !persona || request.status !== 'pending') {
    return false;
  }
  if (!VALID_PROJECT_REQUEST_TYPES.has(request.requestType)) {
    return false;
  }
  if (request.requesterId === persona.userId) {
    return false;
  }
  if (!getActiveTeam(teams, request.teamId)) {
    return false;
  }

  if (request.scopeType === 'project' && !request.projectId) {
    return false;
  }
  if (request.scopeType === 'team' && request.projectId != null) {
    return false;
  }

  if (request.projectId) {
    const project = projects.find((item) => item.id === request.projectId);
    if (
      !project ||
      project.teamId !== request.teamId ||
      project.status !== PROJECT_STATUSES.ACTIVE
    ) {
      return false;
    }
  }

  if (collaborativeTasks !== undefined) {
    if (!Array.isArray(collaborativeTasks)) {
      return false;
    }

    if (request.requestType === PROJECT_REQUEST_TYPES.TASK_CREATION) {
      if (request.taskId != null) {
        return false;
      }
    } else {
      if (!request.taskId) {
        return false;
      }
      const targetTask = collaborativeTasks.find(
        (task) => task.id === request.taskId,
      );
      if (!targetTask || targetTask.isArchived === true) {
        return false;
      }
      if (targetTask.teamId !== request.teamId) {
        return false;
      }
      const reqProjectId = request.projectId ?? null;
      const taskProjectId = targetTask.projectId ?? null;
      if (reqProjectId !== taskProjectId) {
        return false;
      }
      if (reqProjectId === null && targetTask.scopeType !== 'team') {
        return false;
      }
      if (reqProjectId !== null && targetTask.scopeType !== 'project') {
        return false;
      }
    }
  }

  const teamMembership = getActiveTeamMembership(
    teamMemberships,
    request.teamId,
    persona.userId,
  );
  if (!teamMembership) {
    return false;
  }

  if (
    persona.id === 'team_leader' &&
    teamMembership.teamRole === 'team_leader'
  ) {
    return true;
  }

  if (persona.id === 'project_leader') {
    if (!request.projectId) {
      return false;
    }
    if (request.requestType === PROJECT_REQUEST_TYPES.TASK_REASSIGNMENT) {
      return false;
    }
    const projectMembership = getActiveProjectMembership(
      projectMemberships,
      request.projectId,
      persona.userId,
    );
    return (
      Boolean(projectMembership) &&
      projectMembership.projectRole === 'project_leader'
    );
  }

  if (persona.id === 'co_leader') {
    if (request.requestType !== PROJECT_REQUEST_TYPES.TASK_REASSIGNMENT) {
      return false;
    }
    const hasWorkloadDelegation = getActiveCoLeaderDelegations(
      coLeaderDelegations,
      request.teamId,
      persona.userId,
    ).some((del) => del.category === 'workload_redistribution');
    if (!hasWorkloadDelegation) {
      return false;
    }
    if (request.projectId) {
      return Boolean(
        getActiveProjectMembership(
          projectMemberships,
          request.projectId,
          persona.userId,
        ),
      );
    }
    return true;
  }

  return false;
}

/**
 * Eligible users to be added as new active members of an active project:
 * must be active members of the parent team not already active in the project.
 */
export function getEligibleProjectMemberCandidates(
  project,
  usersCatalog = [],
  teamMemberships = [],
  projectMemberships = [],
) {
  if (!project || project.status !== PROJECT_STATUSES.ACTIVE) {
    return [];
  }

  return usersCatalog.filter((user) => {
    const activeTeamMembership = getActiveTeamMembership(
      teamMemberships,
      project.teamId,
      user.userId,
    );
    if (!activeTeamMembership) return false;
    const existingProjectMembership = getActiveProjectMembership(
      projectMemberships,
      project.id,
      user.userId,
    );
    return !existingProjectMembership;
  });
}

/**
 * Eligible active members of the selected parent team who can be appointed as Project Leader.
 */
export function getEligibleProjectLeaderCandidates(
  teamId,
  usersCatalog = [],
  teamMemberships = [],
) {
  if (!teamId) return [];
  return usersCatalog.filter((user) =>
    Boolean(getActiveTeamMembership(teamMemberships, teamId, user.userId)),
  );
}

/**
 * Active unarchived incomplete tasks assigned to a specific member inside a project.
 * Uses taskAssignments as source of truth when provided, falling back safely to
 * projected task.assigneeId only after verifying invariant if assignments passed.
 */
export function getActiveTasksForMemberInProject(
  projectTasks = [],
  projectId,
  userId,
  taskAssignments = null,
) {
  if (!projectId || !userId) return [];

  return projectTasks.filter((task) => {
    if (
      task.projectId !== projectId ||
      task.isArchived ||
      task.status === TASK_STATUSES.COMPLETED
    ) {
      return false;
    }

    if (Array.isArray(taskAssignments)) {
      const result = getCurrentTaskAssignment(taskAssignments, task.id);
      return result.ok && result.assignment.assigneeUserId === userId;
    }

    return task.assigneeId === userId;
  });
}

/**
 * Eligible task handover replacements when removing a project member:
 * must hold active membership in BOTH the parent team and target project,
 * excluding the departing user.
 */
export function getEligibleHandoverReplacements(
  project,
  usersCatalog = [],
  teamMemberships = [],
  projectMemberships = [],
  excludingUserId,
) {
  if (!project || project.status !== PROJECT_STATUSES.ACTIVE) {
    return [];
  }

  return usersCatalog.filter((user) => {
    if (user.userId === excludingUserId) return false;
    const hasTeam = Boolean(
      getActiveTeamMembership(teamMemberships, project.teamId, user.userId),
    );
    const hasProject = Boolean(
      getActiveProjectMembership(projectMemberships, project.id, user.userId),
    );
    return hasTeam && hasProject;
  });
}

/**
 * Returns active (status === 'active') projects eligible for task creation
 * scoped for the active persona. Excludes archived and unauthorized projects.
 */
export function getEligibleActiveProjectsForTaskCreation(
  projects = [],
  persona,
  teams = [],
  teamMemberships = [],
  projectMemberships = [],
) {
  return projects.filter((project) => {
    if (project.status !== PROJECT_STATUSES.ACTIVE) return false;
    if (!getActiveTeam(teams, project.teamId)) return false;
    return canViewProject(project, persona, teamMemberships, projectMemberships);
  });
}

/**
 * Summarizes project member count, task counts, progress, and overdue count
 * using only active (non-archived) project tasks and memberships.
 */
export function getProjectMetricsSummary(
  project,
  projectTasks = [],
  projectMemberships = [],
  referenceDate,
) {
  const activeMembers = projectMemberships.filter(
    (pm) => pm.projectId === project.id && pm.status === 'active',
  );
  const activeTasks = projectTasks.filter(
    (task) => task.projectId === project.id && !task.isArchived,
  );
  const completedCount = activeTasks.filter(
    (task) => task.status === TASK_STATUSES.COMPLETED,
  ).length;
  const overdueCount = activeTasks.filter((task) =>
    isTaskOverdue(task, referenceDate),
  ).length;
  const averageProgress =
    activeTasks.length > 0
      ? Math.round(
          activeTasks.reduce((sum, task) => sum + (task.progress || 0), 0) /
            activeTasks.length,
        )
      : 0;

  return {
    memberCount: activeMembers.length,
    taskCount: activeTasks.length,
    completedCount,
    overdueCount,
    averageProgress,
  };
}
