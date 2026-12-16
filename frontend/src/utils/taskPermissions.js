/*
 * SmartTask My Tasks — UI Permission, Status & Visibility Helpers
 *
 * NOTE: These helpers govern local UI presentation for the illustrative
 * Preview Role Switcher only. Real authentication and authorization must
 * be enforced on the Express backend and Socket.IO server.
 */

export const TASK_STATUSES = {
  PENDING: 'pending',
  IN_PROGRESS: 'in_progress',
  COMPLETED: 'completed',
};

export const REQUEST_TYPES = {
  TASK_CREATION: 'task_creation',
  DEADLINE_PRIORITY_CHANGE: 'deadline_priority_change',
  TASK_DELETION: 'task_deletion',
  TASK_REASSIGNMENT: 'task_reassignment',
};

export const PREVIEW_ROLES = [
  {
    id: 'individual_user',
    label: 'Individual User',
    userId: 'u-solo',
    displayName: 'D. Morales',
    teamId: null,
    teamName: null,
    authorizedProjectIds: [],
    managedProjectIds: [],
    delegatedCategories: [],
    permissionSummary:
      'Full direct control over private Solo Workspace tasks. No team or project memberships.',
  },
  {
    id: 'team_member',
    label: 'Team Member',
    userId: 'u-tm-santos',
    displayName: 'M. Santos',
    teamId: 'team-core',
    teamName: 'Product Delivery Team',
    authorizedProjectIds: ['proj-core', 'proj-collab'],
    managedProjectIds: [],
    delegatedCategories: [],
    permissionSummary:
      'Full Solo control. Can update progress/status and reopen assigned team tasks (with reason), and submit creation, change, or deletion requests.',
  },
  {
    id: 'team_leader',
    label: 'Team Leader',
    userId: 'u-tl-rivera',
    displayName: 'A. Rivera',
    teamId: 'team-core',
    teamName: 'Product Delivery Team',
    authorizedProjectIds: ['proj-core', 'proj-data', 'proj-collab'],
    managedProjectIds: [],
    delegatedCategories: [],
    permissionSummary:
      'Full Solo control, direct management/editing/reopening of team tasks, and approval/override authority for Product Delivery Team requests (excluding own requests).',
  },
  {
    id: 'project_member',
    label: 'Project Member',
    userId: 'u-pm-patel',
    displayName: 'K. Patel',
    teamId: 'team-core',
    teamName: 'Product Delivery Team',
    authorizedProjectIds: ['proj-data'],
    managedProjectIds: [],
    delegatedCategories: [],
    permissionSummary:
      'Full Solo control. Active parent-team member scoped strictly to authorized project (Data Layer) with Team Member task permissions (progress/status & reopen on assigned tasks).',
  },
  {
    id: 'project_leader',
    label: 'Project Leader',
    userId: 'u-pl-chen',
    displayName: 'L. Chen',
    teamId: 'team-core',
    teamName: 'Product Delivery Team',
    authorizedProjectIds: ['proj-data', 'proj-collab'],
    managedProjectIds: ['proj-data', 'proj-collab'],
    delegatedCategories: [],
    permissionSummary:
      'Full Solo control. Active parent-team member and primary approver for task creation, deadline/priority change, and task deletion requests in active managed projects (Data Layer, Team Collaboration). Cannot directly edit official project definitions, directly reassign tasks, or approve reassignment requests.',
  },
  {
    id: 'co_leader',
    label: 'Authorized Co-Leader',
    userId: 'u-cl-reyes',
    displayName: 'J. Reyes',
    teamId: 'team-core',
    teamName: 'Product Delivery Team',
    authorizedProjectIds: ['proj-core', 'proj-collab'],
    managedProjectIds: [],
    delegatedCategories: ['workload_redistribution'],
    permissionSummary:
      'Full Solo control. Delegated approval authority in Product Delivery Team for Task Reassignment requests only with active workload_redistribution delegation (no direct reassignment, no self-approval). Updates progress/reopens only tasks assigned to them.',
  },
];

export function getPreviewRoleById(roleId) {
  return (
    PREVIEW_ROLES.find((role) => role.id === roleId) || PREVIEW_ROLES[0]
  );
}

export function getLocalTodayDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function isTaskOverdue(task, referenceDate = getLocalTodayDateString()) {
  if (!task || !task.dueDate || task.isArchived) {
    return false;
  }
  if (task.status === TASK_STATUSES.COMPLETED) {
    return false;
  }
  if (typeof task.isOverdue === 'boolean') {
    return task.isOverdue;
  }
  return task.dueDate < referenceDate;
}

export function deriveStatusFromProgress(progress) {
  if (progress <= 0) return TASK_STATUSES.PENDING;
  if (progress >= 100) return TASK_STATUSES.COMPLETED;
  return TASK_STATUSES.IN_PROGRESS;
}

export function getVisibleSoloTasks(soloTasks, user) {
  return soloTasks.filter((task) => task.ownerId === user.userId);
}

export function canViewTeamTask(task, user) {
  if (!task || !user || user.id === 'individual_user') {
    return false;
  }

  if (!user.teamId || task.teamId !== user.teamId) {
    return false;
  }

  if (user.id === 'team_leader') {
    return true;
  }

  if (user.id === 'project_leader') {
    return (
      Boolean(task.projectId) &&
      (user.managedProjectIds.includes(task.projectId) ||
        user.authorizedProjectIds.includes(task.projectId))
    );
  }

  if (user.id === 'project_member') {
    return (
      Boolean(task.projectId) &&
      user.authorizedProjectIds.includes(task.projectId)
    );
  }

  if (user.id === 'team_member' || user.id === 'co_leader') {
    if (task.scopeType === 'project' || Boolean(task.projectId)) {
      return (
        Boolean(task.projectId) &&
        user.authorizedProjectIds.includes(task.projectId)
      );
    }
    if (task.scopeType === 'team') {
      return true;
    }
    return false;
  }

  return false;
}

export function getVisibleTeamTasks(teamTasks, user) {
  return teamTasks.filter((task) => canViewTeamTask(task, user));
}

export function canEditTask(task, user, mode) {
  if (!task || task.isArchived || task.isProjectArchived) return false;

  if (mode === 'solo') {
    if ('ownerId' in task) {
      return Boolean(user) && task.ownerId === user.userId;
    }
    return task.scopeType === 'solo';
  }

  if (!user) return false;
  return user.id === 'team_leader' && task.teamId === user.teamId;
}

export function canUpdateTaskProgress(task, user, mode) {
  if (!task || task.isArchived || task.isProjectArchived) return false;

  if (mode === 'solo') {
    if ('ownerId' in task) {
      return Boolean(user) && task.ownerId === user.userId;
    }
    return task.scopeType === 'solo';
  }

  if (!user) return false;
  if (user.id === 'team_leader') {
    return task.teamId === user.teamId;
  }

  return canViewTeamTask(task, user) && task.assigneeId === user.userId;
}

export function canReopenTask(task, user, mode) {
  if (!task || task.status !== TASK_STATUSES.COMPLETED) {
    return false;
  }
  return canUpdateTaskProgress(task, user, mode);
}

export function canApproveRequest(request, user) {
  if (!request || !user || request.status !== 'pending') {
    return false;
  }

  // Approved Rule: No user may approve their own request.
  if (request.requesterId === user.userId) {
    return false;
  }

  if (user.id === 'team_leader') {
    return Boolean(user.teamId) && request.teamId === user.teamId;
  }

  if (user.id === 'project_leader') {
    const projectLeaderAllowedTypes = [
      REQUEST_TYPES.TASK_CREATION,
      REQUEST_TYPES.DEADLINE_PRIORITY_CHANGE,
      REQUEST_TYPES.TASK_DELETION,
    ];
    return (
      Boolean(user.teamId) &&
      request.teamId === user.teamId &&
      projectLeaderAllowedTypes.includes(request.requestType) &&
      Boolean(request.projectId) &&
      user.managedProjectIds.includes(request.projectId)
    );
  }

  if (user.id === 'co_leader') {
    if (request.requestType !== REQUEST_TYPES.TASK_REASSIGNMENT) {
      return false;
    }
    const hasWorkloadDelegation =
      Array.isArray(user.delegatedCategories) &&
      user.delegatedCategories.includes('workload_redistribution');
    if (!hasWorkloadDelegation) {
      return false;
    }
    const inTeamScope = Boolean(user.teamId) && request.teamId === user.teamId;
    if (!inTeamScope) {
      return false;
    }
    return request.projectId
      ? user.authorizedProjectIds.includes(request.projectId)
      : true;
  }

  return false;
}

export function canCancelRequest(request, user) {
  return (
    Boolean(request) &&
    request.status === 'pending' &&
    request.requesterId === user.userId
  );
}

export function getVisibleRequests(requests, user) {
  const awaitingDecision = [];
  const submittedByMe = [];

  for (const request of requests) {
    if (request.requesterId === user.userId) {
      submittedByMe.push(request);
      continue;
    }

    if (canApproveRequest(request, user)) {
      awaitingDecision.push(request);
    }
  }

  return {
    awaitingDecision,
    submittedByMe,
  };
}

export function getPrimaryActionMeta(activeTab, user) {
  if (activeTab === 'solo') {
    return {
      label: 'New Personal Task',
      canCreate: true,
      defaultScopeKey: 'solo',
      disabledReason: '',
    };
  }

  if (user.id === 'individual_user') {
    if (activeTab === 'requests') {
      return {
        label: 'New Personal Task',
        canCreate: true,
        defaultScopeKey: 'solo',
        disabledReason: '',
      };
    }

    return {
      label: 'Team Tasks Unavailable',
      canCreate: false,
      defaultScopeKey: 'solo',
      disabledReason:
        'Individual User accounts manage personal tasks in Solo Workspace only.',
    };
  }

  if (user.id === 'team_leader') {
    return {
      label: 'New Team / Project Task',
      canCreate: true,
      defaultScopeKey: `team:${user.teamId}`,
      disabledReason: '',
    };
  }

  if (user.id === 'project_member' || user.id === 'project_leader') {
    const firstProjectId = user.authorizedProjectIds[0] || '';
    return {
      label: 'Request Project Task',
      canCreate: Boolean(firstProjectId),
      defaultScopeKey: firstProjectId ? `project:${firstProjectId}` : 'solo',
      disabledReason: firstProjectId
        ? ''
        : 'No authorized project assigned for task creation requests.',
    };
  }

  return {
    label: 'Request Team Task',
    canCreate: true,
    defaultScopeKey: `team:${user.teamId}`,
    disabledReason: '',
  };
}

export function getTaskCreationScopes(user, projectCatalog = []) {
  const scopes = [
    {
      key: 'solo',
      label: 'Private Solo Workspace (Personal)',
      scopeLabel: 'Private Solo Workspace',
      scopeType: 'solo',
      mode: 'direct',
      teamId: null,
      teamName: null,
      projectId: null,
      projectName: null,
    },
  ];

  if (user.id === 'individual_user') {
    return scopes;
  }

  if (user.id === 'team_leader') {
    scopes.push({
      key: `team:${user.teamId}`,
      label: `${user.teamName} (Team Task — Direct)`,
      scopeLabel: user.teamName,
      scopeType: 'team',
      mode: 'direct',
      teamId: user.teamId,
      teamName: user.teamName,
      projectId: null,
      projectName: null,
    });

    for (const project of projectCatalog) {
      if (project.status === 'archived') {
        continue;
      }
      if (project.teamId === user.teamId) {
        scopes.push({
          key: `project:${project.id}`,
          label: `${project.name} (Project Task — Direct)`,
          scopeLabel: `${project.name} (Project)`,
          scopeType: 'project',
          mode: 'direct',
          teamId: project.teamId,
          teamName: project.teamName,
          projectId: project.id,
          projectName: project.name,
        });
      }
    }

    return scopes;
  }

  if (user.id === 'team_member' || user.id === 'co_leader') {
    scopes.push({
      key: `team:${user.teamId}`,
      label: `${user.teamName} (Team Creation Request)`,
      scopeLabel: user.teamName,
      scopeType: 'team',
      mode: 'request',
      teamId: user.teamId,
      teamName: user.teamName,
      projectId: null,
      projectName: null,
    });

    for (const project of projectCatalog) {
      if (project.status === 'archived') {
        continue;
      }
      if (
        project.teamId === user.teamId &&
        user.authorizedProjectIds.includes(project.id)
      ) {
        scopes.push({
          key: `project:${project.id}`,
          label: `${project.name} (Project Creation Request)`,
          scopeLabel: `${project.name} (Project)`,
          scopeType: 'project',
          mode: 'request',
          teamId: project.teamId,
          teamName: project.teamName,
          projectId: project.id,
          projectName: project.name,
        });
      }
    }

    return scopes;
  }

  if (user.id === 'project_member' || user.id === 'project_leader') {
    for (const project of projectCatalog) {
      if (project.status === 'archived') {
        continue;
      }
      if (
        Boolean(user.teamId) &&
        project.teamId === user.teamId &&
        user.authorizedProjectIds.includes(project.id)
      ) {
        scopes.push({
          key: `project:${project.id}`,
          label: `${project.name} (Project Creation Request)`,
          scopeLabel: `${project.name} (Project)`,
          scopeType: 'project',
          mode: 'request',
          teamId: project.teamId,
          teamName: project.teamName,
          projectId: project.id,
          projectName: project.name,
        });
      }
    }

    return scopes;
  }

  return scopes;
}

export function getEligibleAssigneesForScope(scope, assigneePool = []) {
  if (!scope || scope.mode !== 'direct' || scope.scopeType === 'solo') {
    return [];
  }

  if (scope.scopeType === 'project' && scope.projectId) {
    return assigneePool.filter((member) =>
      member.projectIds.includes(scope.projectId),
    );
  }

  if (scope.scopeType === 'team' && scope.teamId) {
    return assigneePool.filter((member) => member.teamId === scope.teamId);
  }

  return [];
}

export function getSoloTaskActionLabel() {
  return 'Open Details';
}

export function getTeamTaskActionLabel(task, user) {
  if (user.id === 'team_leader') {
    return 'Manage Task';
  }

  if (task.assigneeId === user.userId) {
    return task.status === TASK_STATUSES.COMPLETED
      ? 'View / Reopen'
      : 'Update Progress';
  }

  return 'View Details';
}
