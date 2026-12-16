import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeTaskWorkspaceMetrics,
  getPostMutationSyncPlan,
} from '../src/utils/taskMetrics.js';
import {
  canEditTask,
  canReopenTask,
  canUpdateTaskProgress,
  isTaskOverdue,
  TASK_STATUSES,
} from '../src/utils/taskPermissions.js';

test('computeTaskWorkspaceMetrics separates live Solo counts from preview Team/Project counts', () => {
  const soloTasks = [
    {
      id: 1,
      scopeType: 'solo',
      status: TASK_STATUSES.IN_PROGRESS,
      dueDate: '2026-12-10',
      isOverdue: true,
      isArchived: false,
    },
    {
      id: 2,
      scopeType: 'solo',
      status: TASK_STATUSES.COMPLETED,
      dueDate: '2026-12-10',
      isOverdue: false,
      isArchived: false,
    },
  ];

  const teamTasks = [
    {
      id: 'TSK-101',
      scopeType: 'team',
      status: TASK_STATUSES.PENDING,
      dueDate: '2026-12-01',
      isArchived: false,
    },
    {
      id: 'TSK-102',
      scopeType: 'project',
      status: TASK_STATUSES.IN_PROGRESS,
      dueDate: '2026-12-20',
      isArchived: false,
    },
  ];

  const metrics = computeTaskWorkspaceMetrics({
    soloTasks,
    teamTasks,
    pendingRequestCount: 4,
    todayDate: '2026-12-13',
  });

  assert.deepEqual(metrics.solo, {
    total: 2,
    pending: 0,
    inProgress: 1,
    completed: 1,
    overdue: 1,
  });

  assert.deepEqual(metrics.preview, {
    total: 2,
    pending: 1,
    inProgress: 1,
    completed: 0,
    overdue: 1,
  });

  assert.equal(metrics.pendingRequests, 4);
});

test('getPostMutationSyncPlan refreshes list after error state so refresh failures are never hidden', () => {
  assert.deepEqual(
    getPostMutationSyncPlan({
      hasAuthoritativeTask: true,
      wasArchiveMutation: false,
      previousSoloStatus: 'ready',
    }),
    { needsListRefresh: false, canMarkReadyDirectly: true },
  );

  assert.deepEqual(
    getPostMutationSyncPlan({
      hasAuthoritativeTask: true,
      wasArchiveMutation: false,
      previousSoloStatus: 'error',
    }),
    { needsListRefresh: true, canMarkReadyDirectly: false },
  );

  assert.deepEqual(
    getPostMutationSyncPlan({
      hasAuthoritativeTask: false,
      wasArchiveMutation: false,
      previousSoloStatus: 'ready',
    }),
    { needsListRefresh: true, canMarkReadyDirectly: false },
  );

  assert.deepEqual(
    getPostMutationSyncPlan({
      hasAuthoritativeTask: false,
      wasArchiveMutation: true,
      previousSoloStatus: 'ready',
    }),
    { needsListRefresh: false, canMarkReadyDirectly: true },
  );
});

test('taskPermissions handles live Solo numeric tasks and server-derived overdue flags safely', () => {
  const activeSoloTask = {
    id: 14,
    scopeType: 'solo',
    status: TASK_STATUSES.IN_PROGRESS,
    dueDate: '2026-12-13',
    isOverdue: true,
    isArchived: false,
  };
  const completedSoloTask = {
    ...activeSoloTask,
    status: TASK_STATUSES.COMPLETED,
    isOverdue: false,
  };
  const archivedSoloTask = {
    ...activeSoloTask,
    isArchived: true,
  };

  const previewPersona = { id: 'team_member', userId: 'u-tm-santos' };

  assert.equal(canEditTask(activeSoloTask, previewPersona, 'solo'), true);
  assert.equal(
    canUpdateTaskProgress(activeSoloTask, previewPersona, 'solo'),
    true,
  );
  assert.equal(canReopenTask(activeSoloTask, previewPersona, 'solo'), false);
  assert.equal(canReopenTask(completedSoloTask, previewPersona, 'solo'), true);

  assert.equal(canEditTask(archivedSoloTask, previewPersona, 'solo'), false);
  assert.equal(
    canUpdateTaskProgress(archivedSoloTask, previewPersona, 'solo'),
    false,
  );
  assert.equal(isTaskOverdue(activeSoloTask, '2026-12-12'), true);
  assert.equal(isTaskOverdue(archivedSoloTask, '2026-12-14'), false);
});
