const { parsePositiveIntId } = require('../services/authorizationService');
const {
  TASK_DESCRIPTION_MAX,
  TASK_PRIORITIES,
  TASK_REOPEN_REASON_MAX,
  TASK_REOPEN_REASON_MIN,
  TASK_TITLE_MAX,
  TASK_TITLE_MIN,
  TASK_WORKFLOW_STATUSES,
  getEffectiveLocalDate,
  isPlainObject,
  isSoloTaskOverdue,
  normalizeDueDateOutput,
  parseTaskId,
  resolveValidTimeZone,
  validateDueDate,
  validateProgressValue,
  validateReopenPayload,
  validateTaskDescription,
  validateTaskPriority,
  validateTaskTitle,
} = require('./taskValidators');

const COLLABORATIVE_SCOPES = Object.freeze(['team', 'project']);
const ASSIGNMENT_REASON_MAX = 120;
const QUERY_SEARCH_MAX = 120;

const PRIORITY_SET = new Set(TASK_PRIORITIES);
const STATUS_SET = new Set(TASK_WORKFLOW_STATUSES);

const CREATE_ALLOWED_KEYS = new Set([
  'scopeType',
  'title',
  'description',
  'priority',
  'dueDate',
  'assigneeUserId',
  'assignmentReason',
]);
const UPDATE_ALLOWED_KEYS = new Set(['title', 'description', 'priority', 'dueDate']);
const REASSIGN_ALLOWED_KEYS = new Set(['assigneeUserId', 'reason']);
const PROGRESS_ALLOWED_KEYS = new Set(['progress']);
const REOPEN_ALLOWED_KEYS = new Set(['progress', 'reason']);
const ARCHIVE_ALLOWED_KEYS = new Set();
const RESTORE_ALLOWED_KEYS = new Set(['replacementAssigneeUserId', 'reason']);

function validationError(status, message, code = 'VALIDATION_ERROR') {
  return {
    ok: false,
    status,
    code,
    message,
  };
}

function rejectUnexpectedFields(payload, allowedKeys) {
  for (const key of Object.keys(payload)) {
    if (!allowedKeys.has(key)) {
      return validationError(
        422,
        `Field "${key}" is not permitted on this collaborative task operation.`,
      );
    }
  }
  return { ok: true };
}

function parseTeamId(rawTeamId) {
  return parsePositiveIntId(rawTeamId, 'Team ID');
}

function parseProjectId(rawProjectId) {
  return parsePositiveIntId(rawProjectId, 'Project ID');
}

function validateAssignmentReason(rawReason, label = 'Assignment reason') {
  if (rawReason === undefined) {
    return { ok: true, provided: false, value: null };
  }
  if (rawReason === null) {
    return { ok: true, provided: true, value: null };
  }
  if (typeof rawReason !== 'string') {
    return validationError(422, `${label} must be a string or null.`);
  }

  const trimmed = rawReason.trim();
  if (trimmed.length === 0) {
    return { ok: true, provided: true, value: null };
  }
  if (trimmed.length > ASSIGNMENT_REASON_MAX) {
    return validationError(
      422,
      `${label} must be ${ASSIGNMENT_REASON_MAX} characters or fewer.`,
    );
  }

  return { ok: true, provided: true, value: trimmed };
}

function validateCreateCollaborativeTaskPayload(payload, expectedScope) {
  if (!COLLABORATIVE_SCOPES.includes(expectedScope)) {
    return validationError(422, 'Unsupported collaborative task scope.');
  }

  if (!isPlainObject(payload)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const fieldCheck = rejectUnexpectedFields(payload, CREATE_ALLOWED_KEYS);
  if (!fieldCheck.ok) {
    return fieldCheck;
  }

  if (payload.scopeType !== undefined && payload.scopeType !== expectedScope) {
    return validationError(
      422,
      `This endpoint only supports scopeType "${expectedScope}".`,
    );
  }

  const titleCheck = validateTaskTitle(payload.title);
  if (!titleCheck.ok) {
    return titleCheck;
  }

  const descriptionCheck = validateTaskDescription(payload.description);
  if (!descriptionCheck.ok) {
    return descriptionCheck;
  }

  const priorityCheck = validateTaskPriority(payload.priority, {
    defaultIfUndefined: true,
  });
  if (!priorityCheck.ok) {
    return priorityCheck;
  }

  const dueDateCheck = validateDueDate(payload.dueDate);
  if (!dueDateCheck.ok) {
    return dueDateCheck;
  }

  let assigneeUserId = null;
  if (payload.assigneeUserId !== undefined && payload.assigneeUserId !== null) {
    const assigneeCheck = parsePositiveIntId(
      payload.assigneeUserId,
      'Assignee User ID',
    );
    if (!assigneeCheck.ok) {
      return validationError(
        422,
        'assigneeUserId must be a positive integer or null.',
      );
    }
    assigneeUserId = assigneeCheck.value;
  }

  const reasonCheck = validateAssignmentReason(payload.assignmentReason);
  if (!reasonCheck.ok) {
    return reasonCheck;
  }

  if (reasonCheck.value !== null && assigneeUserId === null) {
    return validationError(
      422,
      'assignmentReason requires a valid assigneeUserId.',
    );
  }

  return {
    ok: true,
    value: {
      scopeType: expectedScope,
      title: titleCheck.value,
      description: descriptionCheck.value,
      priority: priorityCheck.value,
      dueDate: dueDateCheck.provided ? dueDateCheck.value : null,
      assigneeUserId,
      assignmentReason: reasonCheck.value,
    },
  };
}

function validateUpdateCollaborativeTaskPayload(payload) {
  if (!isPlainObject(payload)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const fieldCheck = rejectUnexpectedFields(payload, UPDATE_ALLOWED_KEYS);
  if (!fieldCheck.ok) {
    return fieldCheck;
  }

  const updates = {};

  if (Object.prototype.hasOwnProperty.call(payload, 'title')) {
    const titleCheck = validateTaskTitle(payload.title);
    if (!titleCheck.ok) {
      return titleCheck;
    }
    updates.title = titleCheck.value;
  }

  if (Object.prototype.hasOwnProperty.call(payload, 'description')) {
    const descriptionCheck = validateTaskDescription(payload.description);
    if (!descriptionCheck.ok) {
      return descriptionCheck;
    }
    updates.description = descriptionCheck.value;
  }

  if (Object.prototype.hasOwnProperty.call(payload, 'priority')) {
    const priorityCheck = validateTaskPriority(payload.priority);
    if (!priorityCheck.ok) {
      return priorityCheck;
    }
    updates.priority = priorityCheck.value;
  }

  if (Object.prototype.hasOwnProperty.call(payload, 'dueDate')) {
    const dueDateCheck = validateDueDate(payload.dueDate);
    if (!dueDateCheck.ok) {
      return dueDateCheck;
    }
    updates.dueDate = dueDateCheck.value;
  }

  if (Object.keys(updates).length === 0) {
    return validationError(
      422,
      'Provide at least one updatable field: title, description, priority, or dueDate.',
    );
  }

  return { ok: true, value: updates };
}

function validateDirectReassignmentPayload(payload) {
  if (!isPlainObject(payload)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const fieldCheck = rejectUnexpectedFields(payload, REASSIGN_ALLOWED_KEYS);
  if (!fieldCheck.ok) {
    return fieldCheck;
  }

  const assigneeCheck = parsePositiveIntId(
    payload.assigneeUserId,
    'Assignee User ID',
  );
  if (!assigneeCheck.ok) {
    return validationError(
      422,
      'A valid target member assigneeUserId is required.',
    );
  }

  const reasonCheck = validateAssignmentReason(payload.reason);
  if (!reasonCheck.ok) {
    return reasonCheck;
  }

  return {
    ok: true,
    value: {
      assigneeUserId: assigneeCheck.value,
      reason: reasonCheck.value,
    },
  };
}

function validateProgressPayload(payload) {
  if (!isPlainObject(payload)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const fieldCheck = rejectUnexpectedFields(payload, PROGRESS_ALLOWED_KEYS);
  if (!fieldCheck.ok) {
    return fieldCheck;
  }

  return validateProgressValue(payload.progress);
}

function validateReopenCollaborativeTaskPayload(payload) {
  if (!isPlainObject(payload)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const fieldCheck = rejectUnexpectedFields(payload, REOPEN_ALLOWED_KEYS);
  if (!fieldCheck.ok) {
    return fieldCheck;
  }

  return validateReopenPayload(payload);
}

function validateArchiveCollaborativeTaskPayload(payload) {
  const body = payload === undefined ? {} : payload;
  if (!isPlainObject(body)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const fieldCheck = rejectUnexpectedFields(body, ARCHIVE_ALLOWED_KEYS);
  if (!fieldCheck.ok) {
    return fieldCheck;
  }

  return { ok: true, value: {} };
}

function validateRestoreCollaborativeTaskPayload(payload) {
  const body = payload === undefined ? {} : payload;
  if (!isPlainObject(body)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const fieldCheck = rejectUnexpectedFields(body, RESTORE_ALLOWED_KEYS);
  if (!fieldCheck.ok) {
    return fieldCheck;
  }

  let replacementAssigneeUserId = null;
  if (
    body.replacementAssigneeUserId !== undefined &&
    body.replacementAssigneeUserId !== null
  ) {
    const replacementCheck = parsePositiveIntId(
      body.replacementAssigneeUserId,
      'Replacement Assignee User ID',
    );
    if (!replacementCheck.ok) {
      return validationError(
        422,
        'replacementAssigneeUserId must be a positive integer or null.',
      );
    }
    replacementAssigneeUserId = replacementCheck.value;
  }

  const reasonCheck = validateAssignmentReason(body.reason, 'Handover reason');
  if (!reasonCheck.ok) {
    return reasonCheck;
  }

  if (reasonCheck.value !== null && replacementAssigneeUserId === null) {
    return validationError(
      422,
      'reason requires replacementAssigneeUserId when restoring a task.',
    );
  }

  return {
    ok: true,
    value: {
      replacementAssigneeUserId,
      reason: reasonCheck.value,
    },
  };
}

function parseOptionalBooleanQueryFlag(rawValue, fieldName) {
  if (rawValue === undefined || rawValue === '') {
    return { ok: true, value: null };
  }
  if (typeof rawValue === 'boolean') {
    return { ok: true, value: rawValue };
  }
  const normalized = String(rawValue).trim().toLowerCase();
  if (normalized === 'true') {
    return { ok: true, value: true };
  }
  if (normalized === 'false') {
    return { ok: true, value: false };
  }
  return validationError(422, `${fieldName} must be "true" or "false".`);
}

function validateListCollaborativeTasksQuery(query = {}) {
  const source = query === undefined || query === null ? {} : query;
  if (!isPlainObject(source)) {
    return validationError(400, 'Query parameters must be valid key-value pairs.');
  }

  const includeArchivedCheck = parseOptionalBooleanQueryFlag(
    source.includeArchived,
    'includeArchived',
  );
  if (!includeArchivedCheck.ok) {
    return includeArchivedCheck;
  }

  let status = null;
  if (source.status !== undefined && String(source.status).trim() !== '') {
    const normalizedStatus = String(source.status).trim();
    if (!STATUS_SET.has(normalizedStatus)) {
      return validationError(
        422,
        'status filter must be one of: pending, in_progress, completed.',
      );
    }
    status = normalizedStatus;
  }

  let priority = null;
  if (source.priority !== undefined && String(source.priority).trim() !== '') {
    const normalizedPriority = String(source.priority).trim();
    if (!PRIORITY_SET.has(normalizedPriority)) {
      return validationError(
        422,
        'priority filter must be one of: low, medium, high.',
      );
    }
    priority = normalizedPriority;
  }

  let assigneeUserId = null;
  if (
    source.assigneeUserId !== undefined &&
    String(source.assigneeUserId).trim() !== ''
  ) {
    const rawAssignee = String(source.assigneeUserId).trim();
    if (rawAssignee.toLowerCase() === 'unassigned') {
      assigneeUserId = 'unassigned';
    } else {
      const assigneeCheck = parsePositiveIntId(rawAssignee, 'Assignee User ID');
      if (!assigneeCheck.ok) {
        return validationError(
          422,
          'assigneeUserId filter must be a positive integer or "unassigned".',
        );
      }
      assigneeUserId = assigneeCheck.value;
    }
  }

  const overdueCheck = parseOptionalBooleanQueryFlag(source.overdue, 'overdue');
  if (!overdueCheck.ok) {
    return overdueCheck;
  }

  let search = null;
  if (source.search !== undefined && source.search !== null) {
    if (typeof source.search !== 'string') {
      return validationError(422, 'search filter must be a string.');
    }
    const trimmedSearch = source.search.trim();
    if (trimmedSearch.length > QUERY_SEARCH_MAX) {
      return validationError(
        422,
        `search filter must be ${QUERY_SEARCH_MAX} characters or fewer.`,
      );
    }
    search = trimmedSearch === '' ? null : trimmedSearch;
  }

  return {
    ok: true,
    value: {
      includeArchived: Boolean(includeArchivedCheck.value),
      status,
      priority,
      assigneeUserId,
      overdue: overdueCheck.value,
      search,
    },
  };
}

module.exports = {
  COLLABORATIVE_SCOPES,
  ASSIGNMENT_REASON_MAX,
  TASK_PRIORITIES,
  TASK_WORKFLOW_STATUSES,
  TASK_TITLE_MIN,
  TASK_TITLE_MAX,
  TASK_DESCRIPTION_MAX,
  TASK_REOPEN_REASON_MIN,
  TASK_REOPEN_REASON_MAX,
  isPlainObject,
  parseTaskId,
  parseTeamId,
  parseProjectId,
  validateAssignmentReason,
  validateCreateCollaborativeTaskPayload,
  validateUpdateCollaborativeTaskPayload,
  validateDirectReassignmentPayload,
  validateProgressPayload,
  validateReopenCollaborativeTaskPayload,
  validateArchiveCollaborativeTaskPayload,
  validateRestoreCollaborativeTaskPayload,
  validateListCollaborativeTasksQuery,
  resolveValidTimeZone,
  getEffectiveLocalDate,
  normalizeDueDateOutput,
  isCollaborativeTaskOverdue: isSoloTaskOverdue,
};
