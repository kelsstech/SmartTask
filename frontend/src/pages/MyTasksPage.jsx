import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Badge from '../components/Badge.jsx';
import Button from '../components/Button.jsx';
import EmptyState from '../components/EmptyState.jsx';
import Icon from '../components/Icon.jsx';
import SectionCard from '../components/SectionCard.jsx';
import StatCard from '../components/StatCard.jsx';
import RequestsQueue from '../components/tasks/RequestsQueue.jsx';
import TaskDetailDrawer from '../components/tasks/TaskDetailDrawer.jsx';
import TaskFormModal from '../components/tasks/TaskFormModal.jsx';
import TaskList from '../components/tasks/TaskList.jsx';
import TaskToolbar from '../components/tasks/TaskToolbar.jsx';
import { usePreviewWorkspace } from '../contexts/PreviewWorkspaceContext.jsx';
import { useAuth } from '../hooks/useAuth.js';
import {
  archiveSoloTask,
  completeSoloTask,
  createSoloTask,
  listSoloTasks,
  reopenSoloTask,
  updateSoloTask,
  updateSoloTaskProgress,
} from '../services/soloTaskService.js';
import { isPreviewModulesEnabled } from '../utils/navigationConfig.js';
import {
  computeTaskWorkspaceMetrics,
  getPostMutationSyncPlan,
} from '../utils/taskMetrics.js';
import {
  getLocalTodayDateString,
  getPrimaryActionMeta,
  getVisibleRequests,
  isTaskOverdue,
  PREVIEW_ROLES,
} from '../utils/taskPermissions.js';
import './MyTasksPage.css';

const PRIORITY_WEIGHT = {
  high: 3,
  medium: 2,
  low: 1,
};

function compareDueDates(aDate, bDate, direction = 'asc') {
  if (!aDate && !bDate) return 0;
  if (!aDate) return 1;
  if (!bDate) return -1;
  return direction === 'desc'
    ? bDate.localeCompare(aDate)
    : aDate.localeCompare(bDate);
}

function filterAndSortTasks(tasks, filters, todayDate) {
  const query = filters.searchQuery.trim().toLowerCase();

  const filtered = tasks.filter((task) => {
    if (query) {
      const matchesTitle = String(task.title || '')
        .toLowerCase()
        .includes(query);
      const matchesId = String(task.id ?? '')
        .toLowerCase()
        .includes(query);
      if (!matchesTitle && !matchesId) return false;
    }

    if (
      filters.statusFilter !== 'all' &&
      task.status !== filters.statusFilter
    ) {
      return false;
    }

    if (
      filters.priorityFilter !== 'all' &&
      task.priority !== filters.priorityFilter
    ) {
      return false;
    }

    if (filters.deadlineFilter !== 'all') {
      if (filters.deadlineFilter === 'overdue' && !isTaskOverdue(task, todayDate)) {
        return false;
      }
      if (filters.deadlineFilter === 'has_deadline' && !task.dueDate) {
        return false;
      }
      if (filters.deadlineFilter === 'no_deadline' && Boolean(task.dueDate)) {
        return false;
      }
    }

    if (filters.scopeFilter !== 'all') {
      if (filters.scopeFilter === 'team-only') {
        if (task.scopeType !== 'team') return false;
      } else if (task.projectId !== filters.scopeFilter) {
        return false;
      }
    }

    return true;
  });

  return [...filtered].sort((a, b) => {
    switch (filters.sortBy) {
      case 'due_desc':
        return compareDueDates(a.dueDate, b.dueDate, 'desc');
      case 'priority_desc':
        return (
          (PRIORITY_WEIGHT[b.priority] || 0) -
          (PRIORITY_WEIGHT[a.priority] || 0)
        );
      case 'progress_desc':
        return (b.progress || 0) - (a.progress || 0);
      case 'updated_desc':
        return (b.updatedAt || '').localeCompare(a.updatedAt || '');
      case 'due_asc':
      default:
        return compareDueDates(a.dueDate, b.dueDate, 'asc');
    }
  });
}

function upsertTaskRecord(list, updatedTask) {
  const exists = list.some((item) => item.id === updatedTask.id);
  if (!exists) {
    return [updatedTask, ...list];
  }
  return list.map((item) => (item.id === updatedTask.id ? updatedTask : item));
}

function formatTaskRef(taskId) {
  return typeof taskId === 'number' ? `#${taskId}` : String(taskId);
}

function MyTasksPage() {
  const { refreshSession } = useAuth();
  const {
    selectedPersonaId,
    previewRoles,
    currentPersona: currentRole,
    eligibleTaskCreationProjects,
    assigneePool,
    visibleCollaborativeTasks: visibleTeamTasks,
    requests,
    sequenceCounter,
    hasLocalEdits,
    assignmentInvariant,
    setPersona,
    resetPreviewData,
    createTaskOrRequest,
    updateTask,
    updateTaskProgress,
    reopenTask,
  } = usePreviewWorkspace();

  const [activeTab, setActiveTab] = useState('solo');
  const previewModulesEnabled = isPreviewModulesEnabled();
  const effectiveTab = previewModulesEnabled ? activeTab : 'solo';
  const effectiveRole = previewModulesEnabled ? currentRole : PREVIEW_ROLES[0];
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [selectedTaskRef, setSelectedTaskRef] = useState(null);
  const [actionFeedback, setActionFeedback] = useState(null);

  const [soloTasks, setSoloTasks] = useState([]);
  const [soloWorkspace, setSoloWorkspace] = useState(null);
  const [soloStatus, setSoloStatus] = useState('loading');
  const [soloError, setSoloError] = useState('');

  const [isCreateSubmitting, setIsCreateSubmitting] = useState(false);
  const [createSubmitError, setCreateSubmitError] = useState('');
  const [isDrawerMutating, setIsDrawerMutating] = useState(false);
  const [drawerActionError, setDrawerActionError] = useState('');

  const isCreateSubmittingRef = useRef(false);
  const isDrawerMutatingRef = useRef(false);
  const soloStatusRef = useRef('loading');
  const unauthorizedSyncInFlightRef = useRef(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [priorityFilter, setPriorityFilter] = useState('all');
  const [deadlineFilter, setDeadlineFilter] = useState('all');
  const [scopeFilter, setScopeFilter] = useState('all');
  const [sortBy, setSortBy] = useState('due_asc');

  const todayDate = getLocalTodayDateString();

  useEffect(() => {
    soloStatusRef.current = soloStatus;
  }, [soloStatus]);

  const syncUnauthorizedSession = useCallback(async () => {
    if (unauthorizedSyncInFlightRef.current) {
      return;
    }
    unauthorizedSyncInFlightRef.current = true;
    try {
      await refreshSession();
    } finally {
      unauthorizedSyncInFlightRef.current = false;
    }
  }, [refreshSession]);

  useEffect(() => {
    let ignore = false;

    const loadInitialSoloTasks = async () => {
      const res = await listSoloTasks();
      if (ignore) return;

      if (res.ok) {
        setSoloWorkspace(res.data?.workspace || null);
        setSoloTasks(Array.isArray(res.data?.tasks) ? res.data.tasks : []);
        setSoloStatus('ready');
        setSoloError('');
      } else {
        setSoloStatus('error');
        setSoloError(res.message || 'Unable to load Solo Workspace tasks.');
        if (res.status === 401) {
          syncUnauthorizedSession();
        }
      }
    };

    loadInitialSoloTasks();

    return () => {
      ignore = true;
    };
  }, [syncUnauthorizedSession]);

  const refreshSoloTasks = useCallback(async () => {
    setSoloStatus('loading');
    setSoloError('');
    const res = await listSoloTasks();
    if (res.ok) {
      setSoloWorkspace(res.data?.workspace || null);
      setSoloTasks(Array.isArray(res.data?.tasks) ? res.data.tasks : []);
      setSoloStatus('ready');
      setSoloError('');
      return true;
    }

    setSoloStatus('error');
    setSoloError(res.message || 'Unable to load Solo Workspace tasks.');
    if (res.status === 401) {
      await syncUnauthorizedSession();
    }
    return false;
  }, [syncUnauthorizedSession]);

  const finalizeSoloMutationSuccess = useCallback(
    async ({ updatedTask = null, archivedTaskId = null }) => {
      if (updatedTask) {
        setSoloTasks((prev) => upsertTaskRecord(prev, updatedTask));
      } else if (archivedTaskId !== null) {
        setSoloTasks((prev) =>
          prev.filter((item) => item.id !== archivedTaskId),
        );
      }

      const syncPlan = getPostMutationSyncPlan({
        hasAuthoritativeTask: Boolean(updatedTask),
        wasArchiveMutation: archivedTaskId !== null,
        previousSoloStatus: soloStatusRef.current,
      });

      if (syncPlan.needsListRefresh) {
        await refreshSoloTasks();
      } else if (syncPlan.canMarkReadyDirectly) {
        setSoloStatus('ready');
        setSoloError('');
      }
    },
    [refreshSoloTasks],
  );

  const handleCloseCreateModal = useCallback(() => {
    if (!isCreateSubmittingRef.current) {
      setCreateSubmitError('');
      setIsCreateModalOpen(false);
    }
  }, []);

  const handleCloseDetailDrawer = useCallback(() => {
    if (!isDrawerMutatingRef.current) {
      setDrawerActionError('');
      setSelectedTaskRef(null);
    }
  }, []);

  const handleCreateScopeChange = useCallback(() => {
    setCreateSubmitError('');
  }, []);

  const selectedTask = useMemo(() => {
    if (!selectedTaskRef) return null;
    const pool = selectedTaskRef.mode === 'solo' ? soloTasks : visibleTeamTasks;
    return pool.find((task) => task.id === selectedTaskRef.id) || null;
  }, [selectedTaskRef, soloTasks, visibleTeamTasks]);

  const { awaitingDecision, submittedByMe } = useMemo(
    () => getVisibleRequests(requests, effectiveRole),
    [requests, effectiveRole],
  );

  const pendingRequestCount = useMemo(() => {
    const pendingSubmitted = submittedByMe.filter(
      (req) => req.status === 'pending',
    ).length;
    return awaitingDecision.length + pendingSubmitted;
  }, [awaitingDecision, submittedByMe]);

  const workspaceMetrics = useMemo(
    () =>
      computeTaskWorkspaceMetrics({
        soloTasks,
        teamTasks: visibleTeamTasks,
        pendingRequestCount,
        todayDate,
      }),
    [soloTasks, visibleTeamTasks, pendingRequestCount, todayDate],
  );

  const teamScopeOptions = useMemo(() => {
    const options = [];
    const seenProjects = new Set();
    let hasTeamWideTask = false;

    for (const task of visibleTeamTasks) {
      if (task.scopeType === 'team') {
        hasTeamWideTask = true;
      } else if (task.projectId && !seenProjects.has(task.projectId)) {
        seenProjects.add(task.projectId);
        options.push({
          value: task.projectId,
          label: task.projectName,
        });
      }
    }

    if (hasTeamWideTask) {
      options.unshift({
        value: 'team-only',
        label: currentRole.teamName || 'Team Tasks',
      });
    }

    return options;
  }, [visibleTeamTasks, currentRole.teamName]);

  const currentBaseTasks =
    effectiveTab === 'solo' ? soloTasks : visibleTeamTasks;

  const filteredTasks = useMemo(
    () =>
      filterAndSortTasks(
        currentBaseTasks,
        {
          searchQuery,
          statusFilter,
          priorityFilter,
          deadlineFilter,
          scopeFilter: effectiveTab === 'team' ? scopeFilter : 'all',
          sortBy,
        },
        todayDate,
      ),
    [
      currentBaseTasks,
      searchQuery,
      statusFilter,
      priorityFilter,
      deadlineFilter,
      effectiveTab,
      scopeFilter,
      sortBy,
      todayDate,
    ],
  );

  const hasActiveFilters =
    searchQuery.trim() !== '' ||
    statusFilter !== 'all' ||
    priorityFilter !== 'all' ||
    deadlineFilter !== 'all' ||
    (effectiveTab === 'team' && scopeFilter !== 'all') ||
    sortBy !== 'due_asc';

  const resetFilters = () => {
    setSearchQuery('');
    setStatusFilter('all');
    setPriorityFilter('all');
    setDeadlineFilter('all');
    setScopeFilter('all');
    setSortBy('due_asc');
  };

  const handlePersonaChange = (personaId) => {
    setPersona(personaId);
    setScopeFilter('all');
    if (selectedTaskRef?.mode === 'team') {
      setSelectedTaskRef(null);
    }
    setActionFeedback(null);
  };

  const handleResetPreviewData = () => {
    resetPreviewData({ preservePersona: true });
    if (selectedTaskRef?.mode === 'team') {
      setSelectedTaskRef(null);
    }
    resetFilters();
    setActionFeedback({
      variant: 'blue',
      title: 'Local Preview Data Restored',
      message:
        'Team, project, and request preview data have been reset to the illustrative baseline. Your Solo Workspace tasks are unaffected.',
      showRequestsLink: false,
    });
  };

  const handleCreateTaskOrRequest = async ({
    scope,
    title,
    description,
    priority,
    dueDate,
    assignee,
    requesterReason,
  }) => {
    if (isCreateSubmittingRef.current) {
      return { ok: false };
    }

    if (scope.scopeType === 'solo') {
      isCreateSubmittingRef.current = true;
      setIsCreateSubmitting(true);
      setCreateSubmitError('');

      try {
        const res = await createSoloTask({
          title,
          description,
          priority,
          dueDate,
        });

        if (!res.ok) {
          if (res.status === 401) {
            await syncUnauthorizedSession();
          }
          const errorMessage =
            res.message || 'Unable to create Solo task. Please try again.';
          setCreateSubmitError(errorMessage);
          return { ok: false, error: errorMessage };
        }

        const createdTask = res.data?.task || null;
        await finalizeSoloMutationSuccess({ updatedTask: createdTask });

        setCreateSubmitError('');
        setIsCreateModalOpen(false);
        setActiveTab('solo');
        setActionFeedback({
          variant: 'green',
          title: `Personal Task Created (${formatTaskRef(createdTask?.id ?? '')})`,
          message: `"${title}" was saved to your Solo Workspace.`,
          showRequestsLink: false,
        });
        return { ok: true };
      } finally {
        isCreateSubmittingRef.current = false;
        setIsCreateSubmitting(false);
      }
    }

    const nextIdNumber = sequenceCounter;
    const result = createTaskOrRequest({
      scope,
      title,
      description,
      priority,
      dueDate,
      assignee,
      requesterReason,
    });

    if (!result.ok) {
      setCreateSubmitError(
        result.error || 'Unable to complete the action in local preview state.',
      );
      return { ok: false, error: result.error };
    }

    setCreateSubmitError('');
    setIsCreateModalOpen(false);

    if (scope.mode === 'direct') {
      setActiveTab('team');
      setActionFeedback({
        variant: 'green',
        title: `Official Task Created (TSK-${nextIdNumber})`,
        message: `"${title}" was added to ${scope.scopeLabel} and assigned to ${assignee.name} in local preview state (not saved to MySQL).`,
        showRequestsLink: false,
      });
      return { ok: true };
    }

    setActionFeedback({
      variant: 'green',
      title: `Task Creation Request Submitted (REQ-${nextIdNumber})`,
      message: `"${title}" is recorded as Pending Review under ${scope.scopeLabel} in local preview state. It will not appear as an official task until approved.`,
      showRequestsLink: previewModulesEnabled && effectiveTab !== 'requests',
    });
    return { ok: true };
  };

  const handleSaveTaskEdit = async (taskId, mode, updates) => {
    if (isDrawerMutatingRef.current) {
      return { ok: false };
    }

    if (mode === 'solo') {
      isDrawerMutatingRef.current = true;
      setIsDrawerMutating(true);
      setDrawerActionError('');

      try {
        const res = await updateSoloTask(taskId, updates);

        if (!res.ok) {
          if (res.status === 401) {
            await syncUnauthorizedSession();
          }
          const message = res.message || 'Unable to update task details.';
          setDrawerActionError(message);
          return { ok: false, error: message };
        }

        await finalizeSoloMutationSuccess({ updatedTask: res.data?.task || null });
        setActionFeedback({
          variant: 'green',
          title: `Task Updated (${formatTaskRef(taskId)})`,
          message: 'Task details were saved to your Solo Workspace.',
          showRequestsLink: false,
        });
        return { ok: true };
      } finally {
        isDrawerMutatingRef.current = false;
        setIsDrawerMutating(false);
      }
    }

    const result = updateTask(taskId, mode, updates);
    if (!result.ok) {
      setActionFeedback({
        variant: 'blue',
        title: 'Task Update Blocked',
        message: result.error,
        showRequestsLink: false,
      });
      return { ok: false, error: result.error };
    }

    setActionFeedback({
      variant: 'green',
      title: `Task Updated (${taskId})`,
      message:
        'Task details were updated in local preview state only (not saved to MySQL).',
      showRequestsLink: false,
    });
    return { ok: true };
  };

  const handleSaveTaskProgress = async (taskId, mode, nextProgress) => {
    if (isDrawerMutatingRef.current) {
      return { ok: false };
    }

    if (mode === 'solo') {
      const clampedProgress = Math.max(
        0,
        Math.min(99, Math.round(Number(nextProgress))),
      );
      isDrawerMutatingRef.current = true;
      setIsDrawerMutating(true);
      setDrawerActionError('');

      try {
        const res = await updateSoloTaskProgress(taskId, clampedProgress);

        if (!res.ok) {
          if (res.status === 401) {
            await syncUnauthorizedSession();
          }
          const message = res.message || 'Unable to update task progress.';
          setDrawerActionError(message);
          return { ok: false, error: message };
        }

        await finalizeSoloMutationSuccess({ updatedTask: res.data?.task || null });
        const nextStatusLabel = clampedProgress <= 0 ? 'Pending' : 'In Progress';
        setActionFeedback({
          variant: 'green',
          title: `Progress Saved (${formatTaskRef(taskId)})`,
          message: `Progress updated to ${clampedProgress}% (${nextStatusLabel}) in your Solo Workspace.`,
          showRequestsLink: false,
        });
        return { ok: true };
      } finally {
        isDrawerMutatingRef.current = false;
        setIsDrawerMutating(false);
      }
    }

    const result = updateTaskProgress(taskId, mode, nextProgress);
    if (!result.ok) {
      setActionFeedback({
        variant: 'blue',
        title: 'Progress Update Blocked',
        message: result.error,
        showRequestsLink: false,
      });
      return { ok: false, error: result.error };
    }

    const clampedProgress = Math.max(0, Math.min(100, Math.round(nextProgress)));
    const nextStatusLabel =
      clampedProgress >= 100
        ? 'Completed'
        : clampedProgress <= 0
          ? 'Pending'
          : 'In Progress';

    setActionFeedback({
      variant: 'green',
      title: `Progress Saved (${taskId})`,
      message:
        clampedProgress >= 100
          ? `Task marked Completed (100%) by ${currentRole.displayName} in local preview state.`
          : `Progress updated to ${clampedProgress}% (${nextStatusLabel}) in local preview state.`,
      showRequestsLink: false,
    });
    return { ok: true };
  };

  const handleCompleteTask = async (taskId, mode) => {
    if (isDrawerMutatingRef.current) {
      return { ok: false };
    }

    if (mode !== 'solo') {
      return { ok: false };
    }

    isDrawerMutatingRef.current = true;
    setIsDrawerMutating(true);
    setDrawerActionError('');

    try {
      const res = await completeSoloTask(taskId);

      if (!res.ok) {
        if (res.status === 401) {
          await syncUnauthorizedSession();
        }
        const message = res.message || 'Unable to mark task complete.';
        setDrawerActionError(message);
        return { ok: false, error: message };
      }

      await finalizeSoloMutationSuccess({ updatedTask: res.data?.task || null });
      setActionFeedback({
        variant: 'green',
        title: `Task Completed (${formatTaskRef(taskId)})`,
        message: 'Task marked Completed (100%) and completion history recorded.',
        showRequestsLink: false,
      });
      return { ok: true };
    } finally {
      isDrawerMutatingRef.current = false;
      setIsDrawerMutating(false);
    }
  };

  const handleReopenTask = async (taskId, mode, { progress, reason }) => {
    if (isDrawerMutatingRef.current) {
      return { ok: false };
    }

    if (mode === 'solo') {
      const clampedProgress = Math.max(
        1,
        Math.min(99, Math.round(Number(progress))),
      );
      isDrawerMutatingRef.current = true;
      setIsDrawerMutating(true);
      setDrawerActionError('');

      try {
        const res = await reopenSoloTask(taskId, {
          progress: clampedProgress,
          reason,
        });

        if (!res.ok) {
          if (res.status === 401) {
            await syncUnauthorizedSession();
          }
          const message = res.message || 'Unable to reopen task.';
          setDrawerActionError(message);
          return { ok: false, error: message };
        }

        await finalizeSoloMutationSuccess({ updatedTask: res.data?.task || null });
        setActionFeedback({
          variant: 'green',
          title: `Task Reopened (${formatTaskRef(taskId)})`,
          message: `Status changed to In Progress (${clampedProgress}%) with completion and reopen history preserved.`,
          showRequestsLink: false,
        });
        return { ok: true };
      } finally {
        isDrawerMutatingRef.current = false;
        setIsDrawerMutating(false);
      }
    }

    const result = reopenTask(taskId, mode, { progress, reason });
    if (!result.ok) {
      setActionFeedback({
        variant: 'blue',
        title: 'Task Reopen Blocked',
        message: result.error,
        showRequestsLink: false,
      });
      return { ok: false, error: result.error };
    }

    const clampedProgress = Math.max(1, Math.min(99, Math.round(progress)));
    setActionFeedback({
      variant: 'green',
      title: `Task Reopened (${taskId})`,
      message: `Status changed to In Progress (${clampedProgress}%) by ${currentRole.displayName} with completion history preserved (local preview only).`,
      showRequestsLink: false,
    });
    return { ok: true };
  };

  const handleArchiveTask = async (taskId, mode) => {
    if (isDrawerMutatingRef.current) {
      return { ok: false };
    }

    if (mode !== 'solo') {
      return { ok: false };
    }

    isDrawerMutatingRef.current = true;
    setIsDrawerMutating(true);
    setDrawerActionError('');

    try {
      const res = await archiveSoloTask(taskId);

      if (!res.ok) {
        if (res.status === 401) {
          await syncUnauthorizedSession();
        }
        const message = res.message || 'Unable to archive task.';
        setDrawerActionError(message);
        return { ok: false, error: message };
      }

      await finalizeSoloMutationSuccess({ archivedTaskId: taskId });
      setSelectedTaskRef(null);
      setDrawerActionError('');
      setActionFeedback({
        variant: 'green',
        title: `Task Archived (${formatTaskRef(taskId)})`,
        message: 'The task was archived and removed from your active list.',
        showRequestsLink: false,
      });
      return { ok: true };
    } finally {
      isDrawerMutatingRef.current = false;
      setIsDrawerMutating(false);
    }
  };

  const primaryAction = getPrimaryActionMeta(effectiveTab, effectiveRole);
  const isPreviewTab = previewModulesEnabled && effectiveTab !== 'solo';

  return (
    <div className="st-my-tasks">
      <div className="st-my-tasks__header">
        <div>
          <h1 className="st-my-tasks__title">My Tasks</h1>
          <p className="st-my-tasks__subtitle">
            {previewModulesEnabled
              ? 'Manage personal Solo Workspace tasks saved to your account, inspect and update preview team and project tasks, and review permission-scoped request queues.'
              : 'Manage your personal Solo Workspace tasks, track progress, and preserve completion and reopen history.'}
          </p>
        </div>

        <div className="st-my-tasks__header-actions">
          <Button
            variant="primary"
            size="md"
            disabled={!primaryAction.canCreate}
            title={primaryAction.disabledReason || undefined}
            onClick={() => {
              setCreateSubmitError('');
              setIsCreateModalOpen(true);
            }}
          >
            <Icon name="plus" size={16} />
            <span>{primaryAction.label}</span>
          </Button>
        </div>
      </div>

      {isPreviewTab ? (
        <div className="st-my-tasks__notice" role="status">
          <div className="st-my-tasks__notice-main">
            <span className="st-my-tasks__notice-icon" aria-hidden="true">
              <Icon name="info" size={16} />
            </span>
            <div>
              <strong>Team &amp; Request Preview Mode:</strong> Team &amp; Project
              tasks and Requests &amp; Approvals use local browser preview state
              only and are <strong>not</strong> saved to MySQL. Your Solo
              Workspace tasks are saved directly to your account.
            </div>
          </div>

          <Button
            variant="secondary"
            size="sm"
            disabled={!hasLocalEdits && !hasActiveFilters}
            onClick={handleResetPreviewData}
          >
            <Icon name="refresh" size={14} />
            <span>Reset Local Preview Data</span>
          </Button>
        </div>
      ) : null}

      {isPreviewTab && !assignmentInvariant.ok ? (
        <div className="st-my-tasks__notice" role="alert">
          <div className="st-my-tasks__notice-main">
            <span className="st-my-tasks__notice-icon" aria-hidden="true">
              <Icon name="risk" size={16} />
            </span>
            <div>
              <strong>Task Assignment Invariant Violation:</strong>{' '}
              {assignmentInvariant.violations
                .map((violation) => violation.error)
                .join(' ')}
            </div>
          </div>
        </div>
      ) : null}

      {actionFeedback ? (
        <div
          className={`st-my-tasks__feedback st-my-tasks__feedback--${actionFeedback.variant}`}
          role={actionFeedback.variant === 'red' ? 'alert' : 'status'}
        >
          <div className="st-my-tasks__feedback-main">
            <Icon
              name={
                actionFeedback.variant === 'green'
                  ? 'check'
                  : actionFeedback.variant === 'red'
                    ? 'risk'
                    : 'info'
              }
              size={16}
            />
            <div>
              <strong>{actionFeedback.title}:</strong> {actionFeedback.message}
            </div>
          </div>
          <div className="st-my-tasks__feedback-actions">
            {actionFeedback.showRequestsLink ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setActiveTab('requests')}
              >
                View Requests & Approvals
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setActionFeedback(null)}
              aria-label="Dismiss feedback notice"
            >
              Dismiss
            </Button>
          </div>
        </div>
      ) : null}

      {isPreviewTab ? (
        <section
          className="st-role-switcher"
          aria-label="Local UI Preview Role Switcher"
        >
          <div className="st-role-switcher__top">
            <div className="st-role-switcher__heading">
              <span className="st-role-switcher__title">
                UI Preview Role Switcher
              </span>
              <Badge variant="neutral">Illustrative Only · Not Security</Badge>
              {hasLocalEdits ? (
                <Badge variant="amber">Local Preview Modified</Badge>
              ) : null}
            </div>
            <span className="st-role-switcher__persona">
              Active Sample Persona: <strong>{currentRole.displayName}</strong> (
              {currentRole.label})
            </span>
          </div>

          <div
            className="st-role-switcher__pills"
            role="group"
            aria-label="Select preview role"
          >
            {previewRoles.map((role) => {
              const isSelected = role.id === selectedPersonaId;
              return (
                <button
                  key={role.id}
                  type="button"
                  className={`st-role-pill ${
                    isSelected ? 'st-role-pill--active' : ''
                  }`}
                  aria-pressed={isSelected}
                  onClick={() => handlePersonaChange(role.id)}
                >
                  {role.label}
                </button>
              );
            })}
          </div>

          <p className="st-role-switcher__summary">
            {currentRole.permissionSummary}
          </p>
        </section>
      ) : null}

      <section
        className="st-my-tasks__kpi-grid"
        aria-label={
          isPreviewTab
            ? 'Preview team and request summary counts'
            : 'Live Solo Workspace summary counts'
        }
      >
        <StatCard
          label={isPreviewTab ? 'Team Tasks (Preview)' : 'Solo Tasks (Live)'}
          value={
            isPreviewTab
              ? workspaceMetrics.preview.total
              : workspaceMetrics.solo.total
          }
          caption={
            isPreviewTab
              ? `${effectiveRole.label} preview · ${workspaceMetrics.solo.total} live solo`
              : previewModulesEnabled
                ? `Personal tasks saved in account · ${workspaceMetrics.preview.total} team preview`
                : 'Personal tasks saved in your Solo Workspace'
          }
          status="blue"
          icon="tasks"
        />
        <StatCard
          label={isPreviewTab ? 'In Progress (Preview)' : 'In Progress (Live)'}
          value={
            isPreviewTab
              ? workspaceMetrics.preview.inProgress
              : workspaceMetrics.solo.inProgress
          }
          caption={
            isPreviewTab
              ? `${effectiveRole.label} preview · ${workspaceMetrics.solo.inProgress} live solo`
              : 'Active live Solo tasks underway'
          }
          status="blue"
          icon="clock"
        />
        {previewModulesEnabled ? (
          <StatCard
            label="Pending Requests (Preview)"
            value={workspaceMetrics.pendingRequests}
            caption={
              awaitingDecision.length > 0
                ? `${awaitingDecision.length} awaiting your decision (preview)`
                : 'Team/Project preview review queue'
            }
            status="amber"
            icon="shield"
          />
        ) : (
          <StatCard
            label="Completed (Live)"
            value={workspaceMetrics.solo.completed}
            caption="Completed live Solo tasks"
            status="green"
            icon="check"
          />
        )}
        <StatCard
          label={isPreviewTab ? 'Overdue (Preview)' : 'Overdue (Live)'}
          value={
            isPreviewTab
              ? workspaceMetrics.preview.overdue
              : workspaceMetrics.solo.overdue
          }
          caption={
            isPreviewTab
              ? `${effectiveRole.label} preview · ${workspaceMetrics.solo.overdue} live solo`
              : 'Uncompleted live Solo tasks past workspace due date'
          }
          status="red"
          icon="risk"
        />
      </section>

      {previewModulesEnabled ? (
        <div className="st-tabs" role="tablist" aria-label="Task workspace views">
          <button
            id="tab-solo"
            type="button"
            role="tab"
            aria-selected={effectiveTab === 'solo'}
            aria-controls="panel-tasks-view"
            className={`st-tab ${effectiveTab === 'solo' ? 'st-tab--active' : ''}`}
            onClick={() => setActiveTab('solo')}
          >
            <span>Solo Workspace</span>
            <span className="st-tab__count">{soloTasks.length}</span>
          </button>

          <button
            id="tab-team"
            type="button"
            role="tab"
            aria-selected={effectiveTab === 'team'}
            aria-controls="panel-tasks-view"
            className={`st-tab ${effectiveTab === 'team' ? 'st-tab--active' : ''}`}
            onClick={() => setActiveTab('team')}
          >
            <span>Team & Project Tasks</span>
            <span className="st-tab__count">{visibleTeamTasks.length}</span>
          </button>

          <button
            id="tab-requests"
            type="button"
            role="tab"
            aria-selected={effectiveTab === 'requests'}
            aria-controls="panel-tasks-view"
            className={`st-tab ${
              effectiveTab === 'requests' ? 'st-tab--active' : ''
            }`}
            onClick={() => setActiveTab('requests')}
          >
            <span>Requests & Approvals</span>
            <span className="st-tab__count">{pendingRequestCount}</span>
          </button>
        </div>
      ) : null}

      <div
        id="panel-tasks-view"
        role={previewModulesEnabled ? 'tabpanel' : undefined}
        aria-labelledby={
          previewModulesEnabled
            ? effectiveTab === 'solo'
              ? 'tab-solo'
              : effectiveTab === 'team'
                ? 'tab-team'
                : 'tab-requests'
            : undefined
        }
      >
        {previewModulesEnabled && effectiveTab === 'requests' ? (
          <RequestsQueue
            currentRole={effectiveRole}
            awaitingDecision={awaitingDecision}
            submittedByMe={submittedByMe}
          />
        ) : (
          <SectionCard
            title={
              effectiveTab === 'solo'
                ? soloWorkspace?.name || 'Personal Solo Workspace'
                : 'Authorized Team & Project Tasks'
            }
            subtitle={
              effectiveTab === 'solo'
                ? 'Private personal tasks saved directly to your SmartTask account'
                : 'Illustrative tasks visible to your selected preview role'
            }
            action={
              effectiveTab === 'solo' ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Badge variant="neutral">
                    {soloWorkspace?.timezone || 'Solo Account'}
                  </Badge>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={soloStatus === 'loading'}
                    onClick={refreshSoloTasks}
                    aria-label="Refresh Solo Workspace tasks"
                  >
                    <Icon name="refresh" size={14} />
                    <span>Refresh</span>
                  </Button>
                </div>
              ) : (
                <Badge variant="neutral">{effectiveRole.label}</Badge>
              )
            }
            flushBody
          >
            {effectiveTab === 'solo' && soloStatus === 'error' && soloTasks.length > 0 ? (
              <div className="st-my-tasks__feedback st-my-tasks__feedback--red" role="alert">
                <div className="st-my-tasks__feedback-main">
                  <Icon name="risk" size={16} />
                  <span>{soloError}</span>
                </div>
                <Button variant="secondary" size="sm" onClick={refreshSoloTasks}>
                  Retry
                </Button>
              </div>
            ) : null}

            <TaskToolbar
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              statusFilter={statusFilter}
              onStatusChange={setStatusFilter}
              priorityFilter={priorityFilter}
              onPriorityChange={setPriorityFilter}
              deadlineFilter={deadlineFilter}
              onDeadlineChange={setDeadlineFilter}
              scopeFilter={scopeFilter}
              onScopeChange={setScopeFilter}
              scopeOptions={teamScopeOptions}
              showScopeFilter={
                effectiveTab === 'team' && teamScopeOptions.length > 0
              }
              sortBy={sortBy}
              onSortChange={setSortBy}
              hasActiveFilters={hasActiveFilters}
              onResetFilters={resetFilters}
            />

            {effectiveTab === 'solo' &&
            soloStatus === 'loading' &&
            soloTasks.length === 0 ? (
              <EmptyState
                icon="clock"
                title="Loading Solo Workspace tasks..."
                description="Fetching your personal tasks and completion history from the server."
              />
            ) : effectiveTab === 'solo' &&
              soloStatus === 'error' &&
              soloTasks.length === 0 ? (
              <EmptyState
                icon="risk"
                title="Unable to load Solo Workspace tasks"
                description={soloError}
                action={
                  <Button variant="secondary" size="sm" onClick={refreshSoloTasks}>
                    Retry
                  </Button>
                }
              />
            ) : currentBaseTasks.length === 0 ? (
              <EmptyState
                icon={effectiveTab === 'solo' ? 'tasks' : 'users'}
                title={
                  effectiveTab === 'team' && effectiveRole.id === 'individual_user'
                    ? 'No team or project memberships'
                    : 'No tasks in this workspace yet'
                }
                description={
                  effectiveTab === 'team' && effectiveRole.id === 'individual_user'
                    ? 'Individual User accounts operate privately in Solo Workspace. Switch preview roles above to inspect Team or Project task visibility.'
                    : effectiveTab === 'solo'
                      ? 'Create a personal task to track progress, deadlines, and completion history.'
                      : 'Illustrative tasks assigned to or created in this preview workspace will appear here.'
                }
                action={
                  effectiveTab === 'solo' ? (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => {
                        setCreateSubmitError('');
                        setIsCreateModalOpen(true);
                      }}
                    >
                      New Personal Task
                    </Button>
                  ) : null
                }
              />
            ) : filteredTasks.length === 0 ? (
              <EmptyState
                icon="search"
                title="No tasks match your filters"
                description="Try clearing your search term or resetting the status, priority, deadline, or scope filters."
                action={
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={resetFilters}
                  >
                    Reset Filters
                  </Button>
                }
              />
            ) : (
              <>
                <div className="st-my-tasks__result-meta">
                  <span>
                    Showing {filteredTasks.length} of {currentBaseTasks.length}{' '}
                    {effectiveTab === 'solo' ? 'tasks' : 'illustrative tasks'}
                  </span>
                  <span>
                    Select any task to inspect details, update progress, or
                    reopen completed items
                  </span>
                </div>
                <TaskList
                  mode={effectiveTab}
                  tasks={filteredTasks}
                  currentRole={effectiveRole}
                  onSelectTask={(task) => {
                    setDrawerActionError('');
                    setSelectedTaskRef({
                      mode: effectiveTab,
                      id: task.id,
                    });
                  }}
                />
              </>
            )}
          </SectionCard>
        )}
      </div>

      {isCreateModalOpen ? (
        <TaskFormModal
          key={
            previewModulesEnabled
              ? `${selectedPersonaId}-${primaryAction.defaultScopeKey}`
              : 'solo-create'
          }
          isOpen={isCreateModalOpen}
          currentRole={effectiveRole}
          defaultScopeKey={primaryAction.defaultScopeKey}
          projectCatalog={previewModulesEnabled ? eligibleTaskCreationProjects : []}
          assigneePool={previewModulesEnabled ? assigneePool : []}
          isSubmitting={isCreateSubmitting}
          submitError={createSubmitError}
          onScopeChange={handleCreateScopeChange}
          onClose={handleCloseCreateModal}
          onCreateTaskOrRequest={handleCreateTaskOrRequest}
        />
      ) : null}

      {selectedTask && selectedTaskRef ? (
        <TaskDetailDrawer
          key={`${selectedTask.id}-${selectedTask.updatedAt}`}
          task={selectedTask}
          mode={selectedTaskRef.mode}
          currentRole={effectiveRole}
          isMutating={isDrawerMutating}
          actionError={drawerActionError}
          onClose={handleCloseDetailDrawer}
          onSaveEdit={handleSaveTaskEdit}
          onSaveProgress={handleSaveTaskProgress}
          onCompleteTask={handleCompleteTask}
          onReopenTask={handleReopenTask}
          onArchiveTask={handleArchiveTask}
        />
      ) : null}
    </div>
  );
}

export default MyTasksPage;
