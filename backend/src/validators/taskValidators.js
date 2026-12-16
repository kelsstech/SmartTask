const TASK_PRIORITIES = Object.freeze(['low', 'medium', 'high']);
const TASK_WORKFLOW_STATUSES = Object.freeze([
  'pending',
  'in_progress',
  'completed',
]);

const TASK_TITLE_MIN = 3;
const TASK_TITLE_MAX = 120;
const TASK_DESCRIPTION_MAX = 500;
const TASK_REOPEN_REASON_MIN = 3;
const TASK_REOPEN_REASON_MAX = 1000;

const PRIORITY_SET = new Set(TASK_PRIORITIES);
const POSITIVE_INT_REGEX = /^[1-9][0-9]*$/;
const DATE_YMD_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseTaskId(rawTaskId) {
  if (typeof rawTaskId === 'number') {
    if (Number.isSafeInteger(rawTaskId) && rawTaskId > 0) {
      return { ok: true, value: rawTaskId };
    }
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Task ID must be a positive integer.',
    };
  }

  if (typeof rawTaskId !== 'string') {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Task ID must be a positive integer.',
    };
  }

  const trimmed = rawTaskId.trim();
  if (!POSITIVE_INT_REGEX.test(trimmed)) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Task ID must be a positive integer.',
    };
  }

  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Task ID must be a positive integer.',
    };
  }

  return { ok: true, value: parsed };
}

function validateTaskTitle(rawTitle) {
  if (typeof rawTitle !== 'string') {
    return {
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Task title is required.',
    };
  }

  const trimmed = rawTitle.trim();
  if (trimmed.length < TASK_TITLE_MIN || trimmed.length > TASK_TITLE_MAX) {
    return {
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      message: `Task title must be between ${TASK_TITLE_MIN} and ${TASK_TITLE_MAX} characters.`,
    };
  }

  return { ok: true, value: trimmed };
}

function validateTaskDescription(rawDescription) {
  if (rawDescription === undefined) {
    return { ok: true, provided: false, value: null };
  }

  if (rawDescription === null) {
    return { ok: true, provided: true, value: null };
  }

  if (typeof rawDescription !== 'string') {
    return {
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Task description must be a string or null.',
    };
  }

  const trimmed = rawDescription.trim();
  if (trimmed.length > TASK_DESCRIPTION_MAX) {
    return {
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      message: `Task description must be ${TASK_DESCRIPTION_MAX} characters or fewer.`,
    };
  }

  return {
    ok: true,
    provided: true,
    value: trimmed === '' ? null : trimmed,
  };
}

function validateTaskPriority(rawPriority, { defaultIfUndefined = false } = {}) {
  if (rawPriority === undefined) {
    return defaultIfUndefined
      ? { ok: true, provided: false, value: 'medium' }
      : { ok: true, provided: false, value: undefined };
  }

  if (typeof rawPriority !== 'string' || !PRIORITY_SET.has(rawPriority)) {
    return {
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Task priority must be one of: low, medium, high.',
    };
  }

  return { ok: true, provided: true, value: rawPriority };
}

function validateDueDate(rawDueDate) {
  if (rawDueDate === undefined) {
    return { ok: true, provided: false, value: undefined };
  }

  if (rawDueDate === null) {
    return { ok: true, provided: true, value: null };
  }

  if (typeof rawDueDate !== 'string') {
    return {
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Due date must be formatted as YYYY-MM-DD or null.',
    };
  }

  const trimmed = rawDueDate.trim();
  if (trimmed === '') {
    return { ok: true, provided: true, value: null };
  }

  const match = DATE_YMD_REGEX.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Due date must be a valid YYYY-MM-DD calendar date.',
    };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return {
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Due date must be a valid YYYY-MM-DD calendar date.',
    };
  }

  const utcDate = new Date(Date.UTC(year, month - 1, day));
  if (
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    return {
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Due date must be a valid YYYY-MM-DD calendar date.',
    };
  }

  return { ok: true, provided: true, value: trimmed };
}

function validateProgressValue(rawProgress) {
  if (typeof rawProgress !== 'number' || !Number.isInteger(rawProgress)) {
    return {
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Progress must be an integer between 0 and 99.',
    };
  }

  if (rawProgress === 100) {
    return {
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      message:
        'Progress 100% cannot be set via progress updates. Use explicit task completion instead.',
    };
  }

  if (rawProgress < 0 || rawProgress > 99) {
    return {
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Progress must be an integer between 0 and 99.',
    };
  }

  return { ok: true, value: rawProgress };
}

function validateReopenPayload(body) {
  if (!isPlainObject(body)) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Request body must be a JSON object.',
    };
  }

  const { progress, reason } = body;

  if (typeof progress !== 'number' || !Number.isInteger(progress) || progress < 1 || progress > 99) {
    return {
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Reopening progress must be an integer between 1 and 99.',
    };
  }

  if (typeof reason !== 'string') {
    return {
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'A non-empty reason is required to reopen a completed task.',
    };
  }

  const trimmedReason = reason.trim();
  if (
    trimmedReason.length < TASK_REOPEN_REASON_MIN ||
    trimmedReason.length > TASK_REOPEN_REASON_MAX
  ) {
    return {
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      message: `Reopen reason must be between ${TASK_REOPEN_REASON_MIN} and ${TASK_REOPEN_REASON_MAX} characters.`,
    };
  }

  return {
    ok: true,
    value: {
      progress,
      reason: trimmedReason,
    },
  };
}

function validateCreateSoloTaskPayload(body) {
  if (!isPlainObject(body)) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Request body must be a JSON object.',
    };
  }

  if (body.scopeType !== undefined && body.scopeType !== 'solo') {
    return {
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Solo task endpoints support only scopeType "solo".',
    };
  }

  const titleCheck = validateTaskTitle(body.title);
  if (!titleCheck.ok) {
    return titleCheck;
  }

  const descriptionCheck = validateTaskDescription(body.description);
  if (!descriptionCheck.ok) {
    return descriptionCheck;
  }

  const priorityCheck = validateTaskPriority(body.priority, {
    defaultIfUndefined: true,
  });
  if (!priorityCheck.ok) {
    return priorityCheck;
  }

  const dueDateCheck = validateDueDate(body.dueDate);
  if (!dueDateCheck.ok) {
    return dueDateCheck;
  }

  return {
    ok: true,
    value: {
      title: titleCheck.value,
      description: descriptionCheck.value,
      priority: priorityCheck.value,
      dueDate: dueDateCheck.provided ? dueDateCheck.value : null,
    },
  };
}

function validateUpdateSoloTaskPayload(body) {
  if (!isPlainObject(body)) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Request body must be a JSON object.',
    };
  }

  const updates = {};

  if (Object.prototype.hasOwnProperty.call(body, 'title')) {
    const titleCheck = validateTaskTitle(body.title);
    if (!titleCheck.ok) {
      return titleCheck;
    }
    updates.title = titleCheck.value;
  }

  if (Object.prototype.hasOwnProperty.call(body, 'description')) {
    const descriptionCheck = validateTaskDescription(body.description);
    if (!descriptionCheck.ok) {
      return descriptionCheck;
    }
    updates.description = descriptionCheck.value;
  }

  if (Object.prototype.hasOwnProperty.call(body, 'priority')) {
    const priorityCheck = validateTaskPriority(body.priority);
    if (!priorityCheck.ok) {
      return priorityCheck;
    }
    updates.priority = priorityCheck.value;
  }

  if (Object.prototype.hasOwnProperty.call(body, 'dueDate')) {
    const dueDateCheck = validateDueDate(body.dueDate);
    if (!dueDateCheck.ok) {
      return dueDateCheck;
    }
    updates.dueDate = dueDateCheck.value;
  }

  if (Object.keys(updates).length === 0) {
    return {
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      message:
        'Provide at least one updatable field: title, description, priority, or dueDate.',
    };
  }

  return { ok: true, value: updates };
}

function resolveValidTimeZone(rawTimeZone) {
  if (typeof rawTimeZone !== 'string' || rawTimeZone.trim() === '') {
    return 'UTC';
  }
  const candidate = rawTimeZone.trim();
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate });
    return candidate;
  } catch {
    return 'UTC';
  }
}

function getEffectiveLocalDate(rawTimeZone = 'UTC', now = new Date()) {
  const timeZone = resolveValidTimeZone(rawTimeZone);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const lookup = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      lookup[part.type] = part.value;
    }
  }

  return `${lookup.year}-${lookup.month}-${lookup.day}`;
}

function normalizeDueDateOutput(rawDueDate) {
  if (rawDueDate === null || rawDueDate === undefined || rawDueDate === '') {
    return null;
  }

  if (rawDueDate instanceof Date) {
    if (Number.isNaN(rawDueDate.getTime())) {
      return null;
    }
    return rawDueDate.toISOString().slice(0, 10);
  }

  if (typeof rawDueDate === 'string') {
    const trimmed = rawDueDate.trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
      return trimmed.slice(0, 10);
    }
  }

  return null;
}

function isSoloTaskOverdue(
  { dueDate, workflowStatus, isArchived },
  effectiveLocalDate,
) {
  if (!dueDate || workflowStatus === 'completed' || Boolean(isArchived)) {
    return false;
  }
  return dueDate < effectiveLocalDate;
}

module.exports = {
  TASK_PRIORITIES,
  TASK_WORKFLOW_STATUSES,
  TASK_TITLE_MIN,
  TASK_TITLE_MAX,
  TASK_DESCRIPTION_MAX,
  TASK_REOPEN_REASON_MIN,
  TASK_REOPEN_REASON_MAX,
  isPlainObject,
  parseTaskId,
  validateTaskTitle,
  validateTaskDescription,
  validateTaskPriority,
  validateDueDate,
  validateProgressValue,
  validateReopenPayload,
  validateCreateSoloTaskPayload,
  validateUpdateSoloTaskPayload,
  resolveValidTimeZone,
  getEffectiveLocalDate,
  normalizeDueDateOutput,
  isSoloTaskOverdue,
};
