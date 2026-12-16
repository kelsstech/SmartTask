import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  addCollaborativeTaskDependency,
  archiveCollaborativeTask,
  completeCollaborativeTask,
  createProjectTask,
  createTeamTask,
  listCollaborativeTaskDependencies,
  listProjectTasks,
  listTeamTasks,
  reassignCollaborativeTask,
  removeCollaborativeTaskDependency,
  reopenCollaborativeTask,
  restoreCollaborativeTask,
  updateCollaborativeTaskDetails,
  updateCollaborativeTaskProgress,
} from '../../services/collaborativeTaskService.js';
import {
  approveTaskRequest,
  cancelTaskRequest,
  getTaskRequest,
  listProjectTaskRequests,
  listTeamTaskRequests,
  rejectTaskRequest,
  submitProjectTaskRequest,
  submitTeamTaskRequest,
} from '../../services/taskRequestService.js';
import { listTeamDelegations } from '../../services/teamService.js';
import {
  canActorApproveOrRejectRequest,
  canActorCancelRequest,
  canActorDirectlyManageTasks,
  formatDueDateForInput,
  formatTaskDueDateDisplay,
  formatTaskRequestError,
  formatTaskRequestPerson,
  formatTaskRequestTimestamp,
  formatTaskRequestType,
  getPriorityMeta,
  getTaskRequestStatusMeta,
  getTaskStatusMeta,
  loadScopedTaskRequestsData,
  loadScopedTasksData,
  loadTaskDependenciesData,
  resolveActorDelegationStatus,
  summarizeTaskRequestPayload,
  TASK_PRIORITY_OPTIONS,
  TASK_REQUEST_TYPE_OPTIONS,
  TASK_REQUEST_TYPES,
  submitAddTaskDependencyAction,
  submitApproveRequestAction,
  submitCancelRequestAction,
  submitCollaborativeTaskAction,
  submitDirectCreateTaskAction,
  submitRejectRequestAction,
  submitRemoveTaskDependencyAction,
  submitScopedTaskRequestAction,
} from '../../utils/taskRequestHelpers.js';
import AuthAlert from '../auth/AuthAlert.jsx';
import FormField from '../auth/FormField.jsx';
import Badge from '../Badge.jsx';
import Button from '../Button.jsx';
import EmptyState from '../EmptyState.jsx';
import SectionCard from '../SectionCard.jsx';
import './ScopedTaskRequestsPanel.css';

const INITIAL_DIRECT_TASK_FORM = {
  title: '',
  description: '',
  priority: 'medium',
  dueDate: '',
  assigneeUserId: '',
  assignmentReason: '',
};

const INITIAL_REQUEST_FORM = {
  requestType: TASK_REQUEST_TYPES.TASK_CREATION,
  taskId: '',
  title: '',
  description: '',
  priority: 'medium',
  dueDate: '',
  assigneeUserId: '',
  requesterReason: '',
};

function getDescribedBy(fieldId, hint, error) {
  if (error) {
    return `${fieldId}-error`;
  }
  if (hint) {
    return `${fieldId}-hint`;
  }
  return undefined;
}

function ScopedTaskRequestsPanel({
  scopeType = 'team',
  scopeId,
  teamId,
  timezone = 'UTC',
  members = [],
  currentUserId = null,
  isTeamLeader = false,
  isProjectLeader = false,
  isScopeActive = true,
  canAccess = true,
  isActiveProjectMember = false,
  onSessionRequired,
  onTasksChanged,
  onRequestsChanged,
}) {
  const idPrefix = useId();
  const panelHeadingId = `${idPrefix}-heading`;

  const canDirectManage = useMemo(
    () =>
      canActorDirectlyManageTasks({
        isTeamLeader,
        isScopeActive,
      }),
    [isTeamLeader, isScopeActive],
  );

  const activeMembers = useMemo(() => {
    if (!Array.isArray(members)) {
      return [];
    }
    return members.filter(
      (member) => member && (member.status === undefined || member.status === 'active'),
    );
  }, [members]);

  const [loadStatus, setLoadStatus] = useState('loading');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [tasks, setTasks] = useState([]);
  const [tasksError, setTasksError] = useState(null);
  const [requests, setRequests] = useState([]);
  const [requestsError, setRequestsError] = useState(null);
  const [hasWorkloadDelegation, setHasWorkloadDelegation] = useState(false);
  const [feedbackBanner, setFeedbackBanner] = useState(null);

  const [taskStatusFilter, setTaskStatusFilter] = useState('all');
  const [includeArchivedTasks, setIncludeArchivedTasks] = useState(false);
  const [requestStatusFilter, setRequestStatusFilter] = useState('all');
  const [requestTypeFilter, setRequestTypeFilter] = useState('all');
  const [mineOnly, setMineOnly] = useState(false);

  const [showDirectCreate, setShowDirectCreate] = useState(false);
  const [directTaskForm, setDirectTaskForm] = useState(INITIAL_DIRECT_TASK_FORM);
  const [directTaskErrors, setDirectTaskErrors] = useState({});
  const [isCreatingTask, setIsCreatingTask] = useState(false);

  const [showSubmitRequest, setShowSubmitRequest] = useState(false);
  const [requestForm, setRequestForm] = useState(INITIAL_REQUEST_FORM);
  const [requestFormErrors, setRequestFormErrors] = useState({});
  const [isSubmittingRequest, setIsSubmittingRequest] = useState(false);

  const [activeTaskProgressId, setActiveTaskProgressId] = useState(null);
  const [taskProgressValue, setTaskProgressValue] = useState('0');
  const [taskActionErrors, setTaskActionErrors] = useState({});
  const [activeTaskReopenId, setActiveTaskReopenId] = useState(null);
  const [reopenProgressValue, setReopenProgressValue] = useState('50');
  const [reopenReasonValue, setReopenReasonValue] = useState('');
  const [confirmArchiveTaskId, setConfirmArchiveTaskId] = useState(null);
  const [activeTaskEditId, setActiveTaskEditId] = useState(null);
  const [taskEditForm, setTaskEditForm] = useState({
    title: '',
    description: '',
    priority: 'medium',
    dueDate: '',
  });
  const [activeTaskReassignId, setActiveTaskReassignId] = useState(null);
  const [taskReassignForm, setTaskReassignForm] = useState({
    assigneeUserId: '',
    reason: '',
  });
  const [activeTaskRestoreId, setActiveTaskRestoreId] = useState(null);
  const [taskRestoreForm, setTaskRestoreForm] = useState({
    replacementAssigneeUserId: '',
    reason: '',
    requireReplacement: false,
  });
  const [activeTaskDepsId, setActiveTaskDepsId] = useState(null);
  const [taskDepsById, setTaskDepsById] = useState({});
  const [loadingDepsTaskId, setLoadingDepsTaskId] = useState(null);
  const [depsErrorById, setDepsErrorById] = useState({});
  const [selectedPrereqTaskId, setSelectedPrereqTaskId] = useState('');
  const [depsFieldErrors, setDepsFieldErrors] = useState({});
  const [busyTaskId, setBusyTaskId] = useState(null);

  const [activeDecisionPanel, setActiveDecisionPanel] = useState(null);
  const [decisionNotes, setDecisionNotes] = useState('');
  const [decisionAssigneeUserId, setDecisionAssigneeUserId] = useState('');
  const [decisionErrors, setDecisionErrors] = useState({});
  const [activeCancelRequestId, setActiveCancelRequestId] = useState(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelErrors, setCancelErrors] = useState({});
  const [busyRequestId, setBusyRequestId] = useState(null);

  const [expandedRequestId, setExpandedRequestId] = useState(null);
  const [requestDetailsById, setRequestDetailsById] = useState({});
  const [loadingDetailId, setLoadingDetailId] = useState(null);
  const [detailErrorById, setDetailErrorById] = useState({});

  const isMountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const depSeqRef = useRef(0);
  const activeRefreshCountRef = useRef(0);
  const createTaskLockRef = useRef(false);
  const submitRequestLockRef = useRef(false);
  const taskActionLockRef = useRef(false);
  const decisionLockRef = useRef(false);

  const submitRequestToggleRef = useRef(null);
  const requestFormFirstInputRef = useRef(null);
  const directCreateToggleRef = useRef(null);
  const directTitleInputRef = useRef(null);
  const decisionInputRef = useRef(null);
  const cancelInputRef = useRef(null);
  const decisionTriggerRefs = useRef({});
  const cancelTriggerRefs = useRef({});
  const archiveTaskTriggerRefs = useRef({});
  const editTaskTriggerRefs = useRef({});
  const reassignTaskTriggerRefs = useRef({});
  const restoreTaskTriggerRefs = useRef({});
  const depsTaskTriggerRefs = useRef({});

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      loadSeqRef.current += 1;
      detailSeqRef.current += 1;
    };
  }, []);

  const executeLoad = useCallback(
    async ({
      nextTaskStatus = taskStatusFilter,
      nextIncludeArchived = includeArchivedTasks,
      nextRequestStatus = requestStatusFilter,
      nextRequestType = requestTypeFilter,
      nextMineOnly = mineOnly,
    } = {}) => {
      if (!canAccess || !scopeId) {
        return { ok: false };
      }

      const seq = loadSeqRef.current + 1;
      loadSeqRef.current = seq;

      const taskFilters = {
        includeArchived: nextIncludeArchived,
      };
      if (nextTaskStatus && nextTaskStatus !== 'all') {
        taskFilters.status = nextTaskStatus;
      }

      const requestFilters = {};
      if (nextRequestStatus && nextRequestStatus !== 'all') {
        requestFilters.status = nextRequestStatus;
      }
      if (nextRequestType && nextRequestType !== 'all') {
        requestFilters.requestType = nextRequestType;
      }
      if (nextMineOnly) {
        requestFilters.mineOnly = true;
      }

      const delegationPromise =
        !isTeamLeader && teamId && typeof listTeamDelegations === 'function'
          ? Promise.resolve(listTeamDelegations(teamId, {})).catch(() => null)
          : Promise.resolve(null);

      const [tasksRes, requestsRes, delegationsRes] = await Promise.all([
        loadScopedTasksData({
          scopeType,
          scopeId,
          filters: taskFilters,
          listTeamTasksFn: listTeamTasks,
          listProjectTasksFn: listProjectTasks,
        }),
        loadScopedTaskRequestsData({
          scopeType,
          scopeId,
          filters: requestFilters,
          listTeamTaskRequestsFn: listTeamTaskRequests,
          listProjectTaskRequestsFn: listProjectTaskRequests,
        }),
        delegationPromise,
      ]);

      if (!isMountedRef.current || loadSeqRef.current !== seq) {
        return { stale: true };
      }

      if (tasksRes.ok) {
        setTasks(tasksRes.tasks);
        setTasksError(null);
      } else {
        setTasksError(tasksRes.error);
      }

      if (requestsRes.ok) {
        setRequests(requestsRes.requests);
        setRequestsError(null);
      } else {
        setRequestsError(requestsRes.error);
      }

      if (!isTeamLeader && delegationsRes?.ok) {
        const list = Array.isArray(delegationsRes.data?.delegations)
          ? delegationsRes.data.delegations
          : [];
        setHasWorkloadDelegation(
          resolveActorDelegationStatus(list, currentUserId),
        );
      } else if (isTeamLeader) {
        setHasWorkloadDelegation(false);
      }

      const needsRefresh =
        tasksRes.error?.requiresSessionRefresh ||
        requestsRes.error?.requiresSessionRefresh ||
        delegationsRes?.status === 401;

      if (needsRefresh && onSessionRequired) {
        onSessionRequired();
      }

      setLoadStatus('ready');
      return { ok: tasksRes.ok && requestsRes.ok };
    },
    [
      canAccess,
      scopeId,
      scopeType,
      teamId,
      isTeamLeader,
      currentUserId,
      taskStatusFilter,
      includeArchivedTasks,
      requestStatusFilter,
      requestTypeFilter,
      mineOnly,
      onSessionRequired,
    ],
  );

  useEffect(() => {
    if (!canAccess || !scopeId) {
      return undefined;
    }

    let ignore = false;
    const seq = loadSeqRef.current + 1;
    loadSeqRef.current = seq;

    const delegationPromise =
      !isTeamLeader && teamId && typeof listTeamDelegations === 'function'
        ? Promise.resolve(listTeamDelegations(teamId, {})).catch(() => null)
        : Promise.resolve(null);

    Promise.all([
      loadScopedTasksData({
        scopeType,
        scopeId,
        filters: { includeArchived: false },
        listTeamTasksFn: listTeamTasks,
        listProjectTasksFn: listProjectTasks,
      }),
      loadScopedTaskRequestsData({
        scopeType,
        scopeId,
        filters: {},
        listTeamTaskRequestsFn: listTeamTaskRequests,
        listProjectTaskRequestsFn: listProjectTaskRequests,
      }),
      delegationPromise,
    ]).then(([tasksRes, requestsRes, delegationsRes]) => {
      if (ignore || !isMountedRef.current || loadSeqRef.current !== seq) {
        return;
      }

      if (tasksRes.ok) {
        setTasks(tasksRes.tasks);
        setTasksError(null);
      } else {
        setTasksError(tasksRes.error);
      }

      if (requestsRes.ok) {
        setRequests(requestsRes.requests);
        setRequestsError(null);
      } else {
        setRequestsError(requestsRes.error);
      }

      if (!isTeamLeader && delegationsRes?.ok) {
        const list = Array.isArray(delegationsRes.data?.delegations)
          ? delegationsRes.data.delegations
          : [];
        setHasWorkloadDelegation(
          resolveActorDelegationStatus(list, currentUserId),
        );
      }

      if (
        (tasksRes.error?.requiresSessionRefresh ||
          requestsRes.error?.requiresSessionRefresh ||
          delegationsRes?.status === 401) &&
        onSessionRequired
      ) {
        onSessionRequired();
      }

      setLoadStatus('ready');
    });

    return () => {
      ignore = true;
      loadSeqRef.current += 1;
    };
  }, [canAccess, scopeId, scopeType, teamId, isTeamLeader, currentUserId, onSessionRequired]);

  useEffect(() => {
    if (showDirectCreate) {
      directTitleInputRef.current?.focus();
    }
  }, [showDirectCreate]);

  useEffect(() => {
    if (showSubmitRequest) {
      requestFormFirstInputRef.current?.focus();
    }
  }, [showSubmitRequest]);

  useEffect(() => {
    if (activeDecisionPanel) {
      decisionInputRef.current?.focus();
    }
  }, [activeDecisionPanel]);

  useEffect(() => {
    if (activeCancelRequestId) {
      cancelInputRef.current?.focus();
    }
  }, [activeCancelRequestId]);

  const activeTasksForRequests = useMemo(
    () => tasks.filter((task) => task && !task.isArchived),
    [tasks],
  );

  const handleRefresh = async (
    overrides = {},
    { allowDuringRefresh = false } = {},
  ) => {
    if (activeRefreshCountRef.current > 0 && !allowDuringRefresh) {
      return;
    }
    activeRefreshCountRef.current += 1;
    setIsRefreshing(true);
    try {
      await executeLoad(overrides);
    } finally {
      activeRefreshCountRef.current = Math.max(
        0,
        activeRefreshCountRef.current - 1,
      );
      if (isMountedRef.current && activeRefreshCountRef.current === 0) {
        setIsRefreshing(false);
      }
    }
  };

  const handleTaskStatusFilterChange = async (event) => {
    const value = event.target.value;
    setTaskStatusFilter(value);
    await handleRefresh({ nextTaskStatus: value }, { allowDuringRefresh: true });
  };

  const handleIncludeArchivedChange = async (event) => {
    const checked = event.target.checked;
    setIncludeArchivedTasks(checked);
    await handleRefresh(
      { nextIncludeArchived: checked },
      { allowDuringRefresh: true },
    );
  };

  const handleRequestStatusFilterChange = async (event) => {
    const value = event.target.value;
    setRequestStatusFilter(value);
    await handleRefresh(
      { nextRequestStatus: value },
      { allowDuringRefresh: true },
    );
  };

  const handleRequestTypeFilterChange = async (event) => {
    const value = event.target.value;
    setRequestTypeFilter(value);
    await handleRefresh({ nextRequestType: value }, { allowDuringRefresh: true });
  };

  const handleMineOnlyChange = async (event) => {
    const checked = event.target.checked;
    setMineOnly(checked);
    await handleRefresh({ nextMineOnly: checked }, { allowDuringRefresh: true });
  };

  const closeDirectCreate = ({ restoreFocus = false } = {}) => {
    setShowDirectCreate(false);
    setDirectTaskForm(INITIAL_DIRECT_TASK_FORM);
    setDirectTaskErrors({});
    if (restoreFocus) {
      directCreateToggleRef.current?.focus();
    }
  };

  const handleDirectCreateSubmit = async (event) => {
    event.preventDefault();
    setFeedbackBanner(null);

    if (createTaskLockRef.current) {
      return;
    }

    setDirectTaskErrors({});
    setIsCreatingTask(true);

    try {
      const result = await submitDirectCreateTaskAction({
        scopeType,
        scopeId,
        formValues: directTaskForm,
        inFlightLock: createTaskLockRef,
        createTeamTaskFn: createTeamTask,
        createProjectTaskFn: createProjectTask,
      });

      if (!isMountedRef.current || result.ignoredDuplicate) {
        return;
      }

      if (result.fieldErrors) {
        setDirectTaskErrors(result.fieldErrors);
        return;
      }

      if (!result.ok) {
        setFeedbackBanner({
          variant: result.error.variant,
          title: 'Create Task Failed',
          message: result.error.message,
        });
        if (result.error.requiresSessionRefresh && onSessionRequired) {
          onSessionRequired();
        }
        return;
      }

      closeDirectCreate({ restoreFocus: false });
      setFeedbackBanner({
        variant: 'green',
        title: 'Task Created',
        message: result.task?.title
          ? `"${result.task.title}" was created.`
          : 'Collaborative task created.',
      });
      await executeLoad();
      onTasksChanged?.(result.task);
    } finally {
      if (isMountedRef.current) {
        setIsCreatingTask(false);
      }
    }
  };

  const openSubmitRequestForTask = (task) => {
    setFeedbackBanner(null);
    setRequestFormErrors({});
    setRequestForm({
      requestType: TASK_REQUEST_TYPES.DEADLINE_PRIORITY_CHANGE,
      taskId: task ? String(task.id) : '',
      title: '',
      description: '',
      priority: task?.priority || 'medium',
      dueDate: formatDueDateForInput(task?.dueDate),
      assigneeUserId: '',
      requesterReason: '',
    });
    setShowSubmitRequest(true);
  };

  const closeSubmitRequestForm = ({ restoreFocus = false } = {}) => {
    setShowSubmitRequest(false);
    setRequestForm(INITIAL_REQUEST_FORM);
    setRequestFormErrors({});
    if (restoreFocus) {
      submitRequestToggleRef.current?.focus();
    }
  };

  const handleRequestSubmit = async (event) => {
    event.preventDefault();
    setFeedbackBanner(null);

    if (submitRequestLockRef.current) {
      return;
    }

    setRequestFormErrors({});
    setIsSubmittingRequest(true);

    try {
      const result = await submitScopedTaskRequestAction({
        scopeType,
        scopeId,
        formValues: requestForm,
        inFlightLock: submitRequestLockRef,
        submitTeamTaskRequestFn: submitTeamTaskRequest,
        submitProjectTaskRequestFn: submitProjectTaskRequest,
      });

      if (!isMountedRef.current || result.ignoredDuplicate) {
        return;
      }

      if (result.fieldErrors) {
        setRequestFormErrors(result.fieldErrors);
        return;
      }

      if (!result.ok) {
        setFeedbackBanner({
          variant: result.error.variant,
          title: 'Task Request Not Submitted',
          message: result.error.message,
        });
        if (result.error.requiresSessionRefresh && onSessionRequired) {
          onSessionRequired();
        }
        return;
      }

      closeSubmitRequestForm({ restoreFocus: false });
      setFeedbackBanner({
        variant: 'green',
        title: 'Task Request Submitted',
        message: `Request #${result.request?.id || ''} (${formatTaskRequestType(
          result.request?.requestType || requestForm.requestType,
        )}) is now pending review.`.trim(),
      });
      await executeLoad();
      onRequestsChanged?.();
    } finally {
      if (isMountedRef.current) {
        setIsSubmittingRequest(false);
      }
    }
  };

  const handleTaskProgressSubmit = async (event, task) => {
    event.preventDefault();
    if (taskActionLockRef.current) {
      return;
    }
    setFeedbackBanner(null);
    setTaskActionErrors({});
    setBusyTaskId(task.id);

    try {
      const result = await submitCollaborativeTaskAction({
        actionType: 'progress',
        taskId: task.id,
        payload: { progress: taskProgressValue },
        inFlightLock: taskActionLockRef,
        actions: { updateCollaborativeTaskProgressFn: updateCollaborativeTaskProgress },
      });

      if (!isMountedRef.current || result.ignoredDuplicate) {
        return;
      }
      if (result.fieldErrors) {
        setTaskActionErrors(result.fieldErrors);
        return;
      }
      if (!result.ok) {
        setFeedbackBanner({
          variant: result.error.variant,
          title: 'Progress Update Failed',
          message: result.error.message,
        });
        if (result.error.requiresSessionRefresh && onSessionRequired) {
          onSessionRequired();
        }
        return;
      }
      setActiveTaskProgressId(null);
      setFeedbackBanner({
        variant: 'green',
        title: 'Progress Updated',
        message: `Task "${task.title}" updated to ${result.task?.progress ?? taskProgressValue}%.`,
      });
      await executeLoad();
      onTasksChanged?.(result.task);
    } finally {
      if (isMountedRef.current) {
        setBusyTaskId(null);
      }
    }
  };

  const handleCompleteTask = async (task) => {
    if (taskActionLockRef.current) {
      return;
    }
    setFeedbackBanner(null);
    setBusyTaskId(task.id);

    try {
      const result = await submitCollaborativeTaskAction({
        actionType: 'complete',
        taskId: task.id,
        inFlightLock: taskActionLockRef,
        actions: { completeCollaborativeTaskFn: completeCollaborativeTask },
      });

      if (!isMountedRef.current || result.ignoredDuplicate) {
        return;
      }
      if (!result.ok) {
        setFeedbackBanner({
          variant: result.error.variant,
          title: 'Complete Task Failed',
          message: result.error.message,
        });
        if (result.error.requiresSessionRefresh && onSessionRequired) {
          onSessionRequired();
        }
        return;
      }
      setFeedbackBanner({
        variant: 'green',
        title: 'Task Completed',
        message: `"${task.title}" marked as completed.`,
      });
      await executeLoad();
      onTasksChanged?.(result.task);
    } finally {
      if (isMountedRef.current) {
        setBusyTaskId(null);
      }
    }
  };

  const handleReopenTaskSubmit = async (event, task) => {
    event.preventDefault();
    if (taskActionLockRef.current) {
      return;
    }
    setFeedbackBanner(null);
    setTaskActionErrors({});
    setBusyTaskId(task.id);

    try {
      const result = await submitCollaborativeTaskAction({
        actionType: 'reopen',
        taskId: task.id,
        payload: {
          progress: reopenProgressValue,
          reason: reopenReasonValue,
        },
        inFlightLock: taskActionLockRef,
        actions: { reopenCollaborativeTaskFn: reopenCollaborativeTask },
      });

      if (!isMountedRef.current || result.ignoredDuplicate) {
        return;
      }
      if (result.fieldErrors) {
        setTaskActionErrors(result.fieldErrors);
        return;
      }
      if (!result.ok) {
        setFeedbackBanner({
          variant: result.error.variant,
          title: 'Reopen Task Failed',
          message: result.error.message,
        });
        if (result.error.requiresSessionRefresh && onSessionRequired) {
          onSessionRequired();
        }
        return;
      }
      setActiveTaskReopenId(null);
      setReopenReasonValue('');
      setFeedbackBanner({
        variant: 'green',
        title: 'Task Reopened',
        message: `"${task.title}" reopened at ${result.task?.progress ?? reopenProgressValue}%.`,
      });
      await executeLoad();
      onTasksChanged?.(result.task);
    } finally {
      if (isMountedRef.current) {
        setBusyTaskId(null);
      }
    }
  };

  const handleConfirmArchiveTask = async (task) => {
    if (taskActionLockRef.current) {
      return;
    }
    setFeedbackBanner(null);
    setBusyTaskId(task.id);

    try {
      const result = await submitCollaborativeTaskAction({
        actionType: 'archive',
        taskId: task.id,
        inFlightLock: taskActionLockRef,
        actions: { archiveCollaborativeTaskFn: archiveCollaborativeTask },
      });

      if (!isMountedRef.current || result.ignoredDuplicate) {
        return;
      }
      if (!result.ok) {
        setFeedbackBanner({
          variant: result.error.variant,
          title: 'Archive Task Failed',
          message: result.error.message,
        });
        if (result.error.requiresSessionRefresh && onSessionRequired) {
          onSessionRequired();
        }
        return;
      }
      setConfirmArchiveTaskId(null);
      const cancelledSuffix =
        result.cancelledRequestIds.length > 0
          ? ` ${result.cancelledRequestIds.length} pending request(s) auto-cancelled.`
          : '';
      setFeedbackBanner({
        variant: 'green',
        title: 'Task Archived',
        message: `"${task.title}" was archived.${cancelledSuffix}`,
      });
      await executeLoad();
      onTasksChanged?.(result.task);
      onRequestsChanged?.();
    } finally {
      if (isMountedRef.current) {
        setBusyTaskId(null);
      }
    }
  };

  const resetInlineTaskPanels = () => {
    setTaskActionErrors({});
    setDepsFieldErrors({});
    setActiveTaskProgressId(null);
    setActiveTaskReopenId(null);
    setConfirmArchiveTaskId(null);
    setActiveTaskEditId(null);
    setActiveTaskReassignId(null);
    setActiveTaskRestoreId(null);
    setActiveTaskDepsId(null);
  };

  const handleDirectEditTaskSubmit = async (event, task) => {
    event.preventDefault();
    if (taskActionLockRef.current) {
      return;
    }
    setFeedbackBanner(null);
    setTaskActionErrors({});
    setBusyTaskId(task.id);

    try {
      const result = await submitCollaborativeTaskAction({
        actionType: 'editDetails',
        taskId: task.id,
        payload: taskEditForm,
        inFlightLock: taskActionLockRef,
        actions: { updateCollaborativeTaskDetailsFn: updateCollaborativeTaskDetails },
      });

      if (!isMountedRef.current || result.ignoredDuplicate) {
        return;
      }
      if (result.fieldErrors) {
        setTaskActionErrors(result.fieldErrors);
        return;
      }
      if (!result.ok) {
        setFeedbackBanner({
          variant: result.error.variant,
          title: 'Update Task Failed',
          message: result.error.message,
        });
        if (result.error.requiresSessionRefresh && onSessionRequired) {
          onSessionRequired();
        }
        return;
      }

      setActiveTaskEditId(null);
      setFeedbackBanner({
        variant: 'green',
        title: 'Task Details Updated',
        message: `"${result.task?.title || taskEditForm.title.trim()}" was updated.`,
      });
      await executeLoad();
      onTasksChanged?.(result.task);
    } finally {
      if (isMountedRef.current) {
        setBusyTaskId(null);
      }
    }
  };

  const handleDirectReassignTaskSubmit = async (event, task) => {
    event.preventDefault();
    if (taskActionLockRef.current) {
      return;
    }
    setFeedbackBanner(null);
    setTaskActionErrors({});
    setBusyTaskId(task.id);

    try {
      const result = await submitCollaborativeTaskAction({
        actionType: 'reassign',
        taskId: task.id,
        payload: taskReassignForm,
        inFlightLock: taskActionLockRef,
        actions: { reassignCollaborativeTaskFn: reassignCollaborativeTask },
      });

      if (!isMountedRef.current || result.ignoredDuplicate) {
        return;
      }
      if (result.fieldErrors) {
        setTaskActionErrors(result.fieldErrors);
        return;
      }
      if (!result.ok) {
        setFeedbackBanner({
          variant: result.error.variant,
          title: 'Reassign Task Failed',
          message: result.error.message,
        });
        if (result.error.requiresSessionRefresh && onSessionRequired) {
          onSessionRequired();
        }
        return;
      }

      setActiveTaskReassignId(null);
      setFeedbackBanner({
        variant: 'green',
        title: 'Task Reassigned',
        message: `"${task.title}" reassigned to ${
          result.task?.assignee
            ? formatTaskRequestPerson(result.task.assignee)
            : 'the selected member'
        }.`,
      });
      await executeLoad();
      onTasksChanged?.(result.task);
    } finally {
      if (isMountedRef.current) {
        setBusyTaskId(null);
      }
    }
  };

  const handleRestoreTaskSubmit = async (event, task) => {
    event.preventDefault();
    if (taskActionLockRef.current) {
      return;
    }
    setFeedbackBanner(null);
    setTaskActionErrors({});
    setBusyTaskId(task.id);

    try {
      const result = await submitCollaborativeTaskAction({
        actionType: 'restore',
        taskId: task.id,
        payload: taskRestoreForm,
        inFlightLock: taskActionLockRef,
        actions: { restoreCollaborativeTaskFn: restoreCollaborativeTask },
      });

      if (!isMountedRef.current || result.ignoredDuplicate) {
        return;
      }
      if (result.fieldErrors) {
        setTaskActionErrors(result.fieldErrors);
        return;
      }
      if (!result.ok) {
        if (result.res?.code === 'ASSIGNEE_HANDOVER_REQUIRED') {
          setTaskRestoreForm((prev) => ({
            ...prev,
            requireReplacement: true,
          }));
          setTaskActionErrors({
            replacementAssigneeUserId:
              result.error.message ||
              'Select an active member to take over this task before restoring.',
          });
        }
        setFeedbackBanner({
          variant: result.error.variant,
          title: 'Restore Task Failed',
          message: result.error.message,
        });
        if (result.error.requiresSessionRefresh && onSessionRequired) {
          onSessionRequired();
        }
        return;
      }

      setActiveTaskRestoreId(null);
      setTaskRestoreForm({
        replacementAssigneeUserId: '',
        reason: '',
        requireReplacement: false,
      });
      setFeedbackBanner({
        variant: 'green',
        title: 'Task Restored',
        message: `"${result.task?.title || task.title}" was restored to active work.`,
      });
      await executeLoad();
      onTasksChanged?.(result.task);
    } finally {
      if (isMountedRef.current) {
        setBusyTaskId(null);
      }
    }
  };

  const loadDependenciesForTask = async (taskId) => {
    if (typeof listCollaborativeTaskDependencies !== 'function') {
      return;
    }

    const seq = depSeqRef.current + 1;
    depSeqRef.current = seq;
    setLoadingDepsTaskId(taskId);
    setDepsErrorById((prev) => ({ ...prev, [taskId]: null }));

    const result = await loadTaskDependenciesData({
      taskId,
      listDependenciesFn: listCollaborativeTaskDependencies,
    });

    if (!isMountedRef.current || depSeqRef.current !== seq) {
      return;
    }
    setLoadingDepsTaskId(null);

    if (!result.ok) {
      setDepsErrorById((prev) => ({
        ...prev,
        [taskId]: result.error.message,
      }));
      if (result.error.requiresSessionRefresh && onSessionRequired) {
        onSessionRequired();
      }
      return;
    }

    setTaskDepsById((prev) => ({
      ...prev,
      [taskId]: {
        dependencies: result.dependencies,
        dependents: result.dependents,
      },
    }));
  };

  const handleToggleTaskDependencies = (task) => {
    if (activeTaskDepsId === task.id) {
      setActiveTaskDepsId(null);
      setDepsFieldErrors({});
      return;
    }
    resetInlineTaskPanels();
    setSelectedPrereqTaskId('');
    setActiveTaskDepsId(task.id);
    loadDependenciesForTask(task.id);
  };

  const handleAddDependencySubmit = async (event, task) => {
    event.preventDefault();
    if (taskActionLockRef.current) {
      return;
    }
    setFeedbackBanner(null);
    setDepsFieldErrors({});
    setBusyTaskId(task.id);

    try {
      const result = await submitAddTaskDependencyAction({
        taskId: task.id,
        prerequisiteTaskId: selectedPrereqTaskId,
        inFlightLock: taskActionLockRef,
        addDependencyFn: addCollaborativeTaskDependency,
      });

      if (!isMountedRef.current || result.ignoredDuplicate) {
        return;
      }
      if (result.fieldErrors) {
        setDepsFieldErrors(result.fieldErrors);
        return;
      }
      if (!result.ok) {
        setDepsFieldErrors({ prerequisiteTaskId: result.error.message });
        setFeedbackBanner({
          variant: result.error.variant,
          title: 'Add Dependency Failed',
          message: result.error.message,
        });
        if (result.error.requiresSessionRefresh && onSessionRequired) {
          onSessionRequired();
        }
        return;
      }

      setTaskDepsById((prev) => ({
        ...prev,
        [task.id]: {
          dependencies: result.dependencies,
          dependents: result.dependents,
        },
      }));
      setSelectedPrereqTaskId('');
      setFeedbackBanner({
        variant: 'green',
        title: 'Dependency Added',
        message: `Added prerequisite dependency to "${task.title}".`,
      });
    } finally {
      if (isMountedRef.current) {
        setBusyTaskId(null);
      }
    }
  };

  const handleRemoveDependency = async (task, prerequisiteTaskId) => {
    if (taskActionLockRef.current) {
      return;
    }
    setFeedbackBanner(null);
    setDepsFieldErrors({});
    setBusyTaskId(task.id);

    try {
      const result = await submitRemoveTaskDependencyAction({
        taskId: task.id,
        prerequisiteTaskId,
        inFlightLock: taskActionLockRef,
        removeDependencyFn: removeCollaborativeTaskDependency,
      });

      if (!isMountedRef.current || result.ignoredDuplicate) {
        return;
      }
      if (!result.ok) {
        setFeedbackBanner({
          variant: result.error.variant,
          title: 'Remove Dependency Failed',
          message: result.error.message,
        });
        if (result.error.requiresSessionRefresh && onSessionRequired) {
          onSessionRequired();
        }
        return;
      }

      setTaskDepsById((prev) => ({
        ...prev,
        [task.id]: {
          dependencies: result.dependencies,
          dependents: result.dependents,
        },
      }));
      setFeedbackBanner({
        variant: 'green',
        title: 'Dependency Removed',
        message: `Removed prerequisite from "${task.title}".`,
      });
    } finally {
      if (isMountedRef.current) {
        setBusyTaskId(null);
      }
    }
  };

  const handleToggleRequestDetails = async (reqItem) => {
    if (expandedRequestId === reqItem.id) {
      setExpandedRequestId(null);
      return;
    }

    setExpandedRequestId(reqItem.id);
    if (typeof getTaskRequest !== 'function') {
      return;
    }

    const seq = detailSeqRef.current + 1;
    detailSeqRef.current = seq;
    setLoadingDetailId(reqItem.id);
    setDetailErrorById((prev) => ({ ...prev, [reqItem.id]: null }));

    const res = await getTaskRequest(reqItem.id);
    if (!isMountedRef.current || detailSeqRef.current !== seq) {
      return;
    }
    setLoadingDetailId(null);

    if (!res?.ok) {
      const err = formatTaskRequestError(res, 'Unable to load request details.');
      setDetailErrorById((prev) => ({ ...prev, [reqItem.id]: err.message }));
      if (err.requiresSessionRefresh && onSessionRequired) {
        onSessionRequired();
      }
      return;
    }

    if (res.data?.request) {
      setRequestDetailsById((prev) => ({
        ...prev,
        [reqItem.id]: res.data.request,
      }));
    }
  };

  const openDecisionPanel = (reqItem, mode) => {
    setFeedbackBanner(null);
    setActiveCancelRequestId(null);
    setDecisionErrors({});
    setDecisionNotes('');
    setDecisionAssigneeUserId('');
    setActiveDecisionPanel({ request: reqItem, mode });
  };

  const closeDecisionPanel = ({ restoreFocus = false, requestId = null, mode = null } = {}) => {
    setActiveDecisionPanel(null);
    setDecisionNotes('');
    setDecisionAssigneeUserId('');
    setDecisionErrors({});
    if (restoreFocus && requestId && mode) {
      decisionTriggerRefs.current[`${requestId}:${mode}`]?.focus();
    }
  };

  const handleDecisionSubmit = async (event) => {
    event.preventDefault();
    if (!activeDecisionPanel || decisionLockRef.current) {
      return;
    }

    const { request: targetReq, mode } = activeDecisionPanel;
    setFeedbackBanner(null);
    setDecisionErrors({});
    setBusyRequestId(targetReq.id);

    try {
      const result =
        mode === 'approve'
          ? await submitApproveRequestAction({
              requestId: targetReq.id,
              requestType: targetReq.requestType,
              decisionNotes,
              assigneeUserId: decisionAssigneeUserId,
              inFlightLock: decisionLockRef,
              approveTaskRequestFn: approveTaskRequest,
            })
          : await submitRejectRequestAction({
              requestId: targetReq.id,
              decisionNotes,
              inFlightLock: decisionLockRef,
              rejectTaskRequestFn: rejectTaskRequest,
            });

      if (!isMountedRef.current || result.ignoredDuplicate) {
        return;
      }

      if (result.fieldErrors) {
        setDecisionErrors(result.fieldErrors);
        return;
      }

      if (!result.ok) {
        setFeedbackBanner({
          variant: result.error.variant,
          title: mode === 'approve' ? 'Approval Failed' : 'Rejection Failed',
          message: result.error.message,
        });
        if (result.error.requiresSessionRefresh && onSessionRequired) {
          onSessionRequired();
        }
        return;
      }

      closeDecisionPanel({ restoreFocus: false });
      if (result.request) {
        setRequestDetailsById((prev) => ({
          ...prev,
          [result.request.id]: result.request,
        }));
      }

      const cancelledSuffix =
        mode === 'approve' && result.cancelledRequestIds?.length > 0
          ? ` ${result.cancelledRequestIds.length} competing request(s) auto-cancelled.`
          : '';
      setFeedbackBanner({
        variant: 'green',
        title: mode === 'approve' ? 'Request Approved' : 'Request Rejected',
        message:
          mode === 'approve'
            ? `Request #${targetReq.id} approved and applied.${cancelledSuffix}`
            : `Request #${targetReq.id} rejected.`,
      });

      await executeLoad();
      onRequestsChanged?.();
      if (mode === 'approve') {
        onTasksChanged?.(result.task);
      }
    } finally {
      if (isMountedRef.current) {
        setBusyRequestId(null);
      }
    }
  };

  const openCancelPanel = (reqItem) => {
    setFeedbackBanner(null);
    setActiveDecisionPanel(null);
    setCancelErrors({});
    setCancelReason('');
    setActiveCancelRequestId(reqItem.id);
  };

  const closeCancelPanel = ({ restoreFocus = false, requestId = null } = {}) => {
    setActiveCancelRequestId(null);
    setCancelReason('');
    setCancelErrors({});
    if (restoreFocus && requestId) {
      cancelTriggerRefs.current[requestId]?.focus();
    }
  };

  const handleCancelSubmit = async (event, reqItem) => {
    event.preventDefault();
    if (decisionLockRef.current) {
      return;
    }

    setFeedbackBanner(null);
    setCancelErrors({});
    setBusyRequestId(reqItem.id);

    try {
      const result = await submitCancelRequestAction({
        requestId: reqItem.id,
        reason: cancelReason,
        inFlightLock: decisionLockRef,
        cancelTaskRequestFn: cancelTaskRequest,
      });

      if (!isMountedRef.current || result.ignoredDuplicate) {
        return;
      }

      if (result.fieldErrors) {
        setCancelErrors(result.fieldErrors);
        return;
      }

      if (!result.ok) {
        setFeedbackBanner({
          variant: result.error.variant,
          title: 'Cancellation Failed',
          message: result.error.message,
        });
        if (result.error.requiresSessionRefresh && onSessionRequired) {
          onSessionRequired();
        }
        return;
      }

      closeCancelPanel({ restoreFocus: false });
      if (result.request) {
        setRequestDetailsById((prev) => ({
          ...prev,
          [result.request.id]: result.request,
        }));
      }

      setFeedbackBanner({
        variant: 'green',
        title: 'Request Cancelled',
        message: `Request #${reqItem.id} was cancelled.`,
      });
      await executeLoad();
      onRequestsChanged?.();
    } finally {
      if (isMountedRef.current) {
        setBusyRequestId(null);
      }
    }
  };

  if (!canAccess) {
    return null;
  }

  const refreshBtn = (
    <Button
      size="sm"
      variant="secondary"
      disabled={isRefreshing}
      onClick={() => handleRefresh()}
    >
      {isRefreshing
        ? 'Refreshing Tasks & Requests...'
        : 'Refresh Tasks & Requests'}
    </Button>
  );

  const directTitleId = `${idPrefix}-direct-title`;
  const directDescId = `${idPrefix}-direct-desc`;
  const directPriorityId = `${idPrefix}-direct-priority`;
  const directDueId = `${idPrefix}-direct-due`;
  const directAssigneeId = `${idPrefix}-direct-assignee`;
  const directReasonId = `${idPrefix}-direct-reason`;

  const reqTypeId = `${idPrefix}-req-type`;
  const reqTaskId = `${idPrefix}-req-task`;
  const reqTitleId = `${idPrefix}-req-title`;
  const reqDescId = `${idPrefix}-req-desc`;
  const reqPriorityId = `${idPrefix}-req-priority`;
  const reqDueId = `${idPrefix}-req-due`;
  const reqAssigneeId = `${idPrefix}-req-assignee`;
  const reqReasonId = `${idPrefix}-req-reason`;

  const decisionNotesId = `${idPrefix}-decision-notes`;
  const decisionAssigneeId = `${idPrefix}-decision-assignee`;
  const cancelReasonId = `${idPrefix}-cancel-reason`;

  const taskFilterId = `${idPrefix}-task-status-filter`;
  const reqStatusFilterId = `${idPrefix}-req-status-filter`;
  const reqTypeFilterId = `${idPrefix}-req-type-filter`;

  const content = (
    <div className="st-task-requests">
      {scopeType === 'project' ? (
        <div className="st-task-requests__header-row">
          <h3 id={panelHeadingId} className="st-task-requests__section-title">
            Project Tasks &amp; Requests
          </h3>
          {refreshBtn}
        </div>
      ) : null}

      {!isScopeActive ? (
        <AuthAlert variant="amber" title="Read-Only Workspace" role="status">
          This {scopeType === 'project' ? 'project or parent team' : 'team'} is
          archived. Creating tasks, submitting requests, and resolving requests are
          disabled.
        </AuthAlert>
      ) : null}

      {hasWorkloadDelegation && !isTeamLeader ? (
        <AuthAlert
          variant="blue"
          title="Co-Leader Reassignment Authority Active"
          role="status"
        >
          You hold an active <code>workload_redistribution</code> Co-Leader
          delegation and may approve or reject{' '}
          <strong>Task Reassignment</strong> requests
          {scopeType === 'project'
            ? ' when you are an active project member.'
            : ' across this team.'}
        </AuthAlert>
      ) : null}

      {feedbackBanner ? (
        <AuthAlert
          variant={feedbackBanner.variant}
          title={feedbackBanner.title}
          role={feedbackBanner.variant === 'red' ? 'alert' : 'status'}
        >
          {feedbackBanner.message}
        </AuthAlert>
      ) : null}

      <div className="st-task-requests__subsection">
        <div className="st-task-requests__subsection-header">
          <h4 className="st-task-requests__subsection-title">
            {scopeType === 'project'
              ? 'Project Collaborative Tasks'
              : 'Team Collaborative Tasks'}
          </h4>
          {canDirectManage ? (
            <Button
              ref={directCreateToggleRef}
              size="sm"
              variant="secondary"
              disabled={isCreatingTask}
              onClick={() => {
                setFeedbackBanner(null);
                if (showDirectCreate) {
                  closeDirectCreate();
                } else {
                  setDirectTaskErrors({});
                  setShowDirectCreate(true);
                }
              }}
            >
              {showDirectCreate ? 'Hide New Task Form' : 'Create Task'}
            </Button>
          ) : null}
        </div>

        <div className="st-task-requests__toolbar">
          <div className="st-task-requests__filter-group">
            <label
              htmlFor={taskFilterId}
              className="st-task-requests__filter-label"
            >
              Filter Tasks by Status
            </label>
            <select
              id={taskFilterId}
              className="st-task-requests__control"
              value={taskStatusFilter}
              onChange={handleTaskStatusFilterChange}
            >
              <option value="all">All Active Statuses</option>
              <option value="pending">Pending</option>
              <option value="in_progress">In Progress</option>
              <option value="completed">Completed</option>
            </select>
          </div>

          <label className="st-task-requests__checkbox-label">
            <input
              type="checkbox"
              checked={includeArchivedTasks}
              onChange={handleIncludeArchivedChange}
            />
            <span>Include archived tasks</span>
          </label>
        </div>

        {canDirectManage && showDirectCreate ? (
          <form
            className="st-task-requests__form-panel"
            noValidate
            onSubmit={handleDirectCreateSubmit}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') {
                return;
              }
              event.preventDefault();
              event.stopPropagation();
              event.nativeEvent?.stopPropagation?.();
              if (!isCreatingTask) {
                closeDirectCreate({ restoreFocus: true });
              }
            }}
          >
            <h5 className="st-task-requests__subsection-title">
              Create Collaborative Task
            </h5>

            <FormField
              id={directTitleId}
              label="Task Title"
              required
              hint="3 to 120 characters."
              error={directTaskErrors.title}
            >
              <input
                ref={directTitleInputRef}
                id={directTitleId}
                type="text"
                className="st-task-requests__control"
                value={directTaskForm.title}
                onChange={(event) =>
                  setDirectTaskForm((prev) => ({
                    ...prev,
                    title: event.target.value,
                  }))
                }
                aria-required="true"
                aria-invalid={Boolean(directTaskErrors.title)}
                aria-describedby={getDescribedBy(
                  directTitleId,
                  '3 to 120 characters.',
                  directTaskErrors.title,
                )}
              />
            </FormField>

            <FormField
              id={directDescId}
              label="Task Description"
              error={directTaskErrors.description}
            >
              <textarea
                id={directDescId}
                className="st-task-requests__textarea"
                value={directTaskForm.description}
                onChange={(event) =>
                  setDirectTaskForm((prev) => ({
                    ...prev,
                    description: event.target.value,
                  }))
                }
                aria-invalid={Boolean(directTaskErrors.description)}
              />
            </FormField>

            <div className="st-task-requests__form-grid">
              <FormField
                id={directPriorityId}
                label="Task Priority"
                error={directTaskErrors.priority}
              >
                <select
                  id={directPriorityId}
                  className="st-task-requests__control"
                  value={directTaskForm.priority}
                  onChange={(event) =>
                    setDirectTaskForm((prev) => ({
                      ...prev,
                      priority: event.target.value,
                    }))
                  }
                >
                  {TASK_PRIORITY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </FormField>

              <FormField
                id={directDueId}
                label="Task Due Date"
                error={directTaskErrors.dueDate}
              >
                <input
                  id={directDueId}
                  type="date"
                  className="st-task-requests__control"
                  value={directTaskForm.dueDate}
                  onChange={(event) =>
                    setDirectTaskForm((prev) => ({
                      ...prev,
                      dueDate: event.target.value,
                    }))
                  }
                />
              </FormField>

              <FormField
                id={directAssigneeId}
                label="Task Assignee"
                error={directTaskErrors.assigneeUserId}
              >
                <select
                  id={directAssigneeId}
                  className="st-task-requests__control"
                  value={directTaskForm.assigneeUserId}
                  onChange={(event) =>
                    setDirectTaskForm((prev) => ({
                      ...prev,
                      assigneeUserId: event.target.value,
                    }))
                  }
                >
                  <option value="">Unassigned</option>
                  {activeMembers.map((member) => (
                    <option key={member.userId} value={String(member.userId)}>
                      {formatTaskRequestPerson(member)}
                    </option>
                  ))}
                </select>
              </FormField>
            </div>

            {directTaskForm.assigneeUserId ? (
              <FormField
                id={directReasonId}
                label="Assignment Reason"
                error={directTaskErrors.assignmentReason}
              >
                <input
                  id={directReasonId}
                  type="text"
                  className="st-task-requests__control"
                  value={directTaskForm.assignmentReason}
                  onChange={(event) =>
                    setDirectTaskForm((prev) => ({
                      ...prev,
                      assignmentReason: event.target.value,
                    }))
                  }
                  placeholder="Optional assignment reason"
                />
              </FormField>
            ) : null}

            <div className="st-task-requests__actions">
              <Button type="submit" size="sm" disabled={isCreatingTask}>
                {isCreatingTask ? 'Creating Task...' : 'Save Collaborative Task'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={isCreatingTask}
                onClick={() => closeDirectCreate({ restoreFocus: true })}
              >
                Cancel New Task
              </Button>
            </div>
          </form>
        ) : null}

        {loadStatus === 'loading' ? (
          <p className="st-task-requests__status" role="status" aria-live="polite">
            Loading collaborative tasks...
          </p>
        ) : tasksError ? (
          <div className="st-task-requests__actions">
            <AuthAlert
              variant={tasksError.variant}
              title="Unable to Load Collaborative Tasks"
              role="alert"
            >
              {tasksError.message}
            </AuthAlert>
            <Button
              size="sm"
              variant="secondary"
              disabled={isRefreshing}
              onClick={() => handleRefresh()}
            >
              Retry Tasks
            </Button>
          </div>
        ) : tasks.length === 0 ? (
          <EmptyState
            icon="tasks"
            title="No collaborative tasks"
            description="No collaborative tasks match the current filter in this scope."
          />
        ) : (
          <ul className="st-task-requests__list">
            {tasks.map((task) => {
              const statusMeta = getTaskStatusMeta(task.status);
              const priorityMeta = getPriorityMeta(task.priority);
              const canWorkTask =
                !task.isArchived &&
                isScopeActive &&
                (canDirectManage ||
                  (currentUserId !== null &&
                    currentUserId !== undefined &&
                    Number(task.assignee?.userId) === Number(currentUserId)));
              const isTaskBusy = busyTaskId === task.id;

              return (
                <li key={task.id} className="st-task-requests__item">
                  <div className="st-task-requests__item-top">
                    <div className="st-task-requests__item-title-group">
                      <span className="st-task-requests__item-title">
                        #{task.id} {task.title}
                      </span>
                      {task.description ? (
                        <p className="st-task-requests__muted">
                          {task.description}
                        </p>
                      ) : null}
                    </div>
                    <div className="st-task-requests__badges">
                      <Badge variant={statusMeta.variant}>
                        {statusMeta.label}
                      </Badge>
                      <Badge variant={priorityMeta.variant}>
                        Priority: {priorityMeta.label}
                      </Badge>
                      {task.isArchived ? (
                        <Badge variant="neutral">Archived</Badge>
                      ) : null}
                      {task.isOverdue && !task.isArchived ? (
                        <Badge variant="red">Overdue</Badge>
                      ) : null}
                    </div>
                  </div>

                  <dl className="st-task-requests__meta-list">
                    <div className="st-task-requests__meta-item">
                      <dt>Progress</dt>
                      <dd>{task.progress ?? 0}%</dd>
                    </div>
                    <div className="st-task-requests__meta-item">
                      <dt>Due Date</dt>
                      <dd>
                        {formatTaskDueDateDisplay(task.dueDate, timezone)}
                      </dd>
                    </div>
                    <div className="st-task-requests__meta-item">
                      <dt>Assignee</dt>
                      <dd>
                        {task.assignee
                          ? formatTaskRequestPerson(task.assignee)
                          : 'Unassigned'}
                      </dd>
                    </div>
                  </dl>

                  {!task.isArchived && isScopeActive ? (
                    <div className="st-task-requests__actions">
                      {canWorkTask && task.status !== 'completed' ? (
                        <>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={isTaskBusy}
                            onClick={() => {
                              const nextId =
                                activeTaskProgressId === task.id ? null : task.id;
                              resetInlineTaskPanels();
                              setTaskProgressValue(String(task.progress ?? 0));
                              setActiveTaskProgressId(nextId);
                            }}
                          >
                            Update Progress
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={isTaskBusy}
                            onClick={() => handleCompleteTask(task)}
                          >
                            {isTaskBusy ? 'Updating Task...' : 'Complete Task'}
                          </Button>
                        </>
                      ) : null}

                      {canWorkTask && task.status === 'completed' ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={isTaskBusy}
                          onClick={() => {
                            const nextId =
                              activeTaskReopenId === task.id ? null : task.id;
                            resetInlineTaskPanels();
                            setReopenProgressValue('50');
                            setReopenReasonValue('');
                            setActiveTaskReopenId(nextId);
                          }}
                        >
                          Reopen Task
                        </Button>
                      ) : null}

                      {canDirectManage ? (
                        <>
                          <Button
                            ref={(node) => {
                              editTaskTriggerRefs.current[task.id] = node;
                            }}
                            size="sm"
                            variant="secondary"
                            disabled={isTaskBusy}
                            onClick={() => {
                              const closing = activeTaskEditId === task.id;
                              resetInlineTaskPanels();
                              if (!closing) {
                                setTaskEditForm({
                                  title: task.title || '',
                                  description: task.description || '',
                                  priority: task.priority || 'medium',
                                  dueDate: formatDueDateForInput(task.dueDate),
                                });
                                setActiveTaskEditId(task.id);
                              }
                            }}
                          >
                            Edit Details
                          </Button>
                          <Button
                            ref={(node) => {
                              reassignTaskTriggerRefs.current[task.id] = node;
                            }}
                            size="sm"
                            variant="secondary"
                            disabled={isTaskBusy}
                            onClick={() => {
                              const closing = activeTaskReassignId === task.id;
                              resetInlineTaskPanels();
                              if (!closing) {
                                setTaskReassignForm({
                                  assigneeUserId: task.assignee?.userId
                                    ? String(task.assignee.userId)
                                    : '',
                                  reason: '',
                                });
                                setActiveTaskReassignId(task.id);
                              }
                            }}
                          >
                            Reassign Task
                          </Button>
                          <Button
                            ref={(node) => {
                              archiveTaskTriggerRefs.current[task.id] = node;
                            }}
                            size="sm"
                            variant="danger"
                            disabled={isTaskBusy}
                            onClick={() => {
                              resetInlineTaskPanels();
                              setConfirmArchiveTaskId(task.id);
                            }}
                          >
                            Archive Task
                          </Button>
                        </>
                      ) : null}

                      <Button
                        ref={(node) => {
                          depsTaskTriggerRefs.current[task.id] = node;
                        }}
                        size="sm"
                        variant="secondary"
                        disabled={isTaskBusy}
                        onClick={() => handleToggleTaskDependencies(task)}
                      >
                        Dependencies
                      </Button>

                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={isSubmittingRequest}
                        onClick={() => openSubmitRequestForTask(task)}
                      >
                        Request Change for Task
                      </Button>
                    </div>
                  ) : null}

                  {task.isArchived && isScopeActive && canDirectManage ? (
                    <div className="st-task-requests__actions">
                      <Button
                        ref={(node) => {
                          restoreTaskTriggerRefs.current[task.id] = node;
                        }}
                        size="sm"
                        variant="secondary"
                        disabled={isTaskBusy}
                        onClick={() => {
                          const closing = activeTaskRestoreId === task.id;
                          resetInlineTaskPanels();
                          if (!closing) {
                            setTaskRestoreForm({
                              replacementAssigneeUserId: '',
                              reason: '',
                              requireReplacement: false,
                            });
                            setActiveTaskRestoreId(task.id);
                          }
                        }}
                      >
                        Restore Task
                      </Button>
                    </div>
                  ) : null}

                  {activeTaskProgressId === task.id ? (
                    <form
                      className="st-task-requests__inline-form"
                      noValidate
                      onSubmit={(event) => handleTaskProgressSubmit(event, task)}
                    >
                      <FormField
                        id={`${idPrefix}-progress-${task.id}`}
                        label="Task Progress (%)"
                        hint="Enter 0 to 99%. Use Complete Task to mark 100%."
                        error={taskActionErrors.progress}
                      >
                        <input
                          id={`${idPrefix}-progress-${task.id}`}
                          type="number"
                          min="0"
                          max="99"
                          className="st-task-requests__control"
                          value={taskProgressValue}
                          onChange={(event) =>
                            setTaskProgressValue(event.target.value)
                          }
                          aria-invalid={Boolean(taskActionErrors.progress)}
                          aria-describedby={getDescribedBy(
                            `${idPrefix}-progress-${task.id}`,
                            'Enter 0 to 99%. Use Complete Task to mark 100%.',
                            taskActionErrors.progress,
                          )}
                        />
                      </FormField>
                      <div className="st-task-requests__actions">
                        <Button type="submit" size="sm" disabled={isTaskBusy}>
                          Save Progress
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={isTaskBusy}
                          onClick={() => setActiveTaskProgressId(null)}
                        >
                          Cancel Progress
                        </Button>
                      </div>
                    </form>
                  ) : null}

                  {activeTaskReopenId === task.id ? (
                    <form
                      className="st-task-requests__inline-form"
                      noValidate
                      onSubmit={(event) => handleReopenTaskSubmit(event, task)}
                    >
                      <div className="st-task-requests__form-grid">
                        <FormField
                          id={`${idPrefix}-reopen-progress-${task.id}`}
                          label="Reopen Progress (%)"
                          hint="Enter 1 to 99%."
                          error={taskActionErrors.progress}
                        >
                          <input
                            id={`${idPrefix}-reopen-progress-${task.id}`}
                            type="number"
                            min="1"
                            max="99"
                            className="st-task-requests__control"
                            value={reopenProgressValue}
                            onChange={(event) =>
                              setReopenProgressValue(event.target.value)
                            }
                            aria-invalid={Boolean(taskActionErrors.progress)}
                            aria-describedby={getDescribedBy(
                              `${idPrefix}-reopen-progress-${task.id}`,
                              'Enter 1 to 99%.',
                              taskActionErrors.progress,
                            )}
                          />
                        </FormField>
                        <FormField
                          id={`${idPrefix}-reopen-reason-${task.id}`}
                          label="Reopen Reason"
                          required
                          error={taskActionErrors.reason}
                        >
                          <input
                            id={`${idPrefix}-reopen-reason-${task.id}`}
                            type="text"
                            className="st-task-requests__control"
                            value={reopenReasonValue}
                            onChange={(event) =>
                              setReopenReasonValue(event.target.value)
                            }
                          />
                        </FormField>
                      </div>
                      <div className="st-task-requests__actions">
                        <Button type="submit" size="sm" disabled={isTaskBusy}>
                          Confirm Reopen Task
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={isTaskBusy}
                          onClick={() => setActiveTaskReopenId(null)}
                        >
                          Cancel Reopen
                        </Button>
                      </div>
                    </form>
                  ) : null}

                  {confirmArchiveTaskId === task.id ? (
                    <div
                      className="st-task-requests__confirm-panel"
                      role="region"
                      aria-label={`Archive Task #${task.id}`}
                      onKeyDown={(event) => {
                        if (event.key !== 'Escape') {
                          return;
                        }
                        event.preventDefault();
                        event.stopPropagation();
                        event.nativeEvent?.stopPropagation?.();
                        if (!isTaskBusy) {
                          setConfirmArchiveTaskId(null);
                          archiveTaskTriggerRefs.current[task.id]?.focus();
                        }
                      }}
                    >
                      <p className="st-task-requests__muted">
                        Archive <strong>{task.title}</strong>? Any pending task
                        requests targeting this task will be cancelled.
                      </p>
                      <div className="st-task-requests__actions">
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={isTaskBusy}
                          onClick={() => handleConfirmArchiveTask(task)}
                        >
                          {isTaskBusy ? 'Archiving...' : 'Confirm Archive Task'}
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={isTaskBusy}
                          onClick={() => {
                            setConfirmArchiveTaskId(null);
                            archiveTaskTriggerRefs.current[task.id]?.focus();
                          }}
                        >
                          Keep Task
                        </Button>
                      </div>
                    </div>
                  ) : null}

                  {activeTaskEditId === task.id ? (
                    <form
                      className="st-task-requests__inline-form"
                      noValidate
                      aria-label={`Edit Task #${task.id} Details`}
                      onSubmit={(event) => handleDirectEditTaskSubmit(event, task)}
                      onKeyDown={(event) => {
                        if (event.key !== 'Escape') {
                          return;
                        }
                        event.preventDefault();
                        event.stopPropagation();
                        event.nativeEvent?.stopPropagation?.();
                        if (!isTaskBusy) {
                          setActiveTaskEditId(null);
                          editTaskTriggerRefs.current[task.id]?.focus();
                        }
                      }}
                    >
                      <FormField
                        id={`${idPrefix}-edit-title-${task.id}`}
                        label="Edit Task Title"
                        required
                        hint="3 to 120 characters."
                        error={taskActionErrors.title}
                      >
                        <input
                          id={`${idPrefix}-edit-title-${task.id}`}
                          type="text"
                          className="st-task-requests__control"
                          value={taskEditForm.title}
                          onChange={(event) =>
                            setTaskEditForm((prev) => ({
                              ...prev,
                              title: event.target.value,
                            }))
                          }
                          aria-required="true"
                          aria-invalid={Boolean(taskActionErrors.title)}
                          aria-describedby={getDescribedBy(
                            `${idPrefix}-edit-title-${task.id}`,
                            '3 to 120 characters.',
                            taskActionErrors.title,
                          )}
                        />
                      </FormField>

                      <FormField
                        id={`${idPrefix}-edit-desc-${task.id}`}
                        label="Edit Task Description"
                        error={taskActionErrors.description}
                      >
                        <textarea
                          id={`${idPrefix}-edit-desc-${task.id}`}
                          className="st-task-requests__textarea"
                          value={taskEditForm.description}
                          onChange={(event) =>
                            setTaskEditForm((prev) => ({
                              ...prev,
                              description: event.target.value,
                            }))
                          }
                        />
                      </FormField>

                      <div className="st-task-requests__form-grid">
                        <FormField
                          id={`${idPrefix}-edit-priority-${task.id}`}
                          label="Edit Priority"
                          error={taskActionErrors.priority}
                        >
                          <select
                            id={`${idPrefix}-edit-priority-${task.id}`}
                            className="st-task-requests__control"
                            value={taskEditForm.priority}
                            onChange={(event) =>
                              setTaskEditForm((prev) => ({
                                ...prev,
                                priority: event.target.value,
                              }))
                            }
                          >
                            {TASK_PRIORITY_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </FormField>

                        <FormField
                          id={`${idPrefix}-edit-due-${task.id}`}
                          label="Edit Due Date"
                          error={taskActionErrors.dueDate}
                        >
                          <input
                            id={`${idPrefix}-edit-due-${task.id}`}
                            type="date"
                            className="st-task-requests__control"
                            value={taskEditForm.dueDate}
                            onChange={(event) =>
                              setTaskEditForm((prev) => ({
                                ...prev,
                                dueDate: event.target.value,
                              }))
                            }
                          />
                        </FormField>
                      </div>

                      <div className="st-task-requests__actions">
                        <Button type="submit" size="sm" disabled={isTaskBusy}>
                          {isTaskBusy ? 'Saving...' : 'Save Task Details'}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={isTaskBusy}
                          onClick={() => {
                            setActiveTaskEditId(null);
                            editTaskTriggerRefs.current[task.id]?.focus();
                          }}
                        >
                          Cancel Edit
                        </Button>
                      </div>
                    </form>
                  ) : null}

                  {activeTaskReassignId === task.id ? (
                    <form
                      className="st-task-requests__inline-form"
                      noValidate
                      aria-label={`Reassign Task #${task.id}`}
                      onSubmit={(event) => handleDirectReassignTaskSubmit(event, task)}
                      onKeyDown={(event) => {
                        if (event.key !== 'Escape') {
                          return;
                        }
                        event.preventDefault();
                        event.stopPropagation();
                        event.nativeEvent?.stopPropagation?.();
                        if (!isTaskBusy) {
                          setActiveTaskReassignId(null);
                          reassignTaskTriggerRefs.current[task.id]?.focus();
                        }
                      }}
                    >
                      <div className="st-task-requests__form-grid">
                        <FormField
                          id={`${idPrefix}-reassign-user-${task.id}`}
                          label="New Assignee"
                          required
                          error={taskActionErrors.assigneeUserId}
                        >
                          <select
                            id={`${idPrefix}-reassign-user-${task.id}`}
                            className="st-task-requests__control"
                            value={taskReassignForm.assigneeUserId}
                            onChange={(event) =>
                              setTaskReassignForm((prev) => ({
                                ...prev,
                                assigneeUserId: event.target.value,
                              }))
                            }
                            aria-required="true"
                            aria-invalid={Boolean(taskActionErrors.assigneeUserId)}
                            aria-describedby={getDescribedBy(
                              `${idPrefix}-reassign-user-${task.id}`,
                              '',
                              taskActionErrors.assigneeUserId,
                            )}
                          >
                            <option value="">Select active member</option>
                            {activeMembers.map((member) => (
                              <option key={member.userId} value={member.userId}>
                                {formatTaskRequestPerson(member)}
                              </option>
                            ))}
                          </select>
                        </FormField>

                        <FormField
                          id={`${idPrefix}-reassign-reason-${task.id}`}
                          label="Reassignment Reason"
                          hint="Optional (up to 120 characters)."
                          error={taskActionErrors.reason}
                        >
                          <input
                            id={`${idPrefix}-reassign-reason-${task.id}`}
                            type="text"
                            className="st-task-requests__control"
                            value={taskReassignForm.reason}
                            onChange={(event) =>
                              setTaskReassignForm((prev) => ({
                                ...prev,
                                reason: event.target.value,
                              }))
                            }
                          />
                        </FormField>
                      </div>

                      <div className="st-task-requests__actions">
                        <Button type="submit" size="sm" disabled={isTaskBusy}>
                          {isTaskBusy ? 'Reassigning...' : 'Confirm Reassign'}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={isTaskBusy}
                          onClick={() => {
                            setActiveTaskReassignId(null);
                            reassignTaskTriggerRefs.current[task.id]?.focus();
                          }}
                        >
                          Cancel Reassign
                        </Button>
                      </div>
                    </form>
                  ) : null}

                  {activeTaskRestoreId === task.id ? (
                    <form
                      className="st-task-requests__confirm-panel"
                      noValidate
                      aria-label={`Restore Task #${task.id}`}
                      onSubmit={(event) => handleRestoreTaskSubmit(event, task)}
                      onKeyDown={(event) => {
                        if (event.key !== 'Escape') {
                          return;
                        }
                        event.preventDefault();
                        event.stopPropagation();
                        event.nativeEvent?.stopPropagation?.();
                        if (!isTaskBusy) {
                          setActiveTaskRestoreId(null);
                          restoreTaskTriggerRefs.current[task.id]?.focus();
                        }
                      }}
                    >
                      <p className="st-task-requests__muted">
                        Restore <strong>{task.title}</strong> to active work.
                      </p>
                      <div className="st-task-requests__form-grid">
                        <FormField
                          id={`${idPrefix}-restore-assignee-${task.id}`}
                          label="Replacement Assignee"
                          required={taskRestoreForm.requireReplacement}
                          hint="Required if previous assignee is no longer an active member."
                          error={taskActionErrors.replacementAssigneeUserId}
                        >
                          <select
                            id={`${idPrefix}-restore-assignee-${task.id}`}
                            className="st-task-requests__control"
                            value={taskRestoreForm.replacementAssigneeUserId}
                            onChange={(event) =>
                              setTaskRestoreForm((prev) => ({
                                ...prev,
                                replacementAssigneeUserId: event.target.value,
                              }))
                            }
                            aria-required={taskRestoreForm.requireReplacement ? 'true' : undefined}
                            aria-invalid={Boolean(taskActionErrors.replacementAssigneeUserId)}
                            aria-describedby={getDescribedBy(
                              `${idPrefix}-restore-assignee-${task.id}`,
                              'Required if previous assignee is no longer an active member.',
                              taskActionErrors.replacementAssigneeUserId,
                            )}
                          >
                            <option value="">Keep existing assignee if eligible</option>
                            {activeMembers.map((member) => (
                              <option key={member.userId} value={member.userId}>
                                {formatTaskRequestPerson(member)}
                              </option>
                            ))}
                          </select>
                        </FormField>

                        <FormField
                          id={`${idPrefix}-restore-reason-${task.id}`}
                          label="Restoration Reason"
                          hint="Optional (up to 120 characters)."
                          error={taskActionErrors.reason}
                        >
                          <input
                            id={`${idPrefix}-restore-reason-${task.id}`}
                            type="text"
                            className="st-task-requests__control"
                            value={taskRestoreForm.reason}
                            onChange={(event) =>
                              setTaskRestoreForm((prev) => ({
                                ...prev,
                                reason: event.target.value,
                              }))
                            }
                          />
                        </FormField>
                      </div>

                      <div className="st-task-requests__actions">
                        <Button type="submit" size="sm" disabled={isTaskBusy}>
                          {isTaskBusy ? 'Restoring...' : 'Confirm Restore'}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={isTaskBusy}
                          onClick={() => {
                            setActiveTaskRestoreId(null);
                            restoreTaskTriggerRefs.current[task.id]?.focus();
                          }}
                        >
                          Cancel Restore
                        </Button>
                      </div>
                    </form>
                  ) : null}

                  {activeTaskDepsId === task.id ? (
                    <div
                      className="st-task-requests__detail-panel"
                      role="region"
                      aria-label={`Dependencies for Task #${task.id}`}
                      onKeyDown={(event) => {
                        if (event.key !== 'Escape') {
                          return;
                        }
                        event.preventDefault();
                        event.stopPropagation();
                        event.nativeEvent?.stopPropagation?.();
                        if (!isTaskBusy) {
                          setActiveTaskDepsId(null);
                          depsTaskTriggerRefs.current[task.id]?.focus();
                        }
                      }}
                    >
                      <div className="st-task-requests__subsection-header">
                        <h5 className="st-task-requests__subsection-title">
                          Task Prerequisites &amp; Dependents
                        </h5>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={isTaskBusy || loadingDepsTaskId === task.id}
                          onClick={() => {
                            setActiveTaskDepsId(null);
                            depsTaskTriggerRefs.current[task.id]?.focus();
                          }}
                        >
                          Close Dependencies
                        </Button>
                      </div>

                      {loadingDepsTaskId === task.id ? (
                        <p className="st-task-requests__status" role="status">
                          Loading task dependencies...
                        </p>
                      ) : depsErrorById[task.id] ? (
                        <AuthAlert variant="red" title="Unable to Load Dependencies" role="alert">
                          <div className="st-task-requests__actions">
                            <span>{depsErrorById[task.id]}</span>
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              onClick={() => loadDependenciesForTask(task.id)}
                            >
                              Retry Dependencies
                            </Button>
                          </div>
                        </AuthAlert>
                      ) : (
                        <>
                          {(() => {
                            const depsEntry = taskDepsById[task.id] || {
                              dependencies: [],
                              dependents: [],
                            };
                            const existingPrereqIds = new Set(
                              depsEntry.dependencies.map((d) =>
                                Number(d.prerequisiteTaskId),
                              ),
                            );
                            const candidatePrereqs = tasks.filter(
                              (candidate) =>
                                candidate &&
                                Number(candidate.id) !== Number(task.id) &&
                                !candidate.isArchived &&
                                !existingPrereqIds.has(Number(candidate.id)),
                            );

                            return (
                              <>
                                <div>
                                  <strong>Prerequisites (Blockers)</strong>
                                  {depsEntry.dependencies.length === 0 ? (
                                    <p className="st-task-requests__muted">
                                      No prerequisite tasks linked.
                                    </p>
                                  ) : (
                                    <ul className="st-task-requests__audit-list">
                                      {depsEntry.dependencies.map((dep) => (
                                        <li
                                          key={dep.id ?? dep.prerequisiteTaskId}
                                          className="st-task-requests__audit-item st-task-requests__dep-item"
                                        >
                                          <div className="st-task-requests__dep-meta">
                                            <span>
                                              #{dep.prerequisiteTaskId} {dep.title}
                                            </span>
                                            <Badge
                                              variant={
                                                dep.isArchived
                                                  ? 'neutral'
                                                  : dep.status === 'completed'
                                                    ? 'green'
                                                    : 'amber'
                                              }
                                            >
                                              {dep.isArchived
                                                ? 'Archived (Unblocked)'
                                                : dep.status === 'completed'
                                                  ? 'Completed'
                                                  : 'Blocking'}
                                            </Badge>
                                          </div>
                                          {canDirectManage ? (
                                            <Button
                                              type="button"
                                              size="sm"
                                              variant="secondary"
                                              disabled={isTaskBusy}
                                              onClick={() =>
                                                handleRemoveDependency(
                                                  task,
                                                  dep.prerequisiteTaskId,
                                                )
                                              }
                                            >
                                              Remove Prerequisite #{dep.prerequisiteTaskId}
                                            </Button>
                                          ) : null}
                                        </li>
                                      ))}
                                    </ul>
                                  )}
                                </div>

                                {depsEntry.dependents.length > 0 ? (
                                  <div>
                                    <strong>Dependent Tasks Waiting on This Task</strong>
                                    <ul className="st-task-requests__summary-lines">
                                      {depsEntry.dependents.map((depTask) => (
                                        <li key={depTask.id ?? depTask.taskId}>
                                          #{depTask.taskId} {depTask.title} ({depTask.status})
                                        </li>
                                      ))}
                                    </ul>
                                  </div>
                                ) : null}

                                {canDirectManage ? (
                                  <form
                                    className="st-task-requests__actions"
                                    noValidate
                                    onSubmit={(event) =>
                                      handleAddDependencySubmit(event, task)
                                    }
                                  >
                                    <FormField
                                      id={`${idPrefix}-add-prereq-${task.id}`}
                                      label="Add Prerequisite Task"
                                      error={depsFieldErrors.prerequisiteTaskId}
                                    >
                                      <select
                                        id={`${idPrefix}-add-prereq-${task.id}`}
                                        className="st-task-requests__control"
                                        value={selectedPrereqTaskId}
                                        onChange={(event) => {
                                          setSelectedPrereqTaskId(event.target.value);
                                          setDepsFieldErrors({});
                                        }}
                                        aria-invalid={Boolean(
                                          depsFieldErrors.prerequisiteTaskId,
                                        )}
                                        aria-describedby={getDescribedBy(
                                          `${idPrefix}-add-prereq-${task.id}`,
                                          '',
                                          depsFieldErrors.prerequisiteTaskId,
                                        )}
                                      >
                                        <option value="">Select prerequisite task</option>
                                        {candidatePrereqs.map((candidate) => (
                                          <option key={candidate.id} value={candidate.id}>
                                            #{candidate.id} {candidate.title}
                                          </option>
                                        ))}
                                      </select>
                                    </FormField>
                                    <Button
                                      type="submit"
                                      size="sm"
                                      disabled={isTaskBusy}
                                    >
                                      Add Prerequisite
                                    </Button>
                                  </form>
                                ) : null}
                              </>
                            );
                          })()}
                        </>
                      )}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="st-task-requests__subsection">
        <div className="st-task-requests__subsection-header">
          <h4 className="st-task-requests__subsection-title">
            {scopeType === 'project'
              ? 'Project Task Requests & Approvals'
              : 'Team Task Requests & Approvals'}
          </h4>
          {isScopeActive ? (
            <Button
              ref={submitRequestToggleRef}
              size="sm"
              disabled={isSubmittingRequest}
              onClick={() => {
                setFeedbackBanner(null);
                if (showSubmitRequest) {
                  closeSubmitRequestForm();
                } else {
                  setRequestFormErrors({});
                  setShowSubmitRequest(true);
                }
              }}
            >
              {showSubmitRequest ? 'Hide Request Form' : 'Submit Task Request'}
            </Button>
          ) : null}
        </div>

        <div className="st-task-requests__toolbar">
          <div className="st-task-requests__filter-group">
            <label
              htmlFor={reqStatusFilterId}
              className="st-task-requests__filter-label"
            >
              Filter Requests by Status
            </label>
            <select
              id={reqStatusFilterId}
              className="st-task-requests__control"
              value={requestStatusFilter}
              onChange={handleRequestStatusFilterChange}
            >
              <option value="all">All Statuses</option>
              <option value="pending">Pending</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>

          <div className="st-task-requests__filter-group">
            <label
              htmlFor={reqTypeFilterId}
              className="st-task-requests__filter-label"
            >
              Filter Requests by Type
            </label>
            <select
              id={reqTypeFilterId}
              className="st-task-requests__control"
              value={requestTypeFilter}
              onChange={handleRequestTypeFilterChange}
            >
              <option value="all">All Types</option>
              {TASK_REQUEST_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <label className="st-task-requests__checkbox-label">
            <input
              type="checkbox"
              checked={mineOnly}
              onChange={handleMineOnlyChange}
            />
            <span>My requests only</span>
          </label>
        </div>

        {showSubmitRequest && isScopeActive ? (
          <form
            className="st-task-requests__form-panel"
            noValidate
            onSubmit={handleRequestSubmit}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') {
                return;
              }
              event.preventDefault();
              event.stopPropagation();
              event.nativeEvent?.stopPropagation?.();
              if (!isSubmittingRequest) {
                closeSubmitRequestForm({ restoreFocus: true });
              }
            }}
          >
            <h5 className="st-task-requests__subsection-title">
              Submit New Task Request
            </h5>

            <FormField
              id={reqTypeId}
              label="Request Type"
              required
              error={requestFormErrors.requestType}
            >
              <select
                ref={requestFormFirstInputRef}
                id={reqTypeId}
                className="st-task-requests__control"
                value={requestForm.requestType}
                onChange={(event) => {
                  const nextType = event.target.value;
                  setRequestFormErrors({});
                  setRequestForm((prev) => ({
                    ...prev,
                    requestType: nextType,
                    taskId:
                      nextType === TASK_REQUEST_TYPES.TASK_CREATION
                        ? ''
                        : prev.taskId,
                  }));
                }}
                aria-required="true"
              >
                {TASK_REQUEST_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </FormField>

            {requestForm.requestType !== TASK_REQUEST_TYPES.TASK_CREATION ? (
              <FormField
                id={reqTaskId}
                label="Target Task"
                required
                hint={
                  activeTasksForRequests.length === 0
                    ? 'No active collaborative tasks exist in this scope yet.'
                    : 'Choose the active task this request applies to.'
                }
                error={requestFormErrors.taskId}
              >
                <select
                  id={reqTaskId}
                  className="st-task-requests__control"
                  value={requestForm.taskId}
                  onChange={(event) =>
                    setRequestForm((prev) => ({
                      ...prev,
                      taskId: event.target.value,
                    }))
                  }
                  aria-required="true"
                  aria-invalid={Boolean(requestFormErrors.taskId)}
                  aria-describedby={getDescribedBy(
                    reqTaskId,
                    'Choose the active task this request applies to.',
                    requestFormErrors.taskId,
                  )}
                >
                  <option value="">Select active task</option>
                  {activeTasksForRequests.map((task) => (
                    <option key={task.id} value={String(task.id)}>
                      #{task.id} {task.title}
                    </option>
                  ))}
                </select>
              </FormField>
            ) : null}

            {requestForm.requestType === TASK_REQUEST_TYPES.TASK_CREATION ? (
              <>
                <FormField
                  id={reqTitleId}
                  label="Proposed Task Title"
                  required
                  hint="3 to 120 characters."
                  error={requestFormErrors.title}
                >
                  <input
                    id={reqTitleId}
                    type="text"
                    className="st-task-requests__control"
                    value={requestForm.title}
                    onChange={(event) =>
                      setRequestForm((prev) => ({
                        ...prev,
                        title: event.target.value,
                      }))
                    }
                    aria-required="true"
                    aria-invalid={Boolean(requestFormErrors.title)}
                    aria-describedby={getDescribedBy(
                      reqTitleId,
                      '3 to 120 characters.',
                      requestFormErrors.title,
                    )}
                  />
                </FormField>

                <FormField
                  id={reqDescId}
                  label="Proposed Description"
                  error={requestFormErrors.description}
                >
                  <textarea
                    id={reqDescId}
                    className="st-task-requests__textarea"
                    value={requestForm.description}
                    onChange={(event) =>
                      setRequestForm((prev) => ({
                        ...prev,
                        description: event.target.value,
                      }))
                    }
                    aria-invalid={Boolean(requestFormErrors.description)}
                  />
                </FormField>

                <div className="st-task-requests__form-grid">
                  <FormField
                    id={reqPriorityId}
                    label="Proposed Priority"
                    error={requestFormErrors.priority}
                  >
                    <select
                      id={reqPriorityId}
                      className="st-task-requests__control"
                      value={requestForm.priority}
                      onChange={(event) =>
                        setRequestForm((prev) => ({
                          ...prev,
                          priority: event.target.value,
                        }))
                      }
                    >
                      {TASK_PRIORITY_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </FormField>

                  <FormField
                    id={reqDueId}
                    label="Proposed Due Date"
                    error={requestFormErrors.dueDate}
                  >
                    <input
                      id={reqDueId}
                      type="date"
                      className="st-task-requests__control"
                      value={requestForm.dueDate}
                      onChange={(event) =>
                        setRequestForm((prev) => ({
                          ...prev,
                          dueDate: event.target.value,
                        }))
                      }
                    />
                  </FormField>

                  <FormField
                    id={reqAssigneeId}
                    label="Proposed Assignee"
                    error={requestFormErrors.assigneeUserId}
                  >
                    <select
                      id={reqAssigneeId}
                      className="st-task-requests__control"
                      value={requestForm.assigneeUserId}
                      onChange={(event) =>
                        setRequestForm((prev) => ({
                          ...prev,
                          assigneeUserId: event.target.value,
                        }))
                      }
                    >
                      <option value="">Unassigned</option>
                      {activeMembers.map((member) => (
                        <option
                          key={member.userId}
                          value={String(member.userId)}
                        >
                          {formatTaskRequestPerson(member)}
                        </option>
                      ))}
                    </select>
                  </FormField>
                </div>
              </>
            ) : null}

            {requestForm.requestType ===
            TASK_REQUEST_TYPES.DEADLINE_PRIORITY_CHANGE ? (
              <div className="st-task-requests__form-grid">
                <FormField
                  id={reqDueId}
                  label="Proposed Due Date"
                  hint="Provide a due date, priority, or both."
                  error={requestFormErrors.dueDate}
                >
                  <input
                    id={reqDueId}
                    type="date"
                    className="st-task-requests__control"
                    value={requestForm.dueDate}
                    onChange={(event) =>
                      setRequestForm((prev) => ({
                        ...prev,
                        dueDate: event.target.value,
                      }))
                    }
                    aria-invalid={Boolean(requestFormErrors.dueDate)}
                    aria-describedby={getDescribedBy(
                      reqDueId,
                      'Provide a due date, priority, or both.',
                      requestFormErrors.dueDate,
                    )}
                  />
                </FormField>

                <FormField
                  id={reqPriorityId}
                  label="Proposed Priority"
                  error={requestFormErrors.priority}
                >
                  <select
                    id={reqPriorityId}
                    className="st-task-requests__control"
                    value={requestForm.priority}
                    onChange={(event) =>
                      setRequestForm((prev) => ({
                        ...prev,
                        priority: event.target.value,
                      }))
                    }
                  >
                    <option value="">Keep existing priority</option>
                    {TASK_PRIORITY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </FormField>
              </div>
            ) : null}

            {requestForm.requestType === TASK_REQUEST_TYPES.TASK_REASSIGNMENT ? (
              <FormField
                id={reqAssigneeId}
                label="Proposed Assignee"
                required
                error={requestFormErrors.assigneeUserId}
              >
                <select
                  id={reqAssigneeId}
                  className="st-task-requests__control"
                  value={requestForm.assigneeUserId}
                  onChange={(event) =>
                    setRequestForm((prev) => ({
                      ...prev,
                      assigneeUserId: event.target.value,
                    }))
                  }
                  aria-required="true"
                  aria-invalid={Boolean(requestFormErrors.assigneeUserId)}
                >
                  <option value="">Select proposed assignee</option>
                  {activeMembers.map((member) => (
                    <option key={member.userId} value={String(member.userId)}>
                      {formatTaskRequestPerson(member)}
                    </option>
                  ))}
                </select>
              </FormField>
            ) : null}

            {requestForm.requestType === TASK_REQUEST_TYPES.TASK_DELETION ? (
              <p className="st-task-requests__muted">
                No payload fields are needed for task deletion. Approval archives
                the selected task and cancels pending requests targeting it.
              </p>
            ) : null}

            <FormField
              id={reqReasonId}
              label="Requester Reason"
              required
              hint="Required (1 to 1000 characters)."
              error={requestFormErrors.requesterReason}
            >
              <textarea
                id={reqReasonId}
                className="st-task-requests__textarea"
                value={requestForm.requesterReason}
                onChange={(event) =>
                  setRequestForm((prev) => ({
                    ...prev,
                    requesterReason: event.target.value,
                  }))
                }
                aria-required="true"
                aria-invalid={Boolean(requestFormErrors.requesterReason)}
                aria-describedby={getDescribedBy(
                  reqReasonId,
                  'Required (1 to 1000 characters).',
                  requestFormErrors.requesterReason,
                )}
              />
            </FormField>

            <div className="st-task-requests__actions">
              <Button type="submit" size="sm" disabled={isSubmittingRequest}>
                {isSubmittingRequest
                  ? 'Submitting Request...'
                  : 'Send Task Request'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={isSubmittingRequest}
                onClick={() => closeSubmitRequestForm({ restoreFocus: true })}
              >
                Cancel Request Form
              </Button>
            </div>
          </form>
        ) : null}

        {loadStatus === 'loading' ? (
          <p className="st-task-requests__status" role="status" aria-live="polite">
            Loading task requests...
          </p>
        ) : requestsError ? (
          <div className="st-task-requests__actions">
            <AuthAlert
              variant={requestsError.variant}
              title="Unable to Load Task Requests"
              role="alert"
            >
              {requestsError.message}
            </AuthAlert>
            <Button
              size="sm"
              variant="secondary"
              disabled={isRefreshing}
              onClick={() => handleRefresh()}
            >
              Retry Requests
            </Button>
          </div>
        ) : requests.length === 0 ? (
          <EmptyState
            icon="tasks"
            title="No task requests found"
            description="No task requests match the selected filters."
          />
        ) : (
          <ul className="st-task-requests__list">
            {requests.map((reqItem) => {
              const statusMeta = getTaskRequestStatusMeta(reqItem.status);
              const isSelfRequester =
                currentUserId !== null &&
                currentUserId !== undefined &&
                Number(reqItem.requesterId) === Number(currentUserId);
              const canApproveReject = canActorApproveOrRejectRequest(reqItem, {
                scopeType,
                currentUserId,
                isTeamLeader,
                isProjectLeader,
                hasWorkloadDelegation,
                isActiveProjectMember,
                isScopeActive,
              });
              const canCancel = canActorCancelRequest(reqItem, {
                currentUserId,
                isScopeActive,
              });
              const hasAnyReviewerRole =
                isTeamLeader || isProjectLeader || hasWorkloadDelegation;
              const summaryLines = summarizeTaskRequestPayload(
                reqItem,
                activeMembers,
                timezone,
              );
              const detailRecord = requestDetailsById[reqItem.id] || reqItem;
              const isExpanded = expandedRequestId === reqItem.id;
              const isReqBusy = busyRequestId === reqItem.id;
              const isDecisionOpen =
                activeDecisionPanel?.request?.id === reqItem.id;
              const isCancelOpen = activeCancelRequestId === reqItem.id;

              const titleText =
                reqItem.targetTask?.title ||
                reqItem.payload?.title ||
                `Request #${reqItem.id}`;

              return (
                <li key={reqItem.id} className="st-task-requests__item">
                  <div className="st-task-requests__item-top">
                    <div className="st-task-requests__item-title-group">
                      <span className="st-task-requests__item-title">
                        Request #{reqItem.id}: {titleText}
                      </span>
                      <span className="st-task-requests__muted">
                        Requested by{' '}
                        {formatTaskRequestPerson(
                          reqItem.requester,
                          reqItem.requesterId,
                        )}
                        {isSelfRequester ? ' (You)' : ''}
                        {reqItem.createdAt
                          ? ` • ${formatTaskRequestTimestamp(
                              reqItem.createdAt,
                              timezone,
                            )}`
                          : ''}
                      </span>
                    </div>
                    <div className="st-task-requests__badges">
                      <Badge variant="blue">
                        {formatTaskRequestType(reqItem.requestType)}
                      </Badge>
                      <Badge variant={statusMeta.variant}>
                        {statusMeta.label}
                      </Badge>
                    </div>
                  </div>

                  <p className="st-task-requests__muted">
                    <strong>Reason:</strong> {reqItem.requesterReason}
                  </p>

                  {summaryLines.length > 0 ? (
                    <ul className="st-task-requests__summary-lines">
                      {summaryLines.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  ) : null}

                  {reqItem.approvalDecision ? (
                    <p className="st-task-requests__muted">
                      <strong>Decision:</strong>{' '}
                      {reqItem.approvalDecision.decision} by{' '}
                      {reqItem.approvalDecision.decidedByName ||
                        `User #${reqItem.approvalDecision.decidedBy}`}{' '}
                      ({reqItem.approvalDecision.authoritySource})
                      {reqItem.approvalDecision.decisionNotes
                        ? ` — "${reqItem.approvalDecision.decisionNotes}"`
                        : ''}
                    </p>
                  ) : null}

                  {isSelfRequester &&
                  reqItem.status === 'pending' &&
                  hasAnyReviewerRole ? (
                    <p className="st-task-requests__muted">
                      Self-approval is not permitted. Another authorized reviewer
                      must approve or reject this request.
                    </p>
                  ) : null}

                  <div className="st-task-requests__actions">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => handleToggleRequestDetails(reqItem)}
                    >
                      {isExpanded ? 'Hide Request Details' : 'Request Details'}
                    </Button>

                    {canApproveReject ? (
                      <>
                        <Button
                          ref={(node) => {
                            decisionTriggerRefs.current[`${reqItem.id}:approve`] =
                              node;
                          }}
                          size="sm"
                          disabled={isReqBusy}
                          onClick={() => openDecisionPanel(reqItem, 'approve')}
                        >
                          Approve Request
                        </Button>
                        <Button
                          ref={(node) => {
                            decisionTriggerRefs.current[`${reqItem.id}:reject`] =
                              node;
                          }}
                          size="sm"
                          variant="danger"
                          disabled={isReqBusy}
                          onClick={() => openDecisionPanel(reqItem, 'reject')}
                        >
                          Reject Request
                        </Button>
                      </>
                    ) : null}

                    {canCancel ? (
                      <Button
                        ref={(node) => {
                          cancelTriggerRefs.current[reqItem.id] = node;
                        }}
                        size="sm"
                        variant="secondary"
                        disabled={isReqBusy}
                        onClick={() => openCancelPanel(reqItem)}
                      >
                        Cancel Request
                      </Button>
                    ) : null}
                  </div>

                  {isExpanded ? (
                    <div
                      className="st-task-requests__detail-panel"
                      role="region"
                      aria-label={`Request #${reqItem.id} Audit Details`}
                    >
                      {loadingDetailId === reqItem.id ? (
                        <p className="st-task-requests__status" role="status">
                          Loading request audit history...
                        </p>
                      ) : detailErrorById[reqItem.id] ? (
                        <AuthAlert variant="red" role="alert">
                          {detailErrorById[reqItem.id]}
                        </AuthAlert>
                      ) : (
                        <>
                          <dl className="st-task-requests__meta-list">
                            <div className="st-task-requests__meta-item">
                              <dt>Scope</dt>
                              <dd>{detailRecord.scopeType}</dd>
                            </div>
                            <div className="st-task-requests__meta-item">
                              <dt>Target Task ID</dt>
                              <dd>
                                {detailRecord.taskId
                                  ? `#${detailRecord.taskId}`
                                  : 'New task on approval'}
                              </dd>
                            </div>
                            <div className="st-task-requests__meta-item">
                              <dt>Resulting Task ID</dt>
                              <dd>
                                {detailRecord.resultingTaskId
                                  ? `#${detailRecord.resultingTaskId}`
                                  : 'None'}
                              </dd>
                            </div>
                          </dl>

                          {Array.isArray(detailRecord.auditHistory) &&
                          detailRecord.auditHistory.length > 0 ? (
                            <div>
                              <h5 className="st-task-requests__subsection-title">
                                Audit History
                              </h5>
                              <ul className="st-task-requests__audit-list">
                                {detailRecord.auditHistory.map((ev, idx) => {
                                  const actionLabel =
                                    ev.actionType || ev.action || 'updated';
                                  const actorDisplay =
                                    ev.actorName || ev.actorDisplayName || null;
                                  const actorId =
                                    ev.actorUserId ?? ev.actorId ?? null;

                                  return (
                                    <li
                                      key={ev.id ?? `${actionLabel}-${idx}`}
                                      className="st-task-requests__audit-item"
                                    >
                                      <strong>{actionLabel}</strong>
                                      {actorDisplay
                                        ? ` by ${actorDisplay}`
                                        : actorId
                                          ? ` by User #${actorId}`
                                          : ''}
                                      {ev.createdAt
                                        ? ` • ${formatTaskRequestTimestamp(
                                            ev.createdAt,
                                            timezone,
                                          )}`
                                        : ''}
                                    </li>
                                  );
                                })}
                              </ul>
                            </div>
                          ) : (
                            <p className="st-task-requests__muted">
                              No audit events recorded for this request.
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  ) : null}

                  {isDecisionOpen ? (
                    <form
                      className="st-task-requests__confirm-panel"
                      role="region"
                      aria-label={
                        activeDecisionPanel.mode === 'approve'
                          ? `Confirm Approve Request #${reqItem.id}`
                          : `Confirm Reject Request #${reqItem.id}`
                      }
                      noValidate
                      onSubmit={handleDecisionSubmit}
                      onKeyDown={(event) => {
                        if (event.key !== 'Escape') {
                          return;
                        }
                        event.preventDefault();
                        event.stopPropagation();
                        event.nativeEvent?.stopPropagation?.();
                        if (!isReqBusy) {
                          closeDecisionPanel({
                            restoreFocus: true,
                            requestId: reqItem.id,
                            mode: activeDecisionPanel.mode,
                          });
                        }
                      }}
                    >
                      <h5 className="st-task-requests__subsection-title">
                        {activeDecisionPanel.mode === 'approve'
                          ? `Approve Request #${reqItem.id}`
                          : `Reject Request #${reqItem.id}`}
                      </h5>

                      {activeDecisionPanel.mode === 'approve' &&
                      reqItem.requestType ===
                        TASK_REQUEST_TYPES.TASK_CREATION ? (
                        <FormField
                          id={decisionAssigneeId}
                          label="Assignee Override (Optional)"
                          error={decisionErrors.assigneeUserId}
                        >
                          <select
                            id={decisionAssigneeId}
                            className="st-task-requests__control"
                            value={decisionAssigneeUserId}
                            onChange={(event) =>
                              setDecisionAssigneeUserId(event.target.value)
                            }
                          >
                            <option value="">
                              Use requested assignee (
                              {reqItem.payload?.assigneeUserId
                                ? `#${reqItem.payload.assigneeUserId}`
                                : 'Unassigned'}
                              )
                            </option>
                            {activeMembers.map((member) => (
                              <option
                                key={member.userId}
                                value={String(member.userId)}
                              >
                                {formatTaskRequestPerson(member)}
                              </option>
                            ))}
                          </select>
                        </FormField>
                      ) : null}

                      <FormField
                        id={decisionNotesId}
                        label="Decision Notes"
                        hint="Optional (up to 1000 characters)."
                        error={decisionErrors.decisionNotes}
                      >
                        <textarea
                          ref={decisionInputRef}
                          id={decisionNotesId}
                          className="st-task-requests__textarea"
                          value={decisionNotes}
                          onChange={(event) =>
                            setDecisionNotes(event.target.value)
                          }
                          aria-invalid={Boolean(decisionErrors.decisionNotes)}
                          aria-describedby={getDescribedBy(
                            decisionNotesId,
                            'Optional (up to 1000 characters).',
                            decisionErrors.decisionNotes,
                          )}
                        />
                      </FormField>

                      <div className="st-task-requests__actions">
                        <Button
                          type="submit"
                          size="sm"
                          variant={
                            activeDecisionPanel.mode === 'approve'
                              ? 'primary'
                              : 'danger'
                          }
                          disabled={isReqBusy}
                        >
                          {isReqBusy
                            ? activeDecisionPanel.mode === 'approve'
                              ? 'Approving...'
                              : 'Rejecting...'
                            : activeDecisionPanel.mode === 'approve'
                              ? 'Confirm Approve'
                              : 'Confirm Reject'}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={isReqBusy}
                          onClick={() =>
                            closeDecisionPanel({
                              restoreFocus: true,
                              requestId: reqItem.id,
                              mode: activeDecisionPanel.mode,
                            })
                          }
                        >
                          Close Decision Panel
                        </Button>
                      </div>
                    </form>
                  ) : null}

                  {isCancelOpen ? (
                    <form
                      className="st-task-requests__confirm-panel"
                      role="region"
                      aria-label={`Confirm Cancel Request #${reqItem.id}`}
                      noValidate
                      onSubmit={(event) => handleCancelSubmit(event, reqItem)}
                      onKeyDown={(event) => {
                        if (event.key !== 'Escape') {
                          return;
                        }
                        event.preventDefault();
                        event.stopPropagation();
                        event.nativeEvent?.stopPropagation?.();
                        if (!isReqBusy) {
                          closeCancelPanel({
                            restoreFocus: true,
                            requestId: reqItem.id,
                          });
                        }
                      }}
                    >
                      <h5 className="st-task-requests__subsection-title">
                        Cancel Request #{reqItem.id}
                      </h5>

                      <FormField
                        id={cancelReasonId}
                        label="Cancellation Reason"
                        hint="Optional (up to 500 characters)."
                        error={cancelErrors.reason}
                      >
                        <input
                          ref={cancelInputRef}
                          id={cancelReasonId}
                          type="text"
                          className="st-task-requests__control"
                          value={cancelReason}
                          onChange={(event) =>
                            setCancelReason(event.target.value)
                          }
                          aria-invalid={Boolean(cancelErrors.reason)}
                        />
                      </FormField>

                      <div className="st-task-requests__actions">
                        <Button
                          type="submit"
                          size="sm"
                          variant="danger"
                          disabled={isReqBusy}
                        >
                          {isReqBusy ? 'Cancelling...' : 'Confirm Cancel Request'}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={isReqBusy}
                          onClick={() =>
                            closeCancelPanel({
                              restoreFocus: true,
                              requestId: reqItem.id,
                            })
                          }
                        >
                          Keep Request
                        </Button>
                      </div>
                    </form>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );

  if (scopeType === 'project') {
    return (
      <section
        className="st-task-requests st-task-requests--project"
        aria-labelledby={panelHeadingId}
      >
        {content}
      </section>
    );
  }

  return (
    <SectionCard
      title="Team Tasks & Requests"
      subtitle="Manage collaborative tasks, submit change requests, and review approvals"
      action={refreshBtn}
    >
      {content}
    </SectionCard>
  );
}

export default ScopedTaskRequestsPanel;
