import { isTaskOverdue, TASK_STATUSES } from './taskPermissions.js';

export function computeTaskWorkspaceMetrics({
  soloTasks = [],
  teamTasks = [],
  pendingRequestCount = 0,
  todayDate,
}) {
  const summarize = (list) => {
    let pending = 0;
    let inProgress = 0;
    let completed = 0;
    let overdue = 0;

    for (const task of list) {
      if (task.status === TASK_STATUSES.PENDING) pending += 1;
      else if (task.status === TASK_STATUSES.IN_PROGRESS) inProgress += 1;
      else if (task.status === TASK_STATUSES.COMPLETED) completed += 1;

      if (isTaskOverdue(task, todayDate)) {
        overdue += 1;
      }
    }

    return {
      total: list.length,
      pending,
      inProgress,
      completed,
      overdue,
    };
  };

  return {
    solo: summarize(soloTasks),
    preview: summarize(teamTasks),
    pendingRequests: pendingRequestCount,
  };
}

/**
 * Determines how Solo Workspace list error state should update after a
 * successful Solo task mutation without hiding a genuine refresh failure.
 */
export function getPostMutationSyncPlan({
  hasAuthoritativeTask,
  wasArchiveMutation = false,
  previousSoloStatus,
}) {
  if (!hasAuthoritativeTask && !wasArchiveMutation) {
    return {
      needsListRefresh: true,
      canMarkReadyDirectly: false,
    };
  }

  if (previousSoloStatus === 'error') {
    return {
      needsListRefresh: true,
      canMarkReadyDirectly: false,
    };
  }

  return {
    needsListRefresh: false,
    canMarkReadyDirectly: true,
  };
}
