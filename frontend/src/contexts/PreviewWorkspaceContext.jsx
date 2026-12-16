/* eslint-disable react-refresh/only-export-components */
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useReducer,
} from 'react';
import {
  cloneInitialProjectsState,
  ILLUSTRATIVE_ADDITIONAL_PROJECT_REQUESTS,
} from '../utils/illustrativeProjectsData.js';
import {
  ILLUSTRATIVE_REQUESTS,
  ILLUSTRATIVE_SOLO_TASKS,
  ILLUSTRATIVE_TEAM_TASKS,
} from '../utils/illustrativeTasksData.js';
import {
  canAddProjectMember,
  canCreateDirectProjectTask,
  canDirectReassignTask,
  canManageProjectDefinitions,
  canManageProjectLeadership,
  canRemoveProjectMember,
  canSubmitProjectTaskRequest,
  canViewCollaborativeTask,
  getActiveProjectMembership,
  getActiveTasksForMemberInProject,
  getActiveTeam,
  getActiveTeamMembership,
  getCurrentTaskAssignment,
  getEligibleActiveProjectsForTaskCreation,
  getEligibleHandoverReplacements,
  getProjectLeaderState,
  getVisibleCollaborativeTasks,
  getVisibleProjects,
  PROJECT_STATUSES,
  resolvePersonaProfile,
  validateCollaborativeTaskAssignments,
  validateRequesterReason,
} from '../utils/projectPermissions.js';
import {
  canEditTask,
  canReopenTask,
  canUpdateTaskProgress,
  deriveStatusFromProgress,
  getTaskCreationScopes,
  PREVIEW_ROLES,
  REQUEST_TYPES,
  TASK_STATUSES,
} from '../utils/taskPermissions.js';

export const PREVIEW_ACTIONS = {
  SET_PERSONA: 'SET_PERSONA',
  RESET_PREVIEW_DATA: 'RESET_PREVIEW_DATA',
  CREATE_TASK_OR_REQUEST: 'CREATE_TASK_OR_REQUEST',
  UPDATE_TASK: 'UPDATE_TASK',
  UPDATE_TASK_PROGRESS: 'UPDATE_TASK_PROGRESS',
  REOPEN_TASK: 'REOPEN_TASK',
  REASSIGN_TASK_DIRECT: 'REASSIGN_TASK_DIRECT',
  CREATE_PROJECT: 'CREATE_PROJECT',
  UPDATE_PROJECT: 'UPDATE_PROJECT',
  ADD_PROJECT_MEMBER: 'ADD_PROJECT_MEMBER',
  APPOINT_PROJECT_LEADER: 'APPOINT_PROJECT_LEADER',
  REMOVE_PROJECT_MEMBER: 'REMOVE_PROJECT_MEMBER',
};

const VALID_PRIORITIES = new Set(['low', 'medium', 'high']);
const VALID_REQUEST_TYPES = new Set(Object.values(REQUEST_TYPES));

function cloneSoloTasksFixture() {
  return ILLUSTRATIVE_SOLO_TASKS.map((task) => ({
    ...task,
    completionHistory: (task.completionHistory || []).map((entry) => ({
      ...entry,
    })),
    reopenHistory: (task.reopenHistory || []).map((entry) => ({ ...entry })),
  }));
}

function cloneCollaborativeTasksFixture() {
  return ILLUSTRATIVE_TEAM_TASKS.map((task) => ({
    ...task,
    isArchived: Boolean(task.isArchived),
    pendingRequestTypes: [...(task.pendingRequestTypes || [])],
    completionHistory: (task.completionHistory || []).map((entry) => ({
      ...entry,
    })),
    reopenHistory: (task.reopenHistory || []).map((entry) => ({ ...entry })),
  }));
}

function cloneRequestsFixture() {
  return [...ILLUSTRATIVE_REQUESTS, ...ILLUSTRATIVE_ADDITIONAL_PROJECT_REQUESTS].map(
    (request) => ({ ...request }),
  );
}

export function createInitialPreviewWorkspaceState(
  selectedPersonaId = 'team_member',
) {
  const matchedPersona = PREVIEW_ROLES.find(
    (role) => role.id === selectedPersonaId,
  );
  const projectState = cloneInitialProjectsState();

  return {
    selectedPersonaId: matchedPersona ? matchedPersona.id : 'team_member',
    teams: projectState.teams,
    usersCatalog: projectState.usersCatalog,
    teamMemberships: projectState.teamMemberships,
    coLeaderDelegations: projectState.coLeaderDelegations,
    projects: projectState.projects,
    projectMemberships: projectState.projectMemberships,
    projectMembershipEvents: projectState.projectMembershipEvents,
    soloTasks: cloneSoloTasksFixture(),
    collaborativeTasks: cloneCollaborativeTasksFixture(),
    taskAssignments: projectState.taskAssignments,
    requests: cloneRequestsFixture(),
    taskAuditLogs: [],
    sequenceCounter: 701,
    hasLocalEdits: false,
  };
}

function resolveStatePersona(state) {
  return resolvePersonaProfile(state.selectedPersonaId, {
    teams: state.teams,
    teamMemberships: state.teamMemberships,
    projectMemberships: state.projectMemberships,
    coLeaderDelegations: state.coLeaderDelegations,
    projects: state.projects,
  });
}

function normalizePriority(priority) {
  return VALID_PRIORITIES.has(priority) ? priority : 'medium';
}

function normalizeDueDate(dueDate) {
  if (!dueDate || typeof dueDate !== 'string') return null;
  const trimmed = dueDate.trim();
  return trimmed || null;
}

const PROJECT_NAME_MIN_LENGTH = 2;
const PROJECT_NAME_MAX_LENGTH = 160;
const PROJECT_DESCRIPTION_MAX_LENGTH = 1000;
const TASK_DESCRIPTION_MAX_LENGTH = 500;

function validateTaskDescription(value) {
  const trimmed = String(value ?? '').trim();
  if (trimmed.length > TASK_DESCRIPTION_MAX_LENGTH) {
    return {
      ok: false,
      value: trimmed,
      error: 'Task description must be 500 characters or fewer.',
    };
  }
  return { ok: true, value: trimmed, error: null };
}

function validateProjectName(value) {
  const trimmed = String(value ?? '').trim();
  if (
    trimmed.length < PROJECT_NAME_MIN_LENGTH ||
    trimmed.length > PROJECT_NAME_MAX_LENGTH
  ) {
    return {
      ok: false,
      value: trimmed,
      error: 'Project name must be between 2 and 160 characters.',
    };
  }
  return { ok: true, value: trimmed, error: null };
}

function validateProjectDescription(value) {
  const raw = String(value ?? '');
  const trimmed = raw.trim();
  if (raw.length > PROJECT_DESCRIPTION_MAX_LENGTH) {
    return {
      ok: false,
      value: trimmed,
      error: 'Project description must be 1,000 characters or fewer.',
    };
  }
  return { ok: true, value: trimmed, error: null };
}

function validateProjectTimezone(value) {
  if (value === null || value === undefined) {
    return { ok: true, value: null, error: null };
  }
  if (typeof value !== 'string') {
    return {
      ok: false,
      value: null,
      error: 'Project timezone must be a valid IANA timezone identifier or null.',
    };
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return { ok: true, value: null, error: null };
  }
  try {
    Intl.DateTimeFormat(undefined, { timeZone: trimmed });
    return { ok: true, value: trimmed, error: null };
  } catch {
    return {
      ok: false,
      value: trimmed,
      error:
        'Project timezone must be a valid IANA timezone identifier (e.g., Asia/Manila, UTC).',
    };
  }
}

function buildPendingRequestTypesByTaskId(requests = []) {
  const byTaskId = {};
  for (const request of requests) {
    if (request.status !== 'pending' || !request.taskId) {
      continue;
    }
    if (!byTaskId[request.taskId]) {
      byTaskId[request.taskId] = [];
    }
    if (!byTaskId[request.taskId].includes(request.requestType)) {
      byTaskId[request.taskId].push(request.requestType);
    }
  }
  return byTaskId;
}

function getUserDisplayName(usersCatalog, userId, fallbackName = null) {
  const matched = usersCatalog.find((user) => user.userId === userId);
  return matched?.displayName || fallbackName || userId || 'Unknown User';
}

function normalizeHandoversMap(handovers) {
  const map = new Map();
  if (!handovers) return map;

  if (Array.isArray(handovers)) {
    for (const item of handovers) {
      if (item && item.taskId) {
        map.set(item.taskId, item.replacementUserId || '');
      }
    }
    return map;
  }

  if (typeof handovers === 'object') {
    for (const [taskId, replacementUserId] of Object.entries(handovers)) {
      if (taskId) {
        map.set(taskId, replacementUserId || '');
      }
    }
  }

  return map;
}

function fail(state, error) {
  return { ok: false, error, nextState: state };
}

function succeed(nextState) {
  return { ok: true, error: null, nextState };
}

function applySetPersona(state, payload) {
  const personaId =
    typeof payload === 'string' ? payload : payload?.personaId;
  const matched = PREVIEW_ROLES.find((role) => role.id === personaId);
  if (!matched) {
    return fail(state, 'Unknown preview persona ID.');
  }
  if (state.selectedPersonaId === matched.id) {
    return succeed(state);
  }
  return succeed({
    ...state,
    selectedPersonaId: matched.id,
  });
}

function applyResetPreviewData(state, payload) {
  const preservePersona = payload?.preservePersona ?? false;
  const nextPersonaId = preservePersona
    ? state.selectedPersonaId
    : 'team_member';
  return succeed(createInitialPreviewWorkspaceState(nextPersonaId));
}

function applyCreateTaskOrRequest(state, payload) {
  if (!payload || typeof payload !== 'object') {
    return fail(state, 'Task or request payload is required.');
  }

  const persona = resolveStatePersona(state);
  const nowIso = new Date().toISOString();
  const seq = state.sequenceCounter;
  const scope = payload.scope || {};
  const trimmedTitle = String(payload.title ?? '').trim();
  const descriptionCheck = validateTaskDescription(payload.description);
  const priority = normalizePriority(payload.priority);
  const dueDate = normalizeDueDate(payload.dueDate);

  if (scope.scopeType === 'solo') {
    if (trimmedTitle.length < 3 || trimmedTitle.length > 120) {
      return fail(state, 'Task title must be between 3 and 120 characters.');
    }
    if (!descriptionCheck.ok) {
      return fail(state, descriptionCheck.error);
    }
    const trimmedDescription = descriptionCheck.value;

    const newSoloTask = {
      id: `SOLO-${seq}`,
      ownerId: persona.userId,
      title: trimmedTitle,
      description: trimmedDescription,
      status: TASK_STATUSES.PENDING,
      priority,
      dueDate,
      progress: 0,
      completionHistory: [],
      reopenHistory: [],
      updatedAt: nowIso,
    };

    return succeed({
      ...state,
      soloTasks: [newSoloTask, ...state.soloTasks],
      sequenceCounter: seq + 1,
      hasLocalEdits: true,
    });
  }

  if (scope.mode === 'direct') {
    if (trimmedTitle.length < 3 || trimmedTitle.length > 120) {
      return fail(state, 'Task title must be between 3 and 120 characters.');
    }
    if (!descriptionCheck.ok) {
      return fail(state, descriptionCheck.error);
    }
    const trimmedDescription = descriptionCheck.value;

    if (persona.id !== 'team_leader') {
      return fail(
        state,
        'Only a Team Leader can create official team or project tasks directly.',
      );
    }

    let targetProject = null;
    if (scope.scopeType === 'project' || scope.projectId) {
      if (scope.scopeType !== 'project' || !scope.projectId) {
        return fail(state, 'Invalid project task scope.');
      }
      targetProject = state.projects.find((p) => p.id === scope.projectId);
      if (
        !canCreateDirectProjectTask(
          targetProject,
          persona,
          state.teams,
          state.teamMemberships,
        )
      ) {
        return fail(
          state,
          'Cannot create a direct task in an inactive, archived, or unauthorized project.',
        );
      }
      if (scope.teamId && scope.teamId !== targetProject.teamId) {
        return fail(state, 'Selected team does not match the target project.');
      }
    } else if (scope.scopeType !== 'team' || scope.projectId != null) {
      return fail(state, 'Invalid team task scope.');
    }

    const authoritativeTeamId = targetProject
      ? targetProject.teamId
      : scope.teamId;

    if (!getActiveTeam(state.teams, authoritativeTeamId)) {
      return fail(state, 'Selected team is not active.');
    }

    const tlMembership = getActiveTeamMembership(
      state.teamMemberships,
      authoritativeTeamId,
      persona.userId,
    );
    if (!tlMembership || tlMembership.teamRole !== 'team_leader') {
      return fail(state, 'Active Team Leader membership is required.');
    }

    const assigneeUserId =
      payload.assignee?.userId || payload.assigneeUserId || '';
    const assigneeTeamMembership = getActiveTeamMembership(
      state.teamMemberships,
      authoritativeTeamId,
      assigneeUserId,
    );
    if (!assigneeTeamMembership) {
      return fail(
        state,
        'Assignee must hold active membership in the parent team.',
      );
    }

    if (targetProject) {
      const assigneeProjectMembership = getActiveProjectMembership(
        state.projectMemberships,
        targetProject.id,
        assigneeUserId,
      );
      if (!assigneeProjectMembership) {
        return fail(
          state,
          'Assignee must hold active membership in the target project.',
        );
      }
    }

    const assigneeName = getUserDisplayName(
      state.usersCatalog,
      assigneeUserId,
      payload.assignee?.name,
    );
    const teamRecord = getActiveTeam(state.teams, authoritativeTeamId);
    const taskId = `TSK-${seq}`;

    const newTask = {
      id: taskId,
      title: trimmedTitle,
      description: trimmedDescription,
      teamId: authoritativeTeamId,
      teamName: teamRecord?.name || scope.teamName || '',
      projectId: targetProject ? targetProject.id : null,
      projectName: targetProject ? targetProject.name : null,
      scopeType: targetProject ? 'project' : 'team',
      ownerId: persona.userId,
      assigneeId: assigneeUserId,
      assigneeName,
      status: TASK_STATUSES.PENDING,
      priority,
      dueDate,
      progress: 0,
      isArchived: false,
      pendingRequestTypes: [],
      completionHistory: [],
      reopenHistory: [],
      updatedAt: nowIso,
    };

    const newAssignment = {
      id: `ta-${seq}`,
      taskId,
      taskScopeType: newTask.scopeType,
      assigneeUserId,
      assignedBy: persona.userId,
      isCurrent: 1,
      assignmentReason: 'initial_assignment',
      assignedAt: nowIso,
      unassignedAt: null,
      unassignedBy: null,
    };

    const auditEntry = {
      id: `audit-${seq}`,
      taskId,
      actorUserId: persona.userId,
      actorName: persona.displayName,
      action: 'task_created_direct',
      details: `Created ${newTask.scopeType} task assigned to ${assigneeName}.`,
      createdAt: nowIso,
    };

    return succeed({
      ...state,
      collaborativeTasks: [newTask, ...state.collaborativeTasks],
      taskAssignments: [newAssignment, ...state.taskAssignments],
      taskAuditLogs: [auditEntry, ...state.taskAuditLogs],
      sequenceCounter: seq + 1,
      hasLocalEdits: true,
    });
  }

  if (scope.mode === 'request' || payload.requestType) {
    if (persona.id === 'individual_user') {
      return fail(
        state,
        'Individual User accounts cannot submit team or project requests.',
      );
    }

    const requestType = payload.requestType || REQUEST_TYPES.TASK_CREATION;
    if (!VALID_REQUEST_TYPES.has(requestType)) {
      return fail(state, 'Unsupported task request type.');
    }

    const reasonCheck = validateRequesterReason(payload.requesterReason);
    if (!reasonCheck.ok) {
      return fail(state, reasonCheck.error);
    }

    if (requestType === REQUEST_TYPES.TASK_CREATION) {
      if (trimmedTitle.length < 3 || trimmedTitle.length > 120) {
        return fail(state, 'Task title must be between 3 and 120 characters.');
      }
      if (!descriptionCheck.ok) {
        return fail(state, descriptionCheck.error);
      }
      const trimmedDescription = descriptionCheck.value;
      if (payload.taskId != null) {
        return fail(state, 'Task creation requests cannot reference an existing task.');
      }

      let targetProject = null;
      if (scope.scopeType === 'project' || scope.projectId) {
        if (scope.scopeType !== 'project' || !scope.projectId) {
          return fail(state, 'Invalid project request scope.');
        }
        targetProject = state.projects.find((p) => p.id === scope.projectId);
        if (
          !canSubmitProjectTaskRequest(
            targetProject,
            persona,
            state.teams,
            state.teamMemberships,
            state.projectMemberships,
          )
        ) {
          return fail(
            state,
            'Active team and project membership on an active project are required.',
          );
        }
        if (scope.teamId && scope.teamId !== targetProject.teamId) {
          return fail(state, 'Selected team does not match the target project.');
        }
      } else if (scope.scopeType !== 'team' || scope.projectId != null) {
        return fail(state, 'Invalid request scope.');
      }

      const authoritativeTeamId = targetProject
        ? targetProject.teamId
        : scope.teamId;

      const activeTeam = getActiveTeam(state.teams, authoritativeTeamId);
      if (!activeTeam) {
        return fail(state, 'Selected team is not active.');
      }

      const requesterTeamMembership = getActiveTeamMembership(
        state.teamMemberships,
        authoritativeTeamId,
        persona.userId,
      );
      if (!requesterTeamMembership) {
        return fail(state, 'Active team membership is required.');
      }

      const newRequest = {
        id: `REQ-${seq}`,
        requestType: REQUEST_TYPES.TASK_CREATION,
        status: 'pending',
        teamId: activeTeam.id,
        projectId: targetProject ? targetProject.id : null,
        scopeLabel:
          scope.scopeLabel ||
          (targetProject ? `${targetProject.name} (Project)` : activeTeam.name),
        taskId: null,
        taskTitle: trimmedTitle,
        description: trimmedDescription,
        requesterId: persona.userId,
        requesterName: persona.displayName,
        proposedPriority: priority,
        proposedDueDate: dueDate,
        requesterReason: reasonCheck.trimmed,
        summary: trimmedDescription || reasonCheck.trimmed,
        submittedAt: nowIso,
      };

      return succeed({
        ...state,
        requests: [newRequest, ...state.requests],
        sequenceCounter: seq + 1,
        hasLocalEdits: true,
      });
    }

    // Existing-task requests: deadline_priority_change, task_deletion, task_reassignment
    const targetTask = state.collaborativeTasks.find(
      (task) => task.id === payload.taskId,
    );
    if (!targetTask || targetTask.isArchived) {
      return fail(
        state,
        'Target task must exist and not be archived for request submission.',
      );
    }

    if (
      scope.teamId &&
      scope.teamId !== targetTask.teamId
    ) {
      return fail(state, 'Request scope team does not match the target task.');
    }
    if (
      scope.projectId !== undefined &&
      (scope.projectId ?? null) !== (targetTask.projectId ?? null)
    ) {
      return fail(state, 'Request scope project does not match the target task.');
    }

    const activeTeam = getActiveTeam(state.teams, targetTask.teamId);
    if (!activeTeam) {
      return fail(state, 'Parent team is not active.');
    }

    const requesterTeamMembership = getActiveTeamMembership(
      state.teamMemberships,
      targetTask.teamId,
      persona.userId,
    );
    if (!requesterTeamMembership) {
      return fail(state, 'Active team membership is required.');
    }

    let targetProject = null;
    if (targetTask.projectId) {
      targetProject = state.projects.find((p) => p.id === targetTask.projectId);
      if (
        !canSubmitProjectTaskRequest(
          targetProject,
          persona,
          state.teams,
          state.teamMemberships,
          state.projectMemberships,
        )
      ) {
        return fail(
          state,
          'Active parent-team and project membership on an active project are required.',
        );
      }
    }

    let proposedAssigneeId = null;
    let proposedAssigneeName = null;
    if (requestType === REQUEST_TYPES.TASK_REASSIGNMENT) {
      proposedAssigneeId =
        payload.proposedAssigneeId || payload.assignee?.userId || '';
      if (!proposedAssigneeId) {
        return fail(state, 'A proposed assignee is required for reassignment requests.');
      }

      const candidateTeamMembership = getActiveTeamMembership(
        state.teamMemberships,
        targetTask.teamId,
        proposedAssigneeId,
      );
      if (!candidateTeamMembership) {
        return fail(
          state,
          'Proposed assignee must hold active parent-team membership.',
        );
      }

      if (targetProject) {
        const candidateProjectMembership = getActiveProjectMembership(
          state.projectMemberships,
          targetProject.id,
          proposedAssigneeId,
        );
        if (!candidateProjectMembership) {
          return fail(
            state,
            'Proposed assignee must hold active project membership.',
          );
        }
      }

      const currentAssignmentResult = getCurrentTaskAssignment(
        state.taskAssignments,
        targetTask.id,
      );
      if (!currentAssignmentResult.ok) {
        return fail(state, currentAssignmentResult.error);
      }
      if (
        currentAssignmentResult.assignment.assigneeUserId === proposedAssigneeId
      ) {
        return fail(
          state,
          'Proposed assignee is already assigned to this task.',
        );
      }

      proposedAssigneeName = getUserDisplayName(
        state.usersCatalog,
        proposedAssigneeId,
        payload.proposedAssigneeName || payload.assignee?.name,
      );
    }

    const newRequest = {
      id: `REQ-${seq}`,
      requestType,
      status: 'pending',
      teamId: targetTask.teamId,
      projectId: targetTask.projectId ?? null,
      scopeLabel: targetProject
        ? `${targetProject.name} (Project)`
        : activeTeam.name,
      taskId: targetTask.id,
      taskTitle: targetTask.title,
      requesterId: persona.userId,
      requesterName: persona.displayName,
      proposedPriority:
        requestType === REQUEST_TYPES.DEADLINE_PRIORITY_CHANGE
          ? normalizePriority(payload.proposedPriority ?? payload.priority ?? targetTask.priority)
          : null,
      proposedDueDate:
        requestType === REQUEST_TYPES.DEADLINE_PRIORITY_CHANGE
          ? normalizeDueDate(payload.proposedDueDate ?? payload.dueDate)
          : null,
      proposedAssigneeId,
      proposedAssigneeName,
      requesterReason: reasonCheck.trimmed,
      summary: reasonCheck.trimmed,
      submittedAt: nowIso,
    };

    return succeed({
      ...state,
      requests: [newRequest, ...state.requests],
      sequenceCounter: seq + 1,
      hasLocalEdits: true,
    });
  }

  return fail(state, 'Invalid task creation or request mode.');
}

function applyUpdateTask(state, payload) {
  const { taskId, mode, updates } = payload || {};
  if (!taskId || !updates) {
    return fail(state, 'Task ID and updates are required.');
  }

  const persona = resolveStatePersona(state);
  const trimmedTitle = String(updates.title ?? '').trim();
  if (trimmedTitle.length < 3 || trimmedTitle.length > 120) {
    return fail(state, 'Task title must be between 3 and 120 characters.');
  }

  const descriptionCheck = validateTaskDescription(updates.description);
  if (!descriptionCheck.ok) {
    return fail(state, descriptionCheck.error);
  }
  const trimmedDescription = descriptionCheck.value;
  const priority = normalizePriority(updates.priority);
  const dueDate = normalizeDueDate(updates.dueDate);
  const nowIso = new Date().toISOString();

  if (mode === 'solo') {
    const target = state.soloTasks.find((task) => task.id === taskId);
    if (!target || !canEditTask(target, persona, 'solo')) {
      return fail(state, 'You are not authorized to edit this solo task.');
    }

    return succeed({
      ...state,
      soloTasks: state.soloTasks.map((task) =>
        task.id === taskId
          ? {
              ...task,
              title: trimmedTitle,
              description: trimmedDescription,
              priority,
              dueDate,
              updatedAt: nowIso,
            }
          : task,
      ),
      hasLocalEdits: true,
    });
  }

  const target = state.collaborativeTasks.find((task) => task.id === taskId);
  if (!target || target.isArchived) {
    return fail(state, 'Target collaborative task is unavailable or archived.');
  }
  if (target.projectId) {
    const project = state.projects.find((p) => p.id === target.projectId);
    if (!project || project.status !== PROJECT_STATUSES.ACTIVE) {
      return fail(state, 'Cannot edit tasks belonging to an archived project.');
    }
  }
  if (
    !canViewCollaborativeTask(
      target,
      persona,
      state.teamMemberships,
      state.projectMemberships,
    ) ||
    !canEditTask(target, persona, 'team')
  ) {
    return fail(state, 'Only Team Leader can directly edit official team tasks.');
  }

  const seq = state.sequenceCounter;
  const auditEntry = {
    id: `audit-${seq}`,
    taskId,
    actorUserId: persona.userId,
    actorName: persona.displayName,
    action: 'task_updated',
    details: `Updated title/priority/deadline for "${trimmedTitle}".`,
    createdAt: nowIso,
  };

  return succeed({
    ...state,
    collaborativeTasks: state.collaborativeTasks.map((task) =>
      task.id === taskId
        ? {
            ...task,
            title: trimmedTitle,
            description: trimmedDescription,
            priority,
            dueDate,
            updatedAt: nowIso,
          }
        : task,
    ),
    taskAuditLogs: [auditEntry, ...state.taskAuditLogs],
    sequenceCounter: seq + 1,
    hasLocalEdits: true,
  });
}

function applyUpdateTaskProgress(state, payload) {
  const { taskId, mode, progress } = payload || {};
  const numericProgress = Number(progress);
  if (!taskId || Number.isNaN(numericProgress)) {
    return fail(state, 'Task ID and numeric progress value are required.');
  }

  const persona = resolveStatePersona(state);
  const clampedProgress = Math.max(0, Math.min(100, Math.round(numericProgress)));
  const nextStatus = deriveStatusFromProgress(clampedProgress);
  const nowIso = new Date().toISOString();

  if (mode === 'solo') {
    const target = state.soloTasks.find((task) => task.id === taskId);
    if (
      !target ||
      !canUpdateTaskProgress(target, persona, 'solo') ||
      target.status === TASK_STATUSES.COMPLETED
    ) {
      return fail(state, 'Cannot update progress on this solo task.');
    }

    const isNewCompletion = nextStatus === TASK_STATUSES.COMPLETED;
    return succeed({
      ...state,
      soloTasks: state.soloTasks.map((task) =>
        task.id === taskId
          ? {
              ...task,
              progress: clampedProgress,
              status: nextStatus,
              completionHistory: isNewCompletion
                ? [
                    ...(task.completionHistory || []),
                    {
                      completedAt: nowIso,
                      completedById: persona.userId,
                      completedByName: persona.displayName,
                    },
                  ]
                : task.completionHistory || [],
              updatedAt: nowIso,
            }
          : task,
      ),
      hasLocalEdits: true,
    });
  }

  const target = state.collaborativeTasks.find((task) => task.id === taskId);
  if (!target || target.isArchived || target.status === TASK_STATUSES.COMPLETED) {
    return fail(
      state,
      'Collaborative task is missing, archived, or already completed.',
    );
  }
  if (target.projectId) {
    const project = state.projects.find((p) => p.id === target.projectId);
    if (!project || project.status !== PROJECT_STATUSES.ACTIVE) {
      return fail(
        state,
        'Cannot update progress on tasks inside an archived project.',
      );
    }
  }

  const currentAssignmentResult = getCurrentTaskAssignment(
    state.taskAssignments,
    taskId,
  );
  if (!currentAssignmentResult.ok) {
    return fail(state, currentAssignmentResult.error);
  }

  const authoritativeTask = {
    ...target,
    assigneeId: currentAssignmentResult.assignment.assigneeUserId,
  };
  if (
    !canViewCollaborativeTask(
      authoritativeTask,
      persona,
      state.teamMemberships,
      state.projectMemberships,
    ) ||
    !canUpdateTaskProgress(authoritativeTask, persona, 'team')
  ) {
    return fail(
      state,
      'You are not authorized to update progress on this collaborative task.',
    );
  }

  const isNewCompletion = nextStatus === TASK_STATUSES.COMPLETED;
  const seq = state.sequenceCounter;
  const auditEntry = {
    id: `audit-${seq}`,
    taskId,
    actorUserId: persona.userId,
    actorName: persona.displayName,
    action: isNewCompletion ? 'task_completed' : 'task_progress_updated',
    details: `Progress set to ${clampedProgress}% (${nextStatus}).`,
    createdAt: nowIso,
  };

  return succeed({
    ...state,
    collaborativeTasks: state.collaborativeTasks.map((task) =>
      task.id === taskId
        ? {
            ...task,
            progress: clampedProgress,
            status: nextStatus,
            completionHistory: isNewCompletion
              ? [
                  ...(task.completionHistory || []),
                  {
                    completedAt: nowIso,
                    completedById: persona.userId,
                    completedByName: persona.displayName,
                  },
                ]
              : task.completionHistory || [],
            updatedAt: nowIso,
          }
        : task,
    ),
    taskAuditLogs: [auditEntry, ...state.taskAuditLogs],
    sequenceCounter: seq + 1,
    hasLocalEdits: true,
  });
}

function applyReopenTask(state, payload) {
  const { taskId, mode, progress, reason } = payload || {};
  const numericProgress = Number(progress);
  const trimmedReason = String(reason ?? '').trim();
  if (!taskId || Number.isNaN(numericProgress) || trimmedReason.length < 3) {
    return fail(
      state,
      'Reopening a task requires valid progress (1–99%) and a reason (min 3 characters).',
    );
  }

  const persona = resolveStatePersona(state);
  const clampedProgress = Math.max(1, Math.min(99, Math.round(numericProgress)));
  const seq = state.sequenceCounter;
  const nowIso = new Date().toISOString();
  const reopenEntry = {
    id: `REOPEN-${seq}`,
    reopenedAt: nowIso,
    reopenedById: persona.userId,
    reopenedByName: persona.displayName,
    progress: clampedProgress,
    reason: trimmedReason,
  };

  if (mode === 'solo') {
    const target = state.soloTasks.find((task) => task.id === taskId);
    if (!target || !canReopenTask(target, persona, 'solo')) {
      return fail(state, 'You are not authorized to reopen this solo task.');
    }

    return succeed({
      ...state,
      soloTasks: state.soloTasks.map((task) =>
        task.id === taskId
          ? {
              ...task,
              status: TASK_STATUSES.IN_PROGRESS,
              progress: clampedProgress,
              completionHistory: [...(task.completionHistory || [])],
              reopenHistory: [...(task.reopenHistory || []), reopenEntry],
              updatedAt: nowIso,
            }
          : task,
      ),
      sequenceCounter: seq + 1,
      hasLocalEdits: true,
    });
  }

  const target = state.collaborativeTasks.find((task) => task.id === taskId);
  if (!target || target.isArchived) {
    return fail(state, 'Target collaborative task is unavailable or archived.');
  }
  if (target.projectId) {
    const project = state.projects.find((p) => p.id === target.projectId);
    if (!project || project.status !== PROJECT_STATUSES.ACTIVE) {
      return fail(state, 'Cannot reopen tasks in an archived project.');
    }
  }

  const currentAssignmentResult = getCurrentTaskAssignment(
    state.taskAssignments,
    taskId,
  );
  if (!currentAssignmentResult.ok) {
    return fail(state, currentAssignmentResult.error);
  }

  const authoritativeTask = {
    ...target,
    assigneeId: currentAssignmentResult.assignment.assigneeUserId,
  };
  if (
    !canViewCollaborativeTask(
      authoritativeTask,
      persona,
      state.teamMemberships,
      state.projectMemberships,
    ) ||
    !canReopenTask(authoritativeTask, persona, 'team')
  ) {
    return fail(
      state,
      'You are not authorized to reopen this collaborative task.',
    );
  }

  const auditEntry = {
    id: `audit-${seq}`,
    taskId,
    actorUserId: persona.userId,
    actorName: persona.displayName,
    action: 'task_reopened',
    details: `Reopened at ${clampedProgress}% (${trimmedReason}).`,
    createdAt: nowIso,
  };

  return succeed({
    ...state,
    collaborativeTasks: state.collaborativeTasks.map((task) =>
      task.id === taskId
        ? {
            ...task,
            status: TASK_STATUSES.IN_PROGRESS,
            progress: clampedProgress,
            completionHistory: [...(task.completionHistory || [])],
            reopenHistory: [...(task.reopenHistory || []), reopenEntry],
            updatedAt: nowIso,
          }
        : task,
    ),
    taskAuditLogs: [auditEntry, ...state.taskAuditLogs],
    sequenceCounter: seq + 1,
    hasLocalEdits: true,
  });
}

function applyReassignTaskDirect(state, payload) {
  const { taskId, newAssigneeUserId, reason } = payload || {};
  if (!taskId || !newAssigneeUserId) {
    return fail(state, 'Task ID and replacement assignee are required.');
  }

  const persona = resolveStatePersona(state);
  const target = state.collaborativeTasks.find((task) => task.id === taskId);
  if (!target) {
    return fail(state, 'Target collaborative task was not found.');
  }

  const project = target.projectId
    ? state.projects.find((p) => p.id === target.projectId) || null
    : null;

  if (
    !canDirectReassignTask(
      target,
      project,
      persona,
      state.teams,
      state.teamMemberships,
    )
  ) {
    return fail(
      state,
      'Only the Team Leader can directly reassign active collaborative tasks.',
    );
  }

  const assigneeTeamMembership = getActiveTeamMembership(
    state.teamMemberships,
    target.teamId,
    newAssigneeUserId,
  );
  if (!assigneeTeamMembership) {
    return fail(
      state,
      'Replacement assignee must hold active parent-team membership.',
    );
  }

  if (project) {
    const assigneeProjectMembership = getActiveProjectMembership(
      state.projectMemberships,
      project.id,
      newAssigneeUserId,
    );
    if (!assigneeProjectMembership) {
      return fail(
        state,
        'Replacement assignee must hold active project membership.',
      );
    }
  }

  const currentAssignmentResult = getCurrentTaskAssignment(
    state.taskAssignments,
    taskId,
  );
  if (!currentAssignmentResult.ok) {
    return fail(state, currentAssignmentResult.error);
  }

  const prevAssignment = currentAssignmentResult.assignment;
  if (prevAssignment.assigneeUserId === newAssigneeUserId) {
    return succeed(state);
  }

  const nowIso = new Date().toISOString();
  const seq = state.sequenceCounter;
  const trimmedReason = String(reason ?? '').trim() || 'direct_reassignment';
  const nextAssigneeName = getUserDisplayName(
    state.usersCatalog,
    newAssigneeUserId,
  );

  // Deactivate previous assignment before adding replacement row.
  const deactivatedAssignments = state.taskAssignments.map((row) =>
    row.id === prevAssignment.id
      ? {
          ...row,
          isCurrent: 0,
          unassignedAt: nowIso,
          unassignedBy: persona.userId,
        }
      : row,
  );

  const nextAssignment = {
    id: `ta-${seq}`,
    taskId: target.id,
    taskScopeType: target.scopeType,
    assigneeUserId: newAssigneeUserId,
    assignedBy: persona.userId,
    isCurrent: 1,
    assignmentReason: trimmedReason,
    assignedAt: nowIso,
    unassignedAt: null,
    unassignedBy: null,
  };

  const auditEntry = {
    id: `audit-${seq}`,
    taskId: target.id,
    actorUserId: persona.userId,
    actorName: persona.displayName,
    action: 'task_reassigned_direct',
    details: `Reassigned to ${nextAssigneeName} (${trimmedReason}).`,
    createdAt: nowIso,
  };

  return succeed({
    ...state,
    collaborativeTasks: state.collaborativeTasks.map((task) =>
      task.id === target.id
        ? {
            ...task,
            assigneeId: newAssigneeUserId,
            assigneeName: nextAssigneeName,
            updatedAt: nowIso,
          }
        : task,
    ),
    taskAssignments: [nextAssignment, ...deactivatedAssignments],
    taskAuditLogs: [auditEntry, ...state.taskAuditLogs],
    sequenceCounter: seq + 1,
    hasLocalEdits: true,
  });
}

function applyCreateProject(state, payload) {
  if (!payload || typeof payload !== 'object') {
    return fail(state, 'Project creation details are required.');
  }

  const persona = resolveStatePersona(state);
  const teamId = payload.teamId || persona.teamId || 'team-core';

  if (
    !canManageProjectDefinitions(
      teamId,
      persona,
      state.teams,
      state.teamMemberships,
    )
  ) {
    return fail(state, 'Only the active Team Leader can create projects.');
  }

  const nameCheck = validateProjectName(payload.name);
  if (!nameCheck.ok) {
    return fail(state, nameCheck.error);
  }
  const trimmedName = nameCheck.value;

  const duplicateName = state.projects.some(
    (p) =>
      p.teamId === teamId &&
      p.name.trim().toLowerCase() === trimmedName.toLowerCase(),
  );
  if (duplicateName) {
    return fail(state, 'A project with this name already exists in the team.');
  }

  const descriptionCheck = validateProjectDescription(payload.description);
  if (!descriptionCheck.ok) {
    return fail(state, descriptionCheck.error);
  }
  const trimmedDescription = descriptionCheck.value;

  const timezoneCheck = validateProjectTimezone(payload.timezone);
  if (!timezoneCheck.ok) {
    return fail(state, timezoneCheck.error);
  }
  const normalizedTimezone = timezoneCheck.value;

  const initialLeaderUserId = payload.initialLeaderUserId || null;
  if (initialLeaderUserId) {
    const leaderTeamMembership = getActiveTeamMembership(
      state.teamMemberships,
      teamId,
      initialLeaderUserId,
    );
    if (!leaderTeamMembership) {
      return fail(
        state,
        'Initial Project Leader must be an active member of the parent team.',
      );
    }
  }

  const rawMemberIds = Array.isArray(payload.initialMemberUserIds)
    ? payload.initialMemberUserIds
    : [];
  const memberIds = [];
  const seenUserIds = new Set();

  if (initialLeaderUserId) {
    seenUserIds.add(initialLeaderUserId);
  }

  for (const uid of rawMemberIds) {
    if (!uid || seenUserIds.has(uid)) continue;
    if (!getActiveTeamMembership(state.teamMemberships, teamId, uid)) {
      return fail(
        state,
        'All initial project members must hold active parent-team membership.',
      );
    }
    seenUserIds.add(uid);
    memberIds.push(uid);
  }

  const nowIso = new Date().toISOString();
  const seq = state.sequenceCounter;
  const projectId = `proj-${seq}`;

  const newProject = {
    id: projectId,
    teamId,
    name: trimmedName,
    description: trimmedDescription,
    timezone: normalizedTimezone,
    status: PROJECT_STATUSES.ACTIVE,
    createdBy: persona.userId,
    createdAt: nowIso,
    updatedAt: nowIso,
    archivedAt: null,
  };

  const membershipEntries = [];
  const membershipEvents = [];
  let rowIndex = 1;

  if (initialLeaderUserId) {
    const teamMembership = getActiveTeamMembership(
      state.teamMemberships,
      teamId,
      initialLeaderUserId,
    );
    const pmId = `pm-${seq}-${rowIndex}`;
    const pmeId = `pme-${seq}-${rowIndex}`;
    rowIndex += 1;

    membershipEntries.push({
      id: pmId,
      projectId,
      teamId,
      teamMembershipId: teamMembership.id,
      userId: initialLeaderUserId,
      projectRole: 'project_leader',
      status: 'active',
      addedBy: persona.userId,
      joinedAt: nowIso,
      removedAt: null,
      removedBy: null,
      removalReason: null,
    });

    membershipEvents.push({
      id: pmeId,
      projectMembershipId: pmId,
      projectId,
      teamId,
      userId: initialLeaderUserId,
      eventType: 'added',
      previousRole: null,
      newRole: 'project_leader',
      previousStatus: null,
      newStatus: 'active',
      actorUserId: persona.userId,
      reason: 'Appointed initial Project Leader during project creation',
      createdAt: nowIso,
    });
  }

  for (const uid of memberIds) {
    const teamMembership = getActiveTeamMembership(
      state.teamMemberships,
      teamId,
      uid,
    );
    const pmId = `pm-${seq}-${rowIndex}`;
    const pmeId = `pme-${seq}-${rowIndex}`;
    rowIndex += 1;

    membershipEntries.push({
      id: pmId,
      projectId,
      teamId,
      teamMembershipId: teamMembership.id,
      userId: uid,
      projectRole: 'project_member',
      status: 'active',
      addedBy: persona.userId,
      joinedAt: nowIso,
      removedAt: null,
      removedBy: null,
      removalReason: null,
    });

    membershipEvents.push({
      id: pmeId,
      projectMembershipId: pmId,
      projectId,
      teamId,
      userId: uid,
      eventType: 'added',
      previousRole: null,
      newRole: 'project_member',
      previousStatus: null,
      newStatus: 'active',
      actorUserId: persona.userId,
      reason: null,
      createdAt: nowIso,
    });
  }

  return succeed({
    ...state,
    projects: [newProject, ...state.projects],
    projectMemberships: [...state.projectMemberships, ...membershipEntries],
    projectMembershipEvents: [
      ...state.projectMembershipEvents,
      ...membershipEvents,
    ],
    sequenceCounter: seq + 1,
    hasLocalEdits: true,
  });
}

function applyUpdateProject(state, payload) {
  const { projectId, updates } = payload || {};
  if (!projectId || !updates || typeof updates !== 'object') {
    return fail(state, 'Project ID and updates are required.');
  }

  // Project archival lifecycle remains deferred; ignore/reject status mutations.
  if (
    Object.prototype.hasOwnProperty.call(updates, 'status') ||
    Object.prototype.hasOwnProperty.call(updates, 'archivedAt')
  ) {
    return fail(
      state,
      'Project archive/restore actions are deferred and not permitted.',
    );
  }

  const persona = resolveStatePersona(state);
  const project = state.projects.find((p) => p.id === projectId);
  if (
    !project ||
    !canManageProjectDefinitions(
      project.teamId,
      persona,
      state.teams,
      state.teamMemberships,
      project,
    )
  ) {
    return fail(
      state,
      'Only the active Team Leader can update active project definitions.',
    );
  }

  const rawName = updates.name !== undefined ? updates.name : project.name;
  const nameCheck = validateProjectName(rawName);
  if (!nameCheck.ok) {
    return fail(state, nameCheck.error);
  }
  const nextName = nameCheck.value;

  const duplicateName = state.projects.some(
    (p) =>
      p.id !== project.id &&
      p.teamId === project.teamId &&
      p.name.trim().toLowerCase() === nextName.toLowerCase(),
  );
  if (duplicateName) {
    return fail(state, 'A project with this name already exists in the team.');
  }

  let nextDescription = project.description;
  if (updates.description !== undefined) {
    const descriptionCheck = validateProjectDescription(updates.description);
    if (!descriptionCheck.ok) {
      return fail(state, descriptionCheck.error);
    }
    nextDescription = descriptionCheck.value;
  }

  let nextTimezone = project.timezone;
  if (updates.timezone !== undefined) {
    const timezoneCheck = validateProjectTimezone(updates.timezone);
    if (!timezoneCheck.ok) {
      return fail(state, timezoneCheck.error);
    }
    nextTimezone = timezoneCheck.value;
  }

  const nowIso = new Date().toISOString();

  return succeed({
    ...state,
    projects: state.projects.map((p) =>
      p.id === project.id
        ? {
            ...p,
            name: nextName,
            description: nextDescription,
            timezone: nextTimezone,
            updatedAt: nowIso,
          }
        : p,
    ),
    hasLocalEdits: true,
  });
}

function applyAddProjectMember(state, payload) {
  const { projectId, userId, reason = null } = payload || {};
  if (!projectId || !userId) {
    return fail(state, 'Project ID and user ID are required.');
  }

  const persona = resolveStatePersona(state);
  const project = state.projects.find((p) => p.id === projectId);
  if (
    !project ||
    !canAddProjectMember(
      project,
      persona,
      state.teams,
      state.teamMemberships,
      state.projectMemberships,
    )
  ) {
    return fail(
      state,
      'You are not authorized to add members to this active project.',
    );
  }

  const candidateUser = state.usersCatalog.find((u) => u.userId === userId);
  if (!candidateUser) {
    return fail(state, 'Selected user was not found in the workspace catalog.');
  }

  const teamMembership = getActiveTeamMembership(
    state.teamMemberships,
    project.teamId,
    userId,
  );
  if (!teamMembership) {
    return fail(
      state,
      'User must hold active parent-team membership before joining this project.',
    );
  }

  if (getActiveProjectMembership(state.projectMemberships, project.id, userId)) {
    return fail(state, 'User is already an active member of this project.');
  }

  const nowIso = new Date().toISOString();
  const seq = state.sequenceCounter;
  const pmId = `pm-${seq}`;
  const pmeId = `pme-${seq}`;
  const trimmedReason = reason ? String(reason).trim() || null : null;

  const newMembership = {
    id: pmId,
    projectId: project.id,
    teamId: project.teamId,
    teamMembershipId: teamMembership.id,
    userId,
    projectRole: 'project_member',
    status: 'active',
    addedBy: persona.userId,
    joinedAt: nowIso,
    removedAt: null,
    removedBy: null,
    removalReason: null,
  };

  const newEvent = {
    id: pmeId,
    projectMembershipId: pmId,
    projectId: project.id,
    teamId: project.teamId,
    userId,
    eventType: 'added',
    previousRole: null,
    newRole: 'project_member',
    previousStatus: null,
    newStatus: 'active',
    actorUserId: persona.userId,
    reason: trimmedReason,
    createdAt: nowIso,
  };

  return succeed({
    ...state,
    projectMemberships: [...state.projectMemberships, newMembership],
    projectMembershipEvents: [...state.projectMembershipEvents, newEvent],
    sequenceCounter: seq + 1,
    hasLocalEdits: true,
  });
}

function applyAppointProjectLeader(state, payload) {
  const { projectId, userId = null, reason = null } = payload || {};
  if (!projectId) {
    return fail(state, 'Project ID is required.');
  }

  const persona = resolveStatePersona(state);
  const project = state.projects.find((p) => p.id === projectId);
  if (
    !project ||
    !canManageProjectLeadership(
      project,
      persona,
      state.teams,
      state.teamMemberships,
    )
  ) {
    return fail(
      state,
      'Only the active Team Leader can appoint or change Project Leadership.',
    );
  }

  const leaderState = getProjectLeaderState(
    state.projectMemberships,
    project.id,
  );
  if (!leaderState.ok) {
    return fail(state, leaderState.error);
  }

  const currentLeader = leaderState.leaderMembership;
  if (!userId) {
    if (!currentLeader) {
      return succeed(state);
    }
    const nowIso = new Date().toISOString();
    const seq = state.sequenceCounter;
    const trimmedReason =
      reason ? String(reason).trim() || null : 'Stepped down by Team Leader';

    const demotionEvent = {
      id: `pme-${seq}`,
      projectMembershipId: currentLeader.id,
      projectId: project.id,
      teamId: project.teamId,
      userId: currentLeader.userId,
      eventType: 'role_changed',
      previousRole: 'project_leader',
      newRole: 'project_member',
      previousStatus: 'active',
      newStatus: 'active',
      actorUserId: persona.userId,
      reason: trimmedReason,
      createdAt: nowIso,
    };

    return succeed({
      ...state,
      projectMemberships: state.projectMemberships.map((pm) =>
        pm.id === currentLeader.id
          ? { ...pm, projectRole: 'project_member' }
          : pm,
      ),
      projectMembershipEvents: [...state.projectMembershipEvents, demotionEvent],
      sequenceCounter: seq + 1,
      hasLocalEdits: true,
    });
  }

  if (currentLeader && currentLeader.userId === userId) {
    return succeed(state);
  }

  const candidateUser = state.usersCatalog.find((u) => u.userId === userId);
  const candidateTeamMembership = getActiveTeamMembership(
    state.teamMemberships,
    project.teamId,
    userId,
  );
  if (!candidateUser || !candidateTeamMembership) {
    return fail(
      state,
      'Appointed Project Leader must be an active member of the parent team.',
    );
  }

  const nowIso = new Date().toISOString();
  const seq = state.sequenceCounter;
  const trimmedReason = reason ? String(reason).trim() || null : null;
  const existingTargetMembership = getActiveProjectMembership(
    state.projectMemberships,
    project.id,
    userId,
  );

  let nextMemberships = state.projectMemberships.map((pm) => {
    if (currentLeader && pm.id === currentLeader.id) {
      return { ...pm, projectRole: 'project_member' };
    }
    if (existingTargetMembership && pm.id === existingTargetMembership.id) {
      return { ...pm, projectRole: 'project_leader' };
    }
    return pm;
  });

  const newEvents = [];
  if (currentLeader) {
    newEvents.push({
      id: `pme-${seq}-1`,
      projectMembershipId: currentLeader.id,
      projectId: project.id,
      teamId: project.teamId,
      userId: currentLeader.userId,
      eventType: 'role_changed',
      previousRole: 'project_leader',
      newRole: 'project_member',
      previousStatus: 'active',
      newStatus: 'active',
      actorUserId: persona.userId,
      reason: trimmedReason || 'Replaced during Project Leader appointment',
      createdAt: nowIso,
    });
  }

  if (existingTargetMembership) {
    newEvents.push({
      id: `pme-${seq}-2`,
      projectMembershipId: existingTargetMembership.id,
      projectId: project.id,
      teamId: project.teamId,
      userId,
      eventType: 'role_changed',
      previousRole: existingTargetMembership.projectRole,
      newRole: 'project_leader',
      previousStatus: 'active',
      newStatus: 'active',
      actorUserId: persona.userId,
      reason: trimmedReason,
      createdAt: nowIso,
    });
  } else {
    const newPmId = `pm-${seq}`;
    nextMemberships = [
      ...nextMemberships,
      {
        id: newPmId,
        projectId: project.id,
        teamId: project.teamId,
        teamMembershipId: candidateTeamMembership.id,
        userId,
        projectRole: 'project_leader',
        status: 'active',
        addedBy: persona.userId,
        joinedAt: nowIso,
        removedAt: null,
        removedBy: null,
        removalReason: null,
      },
    ];
    newEvents.push({
      id: `pme-${seq}-2`,
      projectMembershipId: newPmId,
      projectId: project.id,
      teamId: project.teamId,
      userId,
      eventType: 'added',
      previousRole: null,
      newRole: 'project_leader',
      previousStatus: null,
      newStatus: 'active',
      actorUserId: persona.userId,
      reason: trimmedReason,
      createdAt: nowIso,
    });
  }

  return succeed({
    ...state,
    projectMemberships: nextMemberships,
    projectMembershipEvents: [...state.projectMembershipEvents, ...newEvents],
    sequenceCounter: seq + 1,
    hasLocalEdits: true,
  });
}

function applyRemoveProjectMember(state, payload) {
  const { projectId, userId, reason = '', handovers } = payload || {};
  if (!projectId || !userId) {
    return fail(state, 'Project ID and departing user ID are required.');
  }

  const persona = resolveStatePersona(state);
  const project = state.projects.find((p) => p.id === projectId);
  if (
    !project ||
    !canRemoveProjectMember(
      project,
      persona,
      state.teams,
      state.teamMemberships,
    )
  ) {
    return fail(
      state,
      'Only the active Team Leader can remove members from an active project.',
    );
  }

  const departingMembership = getActiveProjectMembership(
    state.projectMemberships,
    project.id,
    userId,
  );
  if (!departingMembership) {
    return fail(
      state,
      'Departing user does not hold an active membership in this project.',
    );
  }

  // Enforce current assignment invariant before reading active tasks.
  const activeProjectTasks = state.collaborativeTasks.filter(
    (task) => task.projectId === project.id && !task.isArchived,
  );
  const projectTaskInvariant = validateCollaborativeTaskAssignments(
    activeProjectTasks,
    state.taskAssignments,
  );
  if (!projectTaskInvariant.ok) {
    return fail(
      state,
      projectTaskInvariant.violations[0]?.error ||
        'Project contains invalid task assignments.',
    );
  }

  const departingTasks = getActiveTasksForMemberInProject(
    state.collaborativeTasks,
    project.id,
    userId,
    state.taskAssignments,
  );

  const handoverMap = normalizeHandoversMap(handovers);
  const eligibleReplacements = getEligibleHandoverReplacements(
    project,
    state.usersCatalog,
    state.teamMemberships,
    state.projectMemberships,
    userId,
  );
  const eligibleReplacementIds = new Set(
    eligibleReplacements.map((user) => user.userId),
  );

  const resolvedHandovers = [];
  for (const task of departingTasks) {
    const replacementUserId = handoverMap.get(task.id);
    if (!replacementUserId || !eligibleReplacementIds.has(replacementUserId)) {
      return fail(
        state,
        `Task ${task.id} requires an eligible replacement (active member of both parent team and project).`,
      );
    }
    const currentResult = getCurrentTaskAssignment(
      state.taskAssignments,
      task.id,
    );
    if (!currentResult.ok) {
      return fail(state, currentResult.error);
    }
    resolvedHandovers.push({
      task,
      previousAssignment: currentResult.assignment,
      replacementUserId,
      replacementName: getUserDisplayName(
        state.usersCatalog,
        replacementUserId,
      ),
    });
  }

  const nowIso = new Date().toISOString();
  const seq = state.sequenceCounter;
  const trimmedReason = String(reason ?? '').trim() || 'Removed from project';

  // Atomic local preview update: handover tasks + deactivate departing membership.
  const previousIdsToDeactivate = new Set(
    resolvedHandovers.map((item) => item.previousAssignment.id),
  );
  const updatedAssignments = state.taskAssignments.map((row) =>
    previousIdsToDeactivate.has(row.id)
      ? {
          ...row,
          isCurrent: 0,
          unassignedAt: nowIso,
          unassignedBy: persona.userId,
        }
      : row,
  );

  const handoverByTaskId = new Map(
    resolvedHandovers.map((item) => [item.task.id, item]),
  );
  const updatedCollaborativeTasks = state.collaborativeTasks.map((task) => {
    const handover = handoverByTaskId.get(task.id);
    if (!handover) return task;
    return {
      ...task,
      assigneeId: handover.replacementUserId,
      assigneeName: handover.replacementName,
      updatedAt: nowIso,
    };
  });

  const newAssignmentRows = [];
  const newAuditEntries = [];
  resolvedHandovers.forEach((item, index) => {
    newAssignmentRows.push({
      id: `ta-${seq}-${index + 1}`,
      taskId: item.task.id,
      taskScopeType: item.task.scopeType,
      assigneeUserId: item.replacementUserId,
      assignedBy: persona.userId,
      isCurrent: 1,
      assignmentReason: 'member_removal_handover',
      assignedAt: nowIso,
      unassignedAt: null,
      unassignedBy: null,
    });
    newAuditEntries.push({
      id: `audit-${seq}-${index + 1}`,
      taskId: item.task.id,
      actorUserId: persona.userId,
      actorName: persona.displayName,
      action: 'task_handover_on_member_removal',
      details: `Handed over to ${item.replacementName} because ${getUserDisplayName(state.usersCatalog, userId)} was removed (${trimmedReason}).`,
      createdAt: nowIso,
    });
  });

  const updatedProjectMemberships = state.projectMemberships.map((pm) =>
    pm.id === departingMembership.id
      ? {
          ...pm,
          status: 'removed',
          removedAt: nowIso,
          removedBy: persona.userId,
          removalReason: trimmedReason,
        }
      : pm,
  );

  const removalEvent = {
    id: `pme-${seq}`,
    projectMembershipId: departingMembership.id,
    projectId: project.id,
    teamId: project.teamId,
    userId,
    eventType: 'removed',
    previousRole: departingMembership.projectRole,
    newRole: departingMembership.projectRole,
    previousStatus: 'active',
    newStatus: 'removed',
    actorUserId: persona.userId,
    reason: trimmedReason,
    createdAt: nowIso,
  };

  return succeed({
    ...state,
    projectMemberships: updatedProjectMemberships,
    projectMembershipEvents: [...state.projectMembershipEvents, removalEvent],
    collaborativeTasks: updatedCollaborativeTasks,
    taskAssignments: [...newAssignmentRows, ...updatedAssignments],
    taskAuditLogs: [...newAuditEntries, ...state.taskAuditLogs],
    sequenceCounter: seq + 1,
    hasLocalEdits: true,
  });
}

function evaluateAction(state, action) {
  switch (action?.type) {
    case PREVIEW_ACTIONS.SET_PERSONA:
      return applySetPersona(state, action.payload);
    case PREVIEW_ACTIONS.RESET_PREVIEW_DATA:
      return applyResetPreviewData(state, action.payload);
    case PREVIEW_ACTIONS.CREATE_TASK_OR_REQUEST:
      return applyCreateTaskOrRequest(state, action.payload);
    case PREVIEW_ACTIONS.UPDATE_TASK:
      return applyUpdateTask(state, action.payload);
    case PREVIEW_ACTIONS.UPDATE_TASK_PROGRESS:
      return applyUpdateTaskProgress(state, action.payload);
    case PREVIEW_ACTIONS.REOPEN_TASK:
      return applyReopenTask(state, action.payload);
    case PREVIEW_ACTIONS.REASSIGN_TASK_DIRECT:
      return applyReassignTaskDirect(state, action.payload);
    case PREVIEW_ACTIONS.CREATE_PROJECT:
      return applyCreateProject(state, action.payload);
    case PREVIEW_ACTIONS.UPDATE_PROJECT:
      return applyUpdateProject(state, action.payload);
    case PREVIEW_ACTIONS.ADD_PROJECT_MEMBER:
      return applyAddProjectMember(state, action.payload);
    case PREVIEW_ACTIONS.APPOINT_PROJECT_LEADER:
      return applyAppointProjectLeader(state, action.payload);
    case PREVIEW_ACTIONS.REMOVE_PROJECT_MEMBER:
      return applyRemoveProjectMember(state, action.payload);
    default:
      return fail(state, 'Unsupported preview workspace action.');
  }
}

export function previewWorkspaceReducer(state, action) {
  const result = evaluateAction(state, action);
  return result.ok ? result.nextState : state;
}

export const PreviewWorkspaceContext = createContext(null);

export function PreviewWorkspaceProvider({ children }) {
  const [state, dispatch] = useReducer(
    previewWorkspaceReducer,
    undefined,
    () => createInitialPreviewWorkspaceState('team_member'),
  );

  const currentPersona = useMemo(() => resolveStatePersona(state), [state]);

  const projectsWithTeamName = useMemo(() => {
    const teamsById = new Map(state.teams.map((team) => [team.id, team]));
    return state.projects.map((project) => ({
      ...project,
      teamName: teamsById.get(project.teamId)?.name || '',
    }));
  }, [state.teams, state.projects]);

  const pendingRequestTypesByTaskId = useMemo(
    () => buildPendingRequestTypesByTaskId(state.requests),
    [state.requests],
  );

  const activeCollaborativeTasks = useMemo(
    () => state.collaborativeTasks.filter((task) => !task.isArchived),
    [state.collaborativeTasks],
  );

  const assignmentInvariant = useMemo(
    () =>
      validateCollaborativeTaskAssignments(
        activeCollaborativeTasks,
        state.taskAssignments,
      ),
    [activeCollaborativeTasks, state.taskAssignments],
  );

  const projectedCollaborativeTasks = useMemo(() => {
    const teamsById = new Map(state.teams.map((team) => [team.id, team]));
    const projectsById = new Map(
      state.projects.map((project) => [project.id, project]),
    );
    const usersById = new Map(
      state.usersCatalog.map((user) => [user.userId, user]),
    );

    return state.collaborativeTasks.map((task) => {
      const assignmentResult = getCurrentTaskAssignment(
        state.taskAssignments,
        task.id,
      );
      const currentAssignment = assignmentResult.ok
        ? assignmentResult.assignment
        : null;
      const assigneeUserId = currentAssignment
        ? currentAssignment.assigneeUserId
        : null;
      const assigneeUser = assigneeUserId
        ? usersById.get(assigneeUserId)
        : null;
      const project = task.projectId ? projectsById.get(task.projectId) : null;
      const team = teamsById.get(task.teamId);

      return {
        ...task,
        teamName: team?.name ?? task.teamName ?? '',
        projectName: project?.name ?? task.projectName ?? null,
        isProjectArchived: project?.status === PROJECT_STATUSES.ARCHIVED,
        assigneeId: assigneeUserId,
        assigneeName: assignmentResult.ok
          ? assigneeUser?.displayName || task.assigneeName || assigneeUserId
          : assignmentResult.count > 1
            ? 'Invalid (Multiple Assignees)'
            : 'Invalid (Unassigned)',
        currentAssignment,
        assignmentStatusOk: assignmentResult.ok,
        assignmentCount: assignmentResult.count,
        assignmentError: assignmentResult.error,
        pendingRequestTypes: pendingRequestTypesByTaskId[task.id] || [],
      };
    });
  }, [
    state.collaborativeTasks,
    state.taskAssignments,
    state.teams,
    state.projects,
    state.usersCatalog,
    pendingRequestTypesByTaskId,
  ]);

  const visibleSoloTasks = useMemo(
    () =>
      state.soloTasks.filter(
        (task) => task.ownerId === currentPersona.userId,
      ),
    [state.soloTasks, currentPersona.userId],
  );

  const visibleProjects = useMemo(
    () =>
      getVisibleProjects(
        projectsWithTeamName,
        currentPersona,
        state.teamMemberships,
        state.projectMemberships,
      ),
    [
      projectsWithTeamName,
      currentPersona,
      state.teamMemberships,
      state.projectMemberships,
    ],
  );

  const visibleCollaborativeTasks = useMemo(
    () =>
      getVisibleCollaborativeTasks(
        projectedCollaborativeTasks,
        currentPersona,
        state.teamMemberships,
        state.projectMemberships,
      ),
    [
      projectedCollaborativeTasks,
      currentPersona,
      state.teamMemberships,
      state.projectMemberships,
    ],
  );

  const eligibleTaskCreationProjects = useMemo(
    () =>
      getEligibleActiveProjectsForTaskCreation(
        projectsWithTeamName,
        currentPersona,
        state.teams,
        state.teamMemberships,
        state.projectMemberships,
      ),
    [
      projectsWithTeamName,
      currentPersona,
      state.teams,
      state.teamMemberships,
      state.projectMemberships,
    ],
  );

  const taskCreationScopes = useMemo(
    () => getTaskCreationScopes(currentPersona, eligibleTaskCreationProjects),
    [currentPersona, eligibleTaskCreationProjects],
  );

  const assigneePool = useMemo(() => {
    const activeProjectIds = new Set(
      state.projects
        .filter((project) => project.status === PROJECT_STATUSES.ACTIVE)
        .map((project) => project.id),
    );

    return state.usersCatalog.map((user) => {
      const activeTeamMembership = state.teamMemberships.find(
        (tm) =>
          tm.userId === user.userId &&
          tm.status === 'active' &&
          Boolean(getActiveTeam(state.teams, tm.teamId)),
      );
      const activeTeamId = activeTeamMembership?.teamId || null;
      const projectIds = activeTeamId
        ? state.projectMemberships
            .filter(
              (pm) =>
                pm.userId === user.userId &&
                pm.teamId === activeTeamId &&
                pm.status === 'active' &&
                activeProjectIds.has(pm.projectId),
            )
            .map((pm) => pm.projectId)
        : [];

      return {
        userId: user.userId,
        name: user.displayName,
        roleLabel: user.roleLabel,
        teamId: activeTeamId,
        projectIds,
      };
    });
  }, [
    state.usersCatalog,
    state.teamMemberships,
    state.projectMemberships,
    state.projects,
    state.teams,
  ]);

  const getProjectLeaderInfo = useCallback(
    (projectId) => getProjectLeaderState(state.projectMemberships, projectId),
    [state.projectMemberships],
  );

  const getTaskCurrentAssignment = useCallback(
    (taskId) => getCurrentTaskAssignment(state.taskAssignments, taskId),
    [state.taskAssignments],
  );

  const runAction = useCallback(
    (type, payload) => {
      const check = evaluateAction(state, { type, payload });
      if (!check.ok) {
        return { ok: false, error: check.error };
      }
      dispatch({ type, payload });
      return { ok: true, error: null };
    },
    [state],
  );

  const setPersona = useCallback(
    (personaId) => runAction(PREVIEW_ACTIONS.SET_PERSONA, { personaId }),
    [runAction],
  );

  const resetPreviewData = useCallback(
    (options) => runAction(PREVIEW_ACTIONS.RESET_PREVIEW_DATA, options),
    [runAction],
  );

  const createTaskOrRequest = useCallback(
    (payload) => runAction(PREVIEW_ACTIONS.CREATE_TASK_OR_REQUEST, payload),
    [runAction],
  );

  const updateTask = useCallback(
    (taskId, mode, updates) =>
      runAction(PREVIEW_ACTIONS.UPDATE_TASK, { taskId, mode, updates }),
    [runAction],
  );

  const updateTaskProgress = useCallback(
    (taskId, mode, progress) =>
      runAction(PREVIEW_ACTIONS.UPDATE_TASK_PROGRESS, {
        taskId,
        mode,
        progress,
      }),
    [runAction],
  );

  const reopenTask = useCallback(
    (taskId, mode, { progress, reason }) =>
      runAction(PREVIEW_ACTIONS.REOPEN_TASK, {
        taskId,
        mode,
        progress,
        reason,
      }),
    [runAction],
  );

  const reassignTaskDirect = useCallback(
    (payload) => runAction(PREVIEW_ACTIONS.REASSIGN_TASK_DIRECT, payload),
    [runAction],
  );

  const createProject = useCallback(
    (payload) => runAction(PREVIEW_ACTIONS.CREATE_PROJECT, payload),
    [runAction],
  );

  const updateProject = useCallback(
    (projectId, updates) =>
      runAction(PREVIEW_ACTIONS.UPDATE_PROJECT, { projectId, updates }),
    [runAction],
  );

  const addProjectMember = useCallback(
    (payload) => runAction(PREVIEW_ACTIONS.ADD_PROJECT_MEMBER, payload),
    [runAction],
  );

  const appointProjectLeader = useCallback(
    (payload) => runAction(PREVIEW_ACTIONS.APPOINT_PROJECT_LEADER, payload),
    [runAction],
  );

  const removeProjectMember = useCallback(
    (payload) => runAction(PREVIEW_ACTIONS.REMOVE_PROJECT_MEMBER, payload),
    [runAction],
  );

  const actions = useMemo(
    () => ({
      setPersona,
      resetPreviewData,
      createTaskOrRequest,
      updateTask,
      updateTaskProgress,
      reopenTask,
      reassignTaskDirect,
      createProject,
      updateProject,
      addProjectMember,
      appointProjectLeader,
      removeProjectMember,
    }),
    [
      setPersona,
      resetPreviewData,
      createTaskOrRequest,
      updateTask,
      updateTaskProgress,
      reopenTask,
      reassignTaskDirect,
      createProject,
      updateProject,
      addProjectMember,
      appointProjectLeader,
      removeProjectMember,
    ],
  );

  const value = useMemo(
    () => ({
      state,
      selectedPersonaId: state.selectedPersonaId,
      previewRoles: PREVIEW_ROLES,
      currentPersona,
      currentRole: currentPersona,
      teams: state.teams,
      usersCatalog: state.usersCatalog,
      teamMemberships: state.teamMemberships,
      coLeaderDelegations: state.coLeaderDelegations,
      projects: projectsWithTeamName,
      projectMemberships: state.projectMemberships,
      projectMembershipEvents: state.projectMembershipEvents,
      soloTasks: state.soloTasks,
      collaborativeTasks: projectedCollaborativeTasks,
      rawCollaborativeTasks: state.collaborativeTasks,
      taskAssignments: state.taskAssignments,
      requests: state.requests,
      taskAuditLogs: state.taskAuditLogs,
      sequenceCounter: state.sequenceCounter,
      hasLocalEdits: state.hasLocalEdits,
      visibleProjects,
      visibleSoloTasks,
      projectedCollaborativeTasks,
      visibleCollaborativeTasks,
      pendingRequestTypesByTaskId,
      eligibleTaskCreationProjects,
      taskCreationScopes,
      assigneePool,
      assignmentInvariant,
      getProjectLeaderInfo,
      getTaskCurrentAssignment,
      dispatch,
      actions,
      setPersona,
      resetPreviewData,
      createTaskOrRequest,
      updateTask,
      updateTaskProgress,
      reopenTask,
      reassignTaskDirect,
      createProject,
      updateProject,
      addProjectMember,
      appointProjectLeader,
      removeProjectMember,
    }),
    [
      state,
      currentPersona,
      projectsWithTeamName,
      projectedCollaborativeTasks,
      visibleProjects,
      visibleSoloTasks,
      visibleCollaborativeTasks,
      pendingRequestTypesByTaskId,
      eligibleTaskCreationProjects,
      taskCreationScopes,
      assigneePool,
      assignmentInvariant,
      getProjectLeaderInfo,
      getTaskCurrentAssignment,
      actions,
      setPersona,
      resetPreviewData,
      createTaskOrRequest,
      updateTask,
      updateTaskProgress,
      reopenTask,
      reassignTaskDirect,
      createProject,
      updateProject,
      addProjectMember,
      appointProjectLeader,
      removeProjectMember,
    ],
  );

  return (
    <PreviewWorkspaceContext.Provider value={value}>
      {children}
    </PreviewWorkspaceContext.Provider>
  );
}

export function usePreviewWorkspace() {
  const context = useContext(PreviewWorkspaceContext);
  if (!context) {
    throw new Error(
      'usePreviewWorkspace must be used within a PreviewWorkspaceProvider.',
    );
  }
  return context;
}
