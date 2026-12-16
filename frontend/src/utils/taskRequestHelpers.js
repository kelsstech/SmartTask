/*
 * Pure constants, authorization helpers, validation, formatting, and
 * API-coordination helpers for Collaborative Tasks and Task Requests & Approvals.
 * Backend authorization remains authoritative for every operation.
 */

import { formatActivityTimestamp } from './teamActivityHelpers.js';
import { formatTeamDetailError, parseRouteTeamId } from './teamDetailHelpers.js';

export const TASK_REQUEST_TYPES = Object.freeze({
  TASK_CREATION: 'task_creation',
  DEADLINE_PRIORITY_CHANGE: 'deadline_priority_change',
  TASK_DELETION: 'task_deletion',
  TASK_REASSIGNMENT: 'task_reassignment',
});

export const TASK_REQUEST_TYPE_OPTIONS = Object.freeze([
  { value: TASK_REQUEST_TYPES.TASK_CREATION, label: 'New Task Request' },
  {
    value: TASK_REQUEST_TYPES.DEADLINE_PRIORITY_CHANGE,
    label: 'Deadline / Priority Change',
  },
  { value: TASK_REQUEST_TYPES.TASK_REASSIGNMENT, label: 'Task Reassignment' },
  { value: TASK_REQUEST_TYPES.TASK_DELETION, label: 'Task Deletion' },
]);

export const TASK_REQUEST_TYPE_LABELS = Object.freeze({
  [TASK_REQUEST_TYPES.TASK_CREATION]: 'New Task',
  [TASK_REQUEST_TYPES.DEADLINE_PRIORITY_CHANGE]: 'Deadline / Priority',
  [TASK_REQUEST_TYPES.TASK_DELETION]: 'Task Deletion',
  [TASK_REQUEST_TYPES.TASK_REASSIGNMENT]: 'Task Reassignment',
});

export const TASK_REQUEST_STATUS_META = Object.freeze({
  pending: { label: 'Pending', variant: 'amber' },
  approved: { label: 'Approved', variant: 'green' },
  rejected: { label: 'Rejected', variant: 'red' },
  cancelled: { label: 'Cancelled', variant: 'neutral' },
});

export const TASK_STATUS_META = Object.freeze({
  pending: { label: 'Pending', variant: 'neutral' },
  in_progress: { label: 'In Progress', variant: 'blue' },
  completed: { label: 'Completed', variant: 'green' },
});

export const TASK_PRIORITY_OPTIONS = Object.freeze([
  { value: 'low', label: 'Low', variant: 'neutral' },
  { value: 'medium', label: 'Medium', variant: 'amber' },
  { value: 'high', label: 'High', variant: 'red' },
]);

export const TASK_TITLE_MIN = 3;
export const TASK_TITLE_MAX = 120;
export const TASK_DESCRIPTION_MAX = 500;
export const ASSIGNMENT_REASON_MAX = 500;
export const REQUESTER_REASON_MIN = 1;
export const REQUESTER_REASON_MAX = 1000;
export const DECISION_NOTES_MAX = 1000;
export const CANCEL_REASON_MAX = 500;
export const REOPEN_REASON_MIN = 3;
export const REOPEN_REASON_MAX = 1000;

function normalizePriorityLabel(priority) {
  const match = TASK_PRIORITY_OPTIONS.find((item) => item.value === priority);
  return match ? match.label : priority ? String(priority) : 'Unknown';
}

export function getPriorityMeta(priority) {
  return (
    TASK_PRIORITY_OPTIONS.find((item) => item.value === priority) || {
      value: priority || 'medium',
      label: normalizePriorityLabel(priority),
      variant: 'neutral',
    }
  );
}

export function getTaskStatusMeta(status) {
  return (
    TASK_STATUS_META[status] || {
      label: status ? String(status) : 'Unknown',
      variant: 'neutral',
    }
  );
}

export function getTaskRequestStatusMeta(status) {
  return (
    TASK_REQUEST_STATUS_META[status] || {
      label: status ? String(status) : 'Unknown',
      variant: 'neutral',
    }
  );
}

export function formatTaskRequestType(requestType) {
  if (typeof requestType !== 'string' || !requestType.trim()) {
    return 'Task Request';
  }
  const clean = requestType.trim();
  return TASK_REQUEST_TYPE_LABELS[clean] || clean;
}

export function formatTaskRequestTimestamp(isoString, timezone = 'UTC') {
  if (!isoString) {
    return null;
  }
  return formatActivityTimestamp(isoString, timezone);
}

export function formatDueDateForInput(dueDate) {
  if (!dueDate) {
    return '';
  }
  const text = String(dueDate).trim();
  const datePrefixMatch = /^(\d{4}-\d{2}-\d{2})/.exec(text);
  if (datePrefixMatch) {
    return datePrefixMatch[1];
  }
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) {
    return '';
  }
  return parsed.toISOString().slice(0, 10);
}

export function formatTaskDueDateDisplay(dueDate, timezone = 'UTC') {
  if (!dueDate) {
    return 'No deadline';
  }
  const text = String(dueDate).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return text;
  }
  return formatActivityTimestamp(text, timezone) || text;
}

export function formatTaskRequestPerson(person, fallbackUserId = null) {
  if (person && typeof person === 'object') {
    const displayName = person.displayName || person.display_name || null;
    const username = person.username || null;
    const userId = person.userId ?? person.user_id ?? fallbackUserId;
    if (displayName && username) {
      return `${displayName} (@${username})`;
    }
    if (displayName) {
      return displayName;
    }
    if (username) {
      return `@${username}`;
    }
    if (userId) {
      return `User #${userId}`;
    }
    return 'Unknown User';
  }

  if (fallbackUserId) {
    return `User #${fallbackUserId}`;
  }
  return 'Unassigned';
}

export function resolveMemberDisplayLabel(userId, members = []) {
  const numericId = Number(userId);
  if (!Number.isSafeInteger(numericId) || numericId <= 0) {
    return null;
  }
  const match = Array.isArray(members)
    ? members.find((m) => Number(m?.userId ?? m?.id) === numericId)
    : null;
  if (!match) {
    return `User #${numericId}`;
  }
  return formatTaskRequestPerson(match, numericId);
}

export function canActorDirectlyManageTasks({
  isTeamLeader = false,
  isScopeActive = true,
} = {}) {
  if (!isScopeActive) {
    return false;
  }
  return Boolean(isTeamLeader);
}

export function canActorApproveOrRejectRequest(
  request,
  {
    scopeType = 'team',
    currentUserId = null,
    isTeamLeader = false,
    isProjectLeader = false,
    hasWorkloadDelegation = false,
    isActiveProjectMember = false,
    isScopeActive = true,
  } = {},
) {
  if (!isScopeActive || !request || request.status !== 'pending') {
    return false;
  }

  if (
    currentUserId !== null &&
    currentUserId !== undefined &&
    Number(request.requesterId) === Number(currentUserId)
  ) {
    return false;
  }

  if (isTeamLeader) {
    return true;
  }

  const effectiveScope = request.scopeType || scopeType;
  if (effectiveScope === 'project' && isProjectLeader) {
    return true;
  }

  if (
    hasWorkloadDelegation &&
    request.requestType === TASK_REQUEST_TYPES.TASK_REASSIGNMENT
  ) {
    if (effectiveScope === 'team') {
      return true;
    }
    if (effectiveScope === 'project') {
      return Boolean(isActiveProjectMember);
    }
  }

  return false;
}

export function canActorCancelRequest(request, { currentUserId = null, isScopeActive = true } = {}) {
  if (!isScopeActive || !request || request.status !== 'pending') {
    return false;
  }
  if (currentUserId === null || currentUserId === undefined) {
    return false;
  }
  return Number(request.requesterId) === Number(currentUserId);
}

export function resolveActorDelegationStatus(delegations = [], currentUserId = null) {
  if (!Array.isArray(delegations) || currentUserId === null || currentUserId === undefined) {
    return false;
  }
  return delegations.some(
    (item) =>
      item &&
      item.status === 'active' &&
      item.category === 'workload_redistribution' &&
      Number(item.userId) === Number(currentUserId),
  );
}

export function formatTaskRequestError(res, fallbackMessage) {
  const base = formatTeamDetailError(
    res,
    fallbackMessage || 'Unable to complete task request operation.',
  );

  if (!res || res.unavailable || res.status >= 500 || res.status === 0) {
    return {
      ...base,
      variant: 'blue',
      message:
        res?.message ||
        'Task request service is temporarily unavailable. Please try again.',
    };
  }

  if (res.code === 'CSRF_INVALID') {
    return {
      ...base,
      variant: 'red',
      status: 403,
      code: 'CSRF_INVALID',
      message:
        res.message ||
        'Security token expired or invalid. Refresh and try again.',
    };
  }

  if (res.code === 'SELF_APPROVAL_FORBIDDEN') {
    return {
      ...base,
      variant: 'red',
      status: 403,
      code: 'SELF_APPROVAL_FORBIDDEN',
      message:
        res.message || 'You cannot approve your own task request.',
    };
  }

  if (
    res.code === 'PROJECT_ARCHIVED' ||
    res.code === 'TASK_ARCHIVED' ||
    res.code === 'TEAM_ARCHIVED'
  ) {
    return {
      ...base,
      variant: 'amber',
      status: 409,
      code: res.code,
      message: res.message || base.message,
    };
  }

  if (res.status === 409 || res.status === 404 || res.status === 422) {
    return {
      ...base,
      variant: res.status === 409 ? 'amber' : 'red',
      status: res.status,
      code: res.code || null,
      message: res.message || base.message,
    };
  }

  return base;
}

export function summarizeTaskRequestPayload(request, members = [], timezone = 'UTC') {
  if (!request) {
    return [];
  }
  const payload = request.payload || {};
  const lines = [];

  if (request.requestType === TASK_REQUEST_TYPES.TASK_CREATION) {
    if (payload.title) {
      lines.push(`Proposed title: ${payload.title}`);
    }
    if (payload.priority) {
      lines.push(`Priority: ${normalizePriorityLabel(payload.priority)}`);
    }
    if (payload.dueDate) {
      lines.push(`Due date: ${formatTaskDueDateDisplay(payload.dueDate, timezone)}`);
    }
    if (payload.assigneeUserId) {
      lines.push(
        `Proposed assignee: ${resolveMemberDisplayLabel(payload.assigneeUserId, members)}`,
      );
    } else {
      lines.push('Proposed assignee: Unassigned');
    }
    if (payload.description) {
      lines.push(`Description: ${payload.description}`);
    }
    return lines;
  }

  if (request.requestType === TASK_REQUEST_TYPES.DEADLINE_PRIORITY_CHANGE) {
    if (Object.prototype.hasOwnProperty.call(payload, 'dueDate')) {
      lines.push(
        payload.dueDate
          ? `Proposed due date: ${formatTaskDueDateDisplay(payload.dueDate, timezone)}`
          : 'Proposed due date: Clear deadline',
      );
    }
    if (Object.prototype.hasOwnProperty.call(payload, 'priority') && payload.priority) {
      lines.push(`Proposed priority: ${normalizePriorityLabel(payload.priority)}`);
    }
    return lines;
  }

  if (request.requestType === TASK_REQUEST_TYPES.TASK_REASSIGNMENT) {
    if (payload.assigneeUserId) {
      lines.push(
        `Proposed assignee: ${resolveMemberDisplayLabel(payload.assigneeUserId, members)}`,
      );
    }
    return lines;
  }

  if (request.requestType === TASK_REQUEST_TYPES.TASK_DELETION) {
    lines.push('Action: Archive target task upon approval');
    return lines;
  }

  return lines;
}

function validateCommonTitle(title, errors) {
  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  if (!cleanTitle) {
    errors.title = 'Task title is required.';
  } else if (cleanTitle.length < TASK_TITLE_MIN) {
    errors.title = `Task title must be at least ${TASK_TITLE_MIN} characters.`;
  } else if (cleanTitle.length > TASK_TITLE_MAX) {
    errors.title = `Task title cannot exceed ${TASK_TITLE_MAX} characters.`;
  }
  return cleanTitle;
}

function validateCommonDescription(description, errors) {
  const cleanDescription = typeof description === 'string' ? description.trim() : '';
  if (cleanDescription.length > TASK_DESCRIPTION_MAX) {
    errors.description = `Description cannot exceed ${TASK_DESCRIPTION_MAX} characters.`;
  }
  return cleanDescription;
}

function validateCommonPriority(priority, errors, { required = false } = {}) {
  const clean = typeof priority === 'string' ? priority.trim() : '';
  if (!clean) {
    if (required) {
      errors.priority = 'Priority is required.';
    }
    return '';
  }
  if (!TASK_PRIORITY_OPTIONS.some((item) => item.value === clean)) {
    errors.priority = 'Priority must be low, medium, or high.';
  }
  return clean;
}

export function validateDirectCreateTaskForm({
  title = '',
  description = '',
  priority = 'medium',
  dueDate = '',
  assigneeUserId = '',
  assignmentReason = '',
} = {}) {
  const errors = {};
  validateCommonTitle(title, errors);
  validateCommonDescription(description, errors);
  validateCommonPriority(priority || 'medium', errors, { required: true });

  const parsedAssignee =
    assigneeUserId !== '' && assigneeUserId !== null && assigneeUserId !== undefined
      ? parseRouteTeamId(assigneeUserId)
      : null;

  if (assigneeUserId !== '' && assigneeUserId !== null && assigneeUserId !== undefined && !parsedAssignee) {
    errors.assigneeUserId = 'Select a valid active member.';
  }

  const cleanReason =
    typeof assignmentReason === 'string' ? assignmentReason.trim() : '';
  if (cleanReason.length > ASSIGNMENT_REASON_MAX) {
    errors.assignmentReason = `Assignment reason cannot exceed ${ASSIGNMENT_REASON_MAX} characters.`;
  } else if (cleanReason && !parsedAssignee) {
    errors.assignmentReason =
      'Select an assignee before entering an assignment reason.';
  }

  if (dueDate && typeof dueDate === 'string' && dueDate.trim()) {
    const cleanDate = dueDate.trim();
    if (!/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(cleanDate)) {
      errors.dueDate = 'Enter a valid due date (YYYY-MM-DD).';
    }
  }

  return errors;
}

export function validateDirectEditTaskForm({
  title = '',
  description = '',
  priority = 'medium',
  dueDate = '',
} = {}) {
  const errors = {};
  validateCommonTitle(title, errors);
  validateCommonDescription(description, errors);
  validateCommonPriority(priority || 'medium', errors, { required: true });

  if (dueDate && typeof dueDate === 'string' && dueDate.trim()) {
    const cleanDate = dueDate.trim();
    if (!/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(cleanDate)) {
      errors.dueDate = 'Enter a valid due date (YYYY-MM-DD).';
    }
  }

  return errors;
}

export function validateDirectReassignTaskForm({
  assigneeUserId = '',
  reason = '',
} = {}) {
  const errors = {};
  if (!parseRouteTeamId(assigneeUserId)) {
    errors.assigneeUserId = 'Select a valid active member.';
  }

  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (cleanReason.length > ASSIGNMENT_REASON_MAX) {
    errors.reason = `Reassignment reason cannot exceed ${ASSIGNMENT_REASON_MAX} characters.`;
  }
  return errors;
}

export function validateRestoreTaskForm({
  replacementAssigneeUserId = '',
  reason = '',
  requireReplacement = false,
} = {}) {
  const errors = {};
  const hasReplacement =
    replacementAssigneeUserId !== '' &&
    replacementAssigneeUserId !== null &&
    replacementAssigneeUserId !== undefined;

  if (requireReplacement && !parseRouteTeamId(replacementAssigneeUserId)) {
    errors.replacementAssigneeUserId =
      'Select an active member to take over this task.';
  } else if (hasReplacement && !parseRouteTeamId(replacementAssigneeUserId)) {
    errors.replacementAssigneeUserId = 'Select a valid replacement assignee.';
  }

  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (cleanReason.length > ASSIGNMENT_REASON_MAX) {
    errors.reason = `Restoration reason cannot exceed ${ASSIGNMENT_REASON_MAX} characters.`;
  }
  return errors;
}

export function validateTaskRequestSubmissionForm({
  requestType = TASK_REQUEST_TYPES.TASK_CREATION,
  taskId = '',
  title = '',
  description = '',
  priority = 'medium',
  dueDate = '',
  assigneeUserId = '',
  requesterReason = '',
} = {}) {
  const errors = {};
  const cleanType = typeof requestType === 'string' ? requestType.trim() : '';
  if (!Object.values(TASK_REQUEST_TYPES).includes(cleanType)) {
    errors.requestType = 'Select a valid task request type.';
  }

  const cleanReason =
    typeof requesterReason === 'string' ? requesterReason.trim() : '';
  if (cleanReason.length < REQUESTER_REASON_MIN) {
    errors.requesterReason = 'Please explain why this request is needed.';
  } else if (cleanReason.length > REQUESTER_REASON_MAX) {
    errors.requesterReason = `Reason cannot exceed ${REQUESTER_REASON_MAX} characters.`;
  }

  if (cleanType !== TASK_REQUEST_TYPES.TASK_CREATION) {
    if (!parseRouteTeamId(taskId)) {
      errors.taskId = 'Select a target collaborative task.';
    }
  }

  if (cleanType === TASK_REQUEST_TYPES.TASK_CREATION) {
    validateCommonTitle(title, errors);
    validateCommonDescription(description, errors);
    validateCommonPriority(priority || 'medium', errors, { required: true });
    if (
      assigneeUserId !== '' &&
      assigneeUserId !== null &&
      assigneeUserId !== undefined &&
      !parseRouteTeamId(assigneeUserId)
    ) {
      errors.assigneeUserId = 'Select a valid proposed assignee.';
    }
  }

  if (cleanType === TASK_REQUEST_TYPES.DEADLINE_PRIORITY_CHANGE) {
    const cleanDueDate = typeof dueDate === 'string' ? dueDate.trim() : '';
    const cleanPriority = validateCommonPriority(priority, errors, {
      required: false,
    });
    if (!cleanDueDate && !cleanPriority) {
      errors.dueDate =
        'Provide a proposed due date, a proposed priority, or both.';
    }
  }

  if (cleanType === TASK_REQUEST_TYPES.TASK_REASSIGNMENT) {
    if (!parseRouteTeamId(assigneeUserId)) {
      errors.assigneeUserId = 'Select a valid proposed assignee.';
    }
  }

  return errors;
}

export function validateDecisionForm({
  decisionNotes = '',
  requestType = '',
  assigneeUserId = '',
} = {}) {
  const errors = {};
  const cleanNotes =
    typeof decisionNotes === 'string' ? decisionNotes.trim() : '';
  if (cleanNotes.length > DECISION_NOTES_MAX) {
    errors.decisionNotes = `Decision notes cannot exceed ${DECISION_NOTES_MAX} characters.`;
  }

  if (
    requestType === TASK_REQUEST_TYPES.TASK_CREATION &&
    assigneeUserId !== '' &&
    assigneeUserId !== null &&
    assigneeUserId !== undefined &&
    !parseRouteTeamId(assigneeUserId)
  ) {
    errors.assigneeUserId = 'Select a valid assignee override or keep default.';
  }

  return errors;
}

export function validateCancelRequestForm({ reason = '' } = {}) {
  const errors = {};
  const clean = typeof reason === 'string' ? reason.trim() : '';
  if (clean.length > CANCEL_REASON_MAX) {
    errors.reason = `Cancellation reason cannot exceed ${CANCEL_REASON_MAX} characters.`;
  }
  return errors;
}

export function validateProgressValue(progress) {
  if (
    typeof progress === 'boolean' ||
    progress === '' ||
    progress === null ||
    progress === undefined ||
    (typeof progress === 'string' && progress.trim() === '')
  ) {
    return 'Progress must be a whole number between 0 and 99. Use Complete Task for 100%.';
  }
  const numeric = Number(progress);
  if (!Number.isInteger(numeric) || numeric < 0 || numeric > 99) {
    return 'Progress must be a whole number between 0 and 99. Use Complete Task for 100%.';
  }
  return null;
}

export function validateReopenProgressValue(progress) {
  if (
    typeof progress === 'boolean' ||
    progress === '' ||
    progress === null ||
    progress === undefined ||
    (typeof progress === 'string' && progress.trim() === '')
  ) {
    return 'Reopen progress must be a whole number between 1 and 99.';
  }
  const numeric = Number(progress);
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > 99) {
    return 'Reopen progress must be a whole number between 1 and 99.';
  }
  return null;
}

export function validateReopenForm({ progress = 50, reason = '' } = {}) {
  const errors = {};
  const progressErr = validateReopenProgressValue(progress);
  if (progressErr) {
    errors.progress = progressErr;
  }
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (cleanReason.length < REOPEN_REASON_MIN) {
    errors.reason = `Reopen reason must be at least ${REOPEN_REASON_MIN} characters.`;
  } else if (cleanReason.length > REOPEN_REASON_MAX) {
    errors.reason = `Reopen reason cannot exceed ${REOPEN_REASON_MAX} characters.`;
  }
  return errors;
}

export async function loadScopedTaskRequestsData({
  scopeType,
  scopeId,
  filters = {},
  listTeamTaskRequestsFn,
  listProjectTaskRequestsFn,
}) {
  const parsedId = parseRouteTeamId(scopeId);
  const fetcher =
    scopeType === 'project' ? listProjectTaskRequestsFn : listTeamTaskRequestsFn;

  if (!parsedId || typeof fetcher !== 'function') {
    return {
      ok: false,
      error: formatTaskRequestError(null, 'Unable to load task requests.'),
    };
  }

  const res = await fetcher(parsedId, filters);
  if (!res?.ok) {
    return {
      ok: false,
      error: formatTaskRequestError(res, 'Unable to load task requests.'),
    };
  }

  return {
    ok: true,
    requests: Array.isArray(res.data?.requests) ? res.data.requests : [],
    scope: res.data?.scope || null,
  };
}

export async function loadScopedTasksData({
  scopeType,
  scopeId,
  filters = {},
  listTeamTasksFn,
  listProjectTasksFn,
}) {
  const parsedId = parseRouteTeamId(scopeId);
  const fetcher = scopeType === 'project' ? listProjectTasksFn : listTeamTasksFn;

  if (!parsedId || typeof fetcher !== 'function') {
    return {
      ok: false,
      error: formatTaskRequestError(null, 'Unable to load collaborative tasks.'),
    };
  }

  const res = await fetcher(parsedId, filters);
  if (!res?.ok) {
    return {
      ok: false,
      error: formatTaskRequestError(res, 'Unable to load collaborative tasks.'),
    };
  }

  return {
    ok: true,
    tasks: Array.isArray(res.data?.tasks) ? res.data.tasks : [],
    scope: res.data?.scope || null,
  };
}

export async function submitScopedTaskRequestAction({
  scopeType,
  scopeId,
  formValues,
  inFlightLock,
  submitTeamTaskRequestFn,
  submitProjectTaskRequestFn,
}) {
  if (inFlightLock?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  const fieldErrors = validateTaskRequestSubmissionForm(formValues);
  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  const parsedScopeId = parseRouteTeamId(scopeId);
  const submitter =
    scopeType === 'project' ? submitProjectTaskRequestFn : submitTeamTaskRequestFn;
  if (!parsedScopeId || typeof submitter !== 'function') {
    return {
      ok: false,
      error: formatTaskRequestError(null, 'Unable to submit task request.'),
    };
  }

  const cleanType = formValues.requestType;
  const requesterReason = String(formValues.requesterReason).trim();
  let payload = {};
  let taskId = null;

  if (cleanType === TASK_REQUEST_TYPES.TASK_CREATION) {
    payload = {
      title: String(formValues.title).trim(),
      description: formValues.description?.trim()
        ? formValues.description.trim()
        : null,
      priority: formValues.priority || 'medium',
      dueDate: formValues.dueDate?.trim() ? formValues.dueDate.trim() : null,
      assigneeUserId: formValues.assigneeUserId
        ? Number(formValues.assigneeUserId)
        : null,
    };
  } else {
    taskId = Number(formValues.taskId);
    if (cleanType === TASK_REQUEST_TYPES.DEADLINE_PRIORITY_CHANGE) {
      payload = {};
      if (formValues.dueDate && String(formValues.dueDate).trim()) {
        payload.dueDate = String(formValues.dueDate).trim();
      }
      if (formValues.priority && String(formValues.priority).trim()) {
        payload.priority = String(formValues.priority).trim();
      }
    } else if (cleanType === TASK_REQUEST_TYPES.TASK_REASSIGNMENT) {
      payload = {
        assigneeUserId: Number(formValues.assigneeUserId),
      };
    } else if (cleanType === TASK_REQUEST_TYPES.TASK_DELETION) {
      payload = {};
    }
  }

  if (inFlightLock) {
    inFlightLock.current = true;
  }

  try {
    const res = await submitter(parsedScopeId, {
      requestType: cleanType,
      taskId,
      payload,
      requesterReason,
    });
    if (!res?.ok) {
      return {
        ok: false,
        error: formatTaskRequestError(res, 'Unable to submit task request.'),
      };
    }
    return {
      ok: true,
      request: res.data?.request || null,
    };
  } finally {
    if (inFlightLock) {
      inFlightLock.current = false;
    }
  }
}

export async function submitDirectCreateTaskAction({
  scopeType,
  scopeId,
  formValues,
  inFlightLock,
  createTeamTaskFn,
  createProjectTaskFn,
}) {
  if (inFlightLock?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  const fieldErrors = validateDirectCreateTaskForm(formValues);
  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  const parsedScopeId = parseRouteTeamId(scopeId);
  const creator =
    scopeType === 'project' ? createProjectTaskFn : createTeamTaskFn;
  if (!parsedScopeId || typeof creator !== 'function') {
    return {
      ok: false,
      error: formatTaskRequestError(null, 'Unable to create collaborative task.'),
    };
  }

  const assigneeUserId = formValues.assigneeUserId
    ? Number(formValues.assigneeUserId)
    : null;
  const payload = {
    title: String(formValues.title).trim(),
    description: formValues.description?.trim()
      ? formValues.description.trim()
      : null,
    priority: formValues.priority || 'medium',
    dueDate: formValues.dueDate?.trim() ? formValues.dueDate.trim() : null,
    assigneeUserId,
  };
  if (assigneeUserId && formValues.assignmentReason?.trim()) {
    payload.assignmentReason = formValues.assignmentReason.trim();
  }

  if (inFlightLock) {
    inFlightLock.current = true;
  }

  try {
    const res = await creator(parsedScopeId, payload);
    if (!res?.ok) {
      return {
        ok: false,
        error: formatTaskRequestError(res, 'Unable to create collaborative task.'),
      };
    }
    return {
      ok: true,
      task: res.data?.task || null,
    };
  } finally {
    if (inFlightLock) {
      inFlightLock.current = false;
    }
  }
}

export async function submitApproveRequestAction({
  requestId,
  requestType,
  decisionNotes = '',
  assigneeUserId = '',
  inFlightLock,
  approveTaskRequestFn,
}) {
  if (inFlightLock?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  const fieldErrors = validateDecisionForm({
    decisionNotes,
    requestType,
    assigneeUserId,
  });
  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  const parsedId = parseRouteTeamId(requestId);
  if (!parsedId || typeof approveTaskRequestFn !== 'function') {
    return {
      ok: false,
      error: formatTaskRequestError(null, 'Unable to approve task request.'),
    };
  }

  const payload = {};
  if (typeof decisionNotes === 'string' && decisionNotes.trim()) {
    payload.decisionNotes = decisionNotes.trim();
  }
  if (
    requestType === TASK_REQUEST_TYPES.TASK_CREATION &&
    assigneeUserId !== '' &&
    assigneeUserId !== null &&
    assigneeUserId !== undefined
  ) {
    payload.assigneeUserId = Number(assigneeUserId);
  }

  if (inFlightLock) {
    inFlightLock.current = true;
  }

  try {
    const res = await approveTaskRequestFn(parsedId, payload);
    if (!res?.ok) {
      return {
        ok: false,
        error: formatTaskRequestError(res, 'Unable to approve task request.'),
      };
    }
    return {
      ok: true,
      request: res.data?.request || null,
      task: res.data?.task || null,
      cancelledRequestIds: Array.isArray(res.data?.cancelledRequestIds)
        ? res.data.cancelledRequestIds
        : [],
    };
  } finally {
    if (inFlightLock) {
      inFlightLock.current = false;
    }
  }
}

export async function submitRejectRequestAction({
  requestId,
  decisionNotes = '',
  inFlightLock,
  rejectTaskRequestFn,
}) {
  if (inFlightLock?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  const fieldErrors = validateDecisionForm({ decisionNotes });
  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  const parsedId = parseRouteTeamId(requestId);
  if (!parsedId || typeof rejectTaskRequestFn !== 'function') {
    return {
      ok: false,
      error: formatTaskRequestError(null, 'Unable to reject task request.'),
    };
  }

  const payload = {};
  if (typeof decisionNotes === 'string' && decisionNotes.trim()) {
    payload.decisionNotes = decisionNotes.trim();
  }

  if (inFlightLock) {
    inFlightLock.current = true;
  }

  try {
    const res = await rejectTaskRequestFn(parsedId, payload);
    if (!res?.ok) {
      return {
        ok: false,
        error: formatTaskRequestError(res, 'Unable to reject task request.'),
      };
    }
    return {
      ok: true,
      request: res.data?.request || null,
    };
  } finally {
    if (inFlightLock) {
      inFlightLock.current = false;
    }
  }
}

export async function submitCancelRequestAction({
  requestId,
  reason = '',
  inFlightLock,
  cancelTaskRequestFn,
}) {
  if (inFlightLock?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  const fieldErrors = validateCancelRequestForm({ reason });
  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  const parsedId = parseRouteTeamId(requestId);
  if (!parsedId || typeof cancelTaskRequestFn !== 'function') {
    return {
      ok: false,
      error: formatTaskRequestError(null, 'Unable to cancel task request.'),
    };
  }

  const payload = {};
  if (typeof reason === 'string' && reason.trim()) {
    payload.reason = reason.trim();
  }

  if (inFlightLock) {
    inFlightLock.current = true;
  }

  try {
    const res = await cancelTaskRequestFn(parsedId, payload);
    if (!res?.ok) {
      return {
        ok: false,
        error: formatTaskRequestError(res, 'Unable to cancel task request.'),
      };
    }
    return {
      ok: true,
      request: res.data?.request || null,
    };
  } finally {
    if (inFlightLock) {
      inFlightLock.current = false;
    }
  }
}

export async function submitCollaborativeTaskAction({
  actionType,
  taskId,
  payload = {},
  inFlightLock,
  actions = {},
}) {
  if (inFlightLock?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  const parsedTaskId = parseRouteTeamId(taskId);
  if (!parsedTaskId) {
    return {
      ok: false,
      error: formatTaskRequestError(null, 'Invalid collaborative task ID.'),
    };
  }

  if (actionType === 'progress') {
    const err = validateProgressValue(payload.progress);
    if (err) {
      return { ok: false, fieldErrors: { progress: err } };
    }
  } else if (actionType === 'reopen') {
    const fieldErrors = validateReopenForm(payload);
    if (Object.keys(fieldErrors).length > 0) {
      return { ok: false, fieldErrors };
    }
  } else if (actionType === 'editDetails') {
    const fieldErrors = validateDirectEditTaskForm(payload);
    if (Object.keys(fieldErrors).length > 0) {
      return { ok: false, fieldErrors };
    }
  } else if (actionType === 'reassign') {
    const fieldErrors = validateDirectReassignTaskForm(payload);
    if (Object.keys(fieldErrors).length > 0) {
      return { ok: false, fieldErrors };
    }
  } else if (actionType === 'restore') {
    const fieldErrors = validateRestoreTaskForm(payload);
    if (Object.keys(fieldErrors).length > 0) {
      return { ok: false, fieldErrors };
    }
  }

  const fnMap = {
    progress: actions.updateCollaborativeTaskProgressFn,
    complete: actions.completeCollaborativeTaskFn,
    reopen: actions.reopenCollaborativeTaskFn,
    archive: actions.archiveCollaborativeTaskFn,
    editDetails: actions.updateCollaborativeTaskDetailsFn,
    reassign: actions.reassignCollaborativeTaskFn,
    restore: actions.restoreCollaborativeTaskFn,
  };
  const fn = fnMap[actionType];
  if (typeof fn !== 'function') {
    return {
      ok: false,
      error: formatTaskRequestError(null, 'Task action is unavailable.'),
    };
  }

  if (inFlightLock) {
    inFlightLock.current = true;
  }

  try {
    let res;
    if (actionType === 'progress') {
      res = await fn(parsedTaskId, { progress: Number(payload.progress) });
    } else if (actionType === 'reopen') {
      res = await fn(parsedTaskId, {
        progress: Number(payload.progress),
        reason: String(payload.reason).trim(),
      });
    } else if (actionType === 'editDetails') {
      res = await fn(parsedTaskId, {
        title: String(payload.title).trim(),
        description:
          typeof payload.description === 'string' && payload.description.trim()
            ? payload.description.trim()
            : null,
        priority: payload.priority,
        dueDate:
          typeof payload.dueDate === 'string' && payload.dueDate.trim()
            ? payload.dueDate.trim()
            : null,
      });
    } else if (actionType === 'reassign') {
      const reassignBody = {
        assigneeUserId: Number(payload.assigneeUserId),
      };
      if (typeof payload.reason === 'string' && payload.reason.trim()) {
        reassignBody.reason = payload.reason.trim();
      }
      res = await fn(parsedTaskId, reassignBody);
    } else if (actionType === 'restore') {
      const restoreBody = {};
      if (
        payload.replacementAssigneeUserId !== undefined &&
        payload.replacementAssigneeUserId !== null &&
        String(payload.replacementAssigneeUserId).trim() !== ''
      ) {
        restoreBody.replacementAssigneeUserId = Number(
          payload.replacementAssigneeUserId,
        );
      }
      if (typeof payload.reason === 'string' && payload.reason.trim()) {
        restoreBody.reason = payload.reason.trim();
      }
      res = await fn(parsedTaskId, restoreBody);
    } else {
      res = await fn(parsedTaskId);
    }

    if (!res?.ok) {
      return {
        ok: false,
        res,
        error: formatTaskRequestError(res, 'Unable to update collaborative task.'),
      };
    }
    return {
      ok: true,
      task: res.data?.task || null,
      cancelledRequestIds: Array.isArray(res.data?.cancelledRequestIds)
        ? res.data.cancelledRequestIds
        : [],
    };
  } finally {
    if (inFlightLock) {
      inFlightLock.current = false;
    }
  }
}

export async function loadTaskDependenciesData({
  taskId,
  listDependenciesFn,
}) {
  const parsedTaskId = parseRouteTeamId(taskId);
  if (!parsedTaskId || typeof listDependenciesFn !== 'function') {
    return {
      ok: false,
      error: formatTaskRequestError(null, 'Unable to load task dependencies.'),
    };
  }

  const res = await listDependenciesFn(parsedTaskId);
  if (!res?.ok) {
    return {
      ok: false,
      error: formatTaskRequestError(res, 'Unable to load task dependencies.'),
    };
  }

  return {
    ok: true,
    dependencies: Array.isArray(res.data?.dependencies)
      ? res.data.dependencies
      : [],
    dependents: Array.isArray(res.data?.dependents)
      ? res.data.dependents
      : [],
  };
}

export async function submitAddTaskDependencyAction({
  taskId,
  prerequisiteTaskId,
  inFlightLock,
  addDependencyFn,
}) {
  if (inFlightLock?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  const parsedTaskId = parseRouteTeamId(taskId);
  const parsedPrereqId = parseRouteTeamId(prerequisiteTaskId);
  if (!parsedTaskId || !parsedPrereqId) {
    return {
      ok: false,
      fieldErrors: {
        prerequisiteTaskId: 'Select a valid prerequisite task.',
      },
    };
  }

  if (parsedTaskId === parsedPrereqId) {
    return {
      ok: false,
      fieldErrors: {
        prerequisiteTaskId: 'A task cannot depend on itself.',
      },
    };
  }

  if (typeof addDependencyFn !== 'function') {
    return {
      ok: false,
      error: formatTaskRequestError(null, 'Task dependency service unavailable.'),
    };
  }

  if (inFlightLock) {
    inFlightLock.current = true;
  }

  try {
    const res = await addDependencyFn(parsedTaskId, {
      prerequisiteTaskId: parsedPrereqId,
    });
    if (!res?.ok) {
      return {
        ok: false,
        error: formatTaskRequestError(res, 'Unable to add task dependency.'),
      };
    }

    return {
      ok: true,
      dependency: res.data?.dependency || null,
      dependencies: Array.isArray(res.data?.dependencies)
        ? res.data.dependencies
        : [],
      dependents: Array.isArray(res.data?.dependents)
        ? res.data.dependents
        : [],
    };
  } finally {
    if (inFlightLock) {
      inFlightLock.current = false;
    }
  }
}

export async function submitRemoveTaskDependencyAction({
  taskId,
  prerequisiteTaskId,
  inFlightLock,
  removeDependencyFn,
}) {
  if (inFlightLock?.current) {
    return { ok: false, ignoredDuplicate: true };
  }

  const parsedTaskId = parseRouteTeamId(taskId);
  const parsedPrereqId = parseRouteTeamId(prerequisiteTaskId);
  if (!parsedTaskId || !parsedPrereqId || typeof removeDependencyFn !== 'function') {
    return {
      ok: false,
      error: formatTaskRequestError(null, 'Unable to remove task dependency.'),
    };
  }

  if (inFlightLock) {
    inFlightLock.current = true;
  }

  try {
    const res = await removeDependencyFn(parsedTaskId, parsedPrereqId);
    if (!res?.ok) {
      return {
        ok: false,
        error: formatTaskRequestError(res, 'Unable to remove task dependency.'),
      };
    }

    return {
      ok: true,
      removedPrerequisiteTaskId: parsedPrereqId,
      dependencies: Array.isArray(res.data?.dependencies)
        ? res.data.dependencies
        : [],
      dependents: Array.isArray(res.data?.dependents)
        ? res.data.dependents
        : [],
    };
  } finally {
    if (inFlightLock) {
      inFlightLock.current = false;
    }
  }
}
