const {
  CANONICAL_REQUEST_TYPES,
  parsePositiveIntId,
} = require('../services/authorizationService');
const {
  COLLABORATIVE_SCOPES,
  parseProjectId,
  parseTeamId,
} = require('./collaborativeTaskValidators');
const {
  TASK_DESCRIPTION_MAX,
  TASK_PRIORITIES,
  TASK_TITLE_MAX,
  TASK_TITLE_MIN,
  isPlainObject,
  validateDueDate,
  validateTaskDescription,
  validateTaskPriority,
  validateTaskTitle,
} = require('./taskValidators');

const REQUEST_TYPE_VALUES = Object.freeze(Object.values(CANONICAL_REQUEST_TYPES));
const REQUEST_TYPE_SET = new Set(REQUEST_TYPE_VALUES);

const REQUEST_STATUS_VALUES = Object.freeze([
  'pending',
  'approved',
  'rejected',
  'cancelled',
]);
const REQUEST_STATUS_SET = new Set(REQUEST_STATUS_VALUES);

const REQUESTER_REASON_MIN = 1;
const REQUESTER_REASON_MAX = 1000;
const DECISION_NOTES_MAX = 1000;
const CANCEL_REASON_MAX = 500;

const SUBMIT_TOP_LEVEL_KEYS = new Set([
  'requestType',
  'taskId',
  'payload',
  'requesterReason',
]);
const CREATION_PAYLOAD_KEYS = new Set([
  'title',
  'description',
  'priority',
  'dueDate',
  'assigneeUserId',
]);
const DEADLINE_PRIORITY_PAYLOAD_KEYS = new Set(['dueDate', 'priority']);
const DELETION_PAYLOAD_KEYS = new Set();
const REASSIGNMENT_PAYLOAD_KEYS = new Set(['assigneeUserId']);
const APPROVE_ALLOWED_KEYS = new Set(['decisionNotes', 'assigneeUserId']);
const REJECT_ALLOWED_KEYS = new Set(['decisionNotes']);
const CANCEL_ALLOWED_KEYS = new Set(['reason']);

function validationError(status, message, code = 'VALIDATION_ERROR') {
  return {
    ok: false,
    status,
    code,
    message,
  };
}

function rejectUnexpectedFields(obj, allowedKeys, contextLabel = 'this operation') {
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      return validationError(
        422,
        `Field "${key}" is not permitted on ${contextLabel}.`,
      );
    }
  }
  return { ok: true };
}

function parseRequestId(rawRequestId) {
  return parsePositiveIntId(rawRequestId, 'Request ID');
}

function validateRequesterReason(rawReason) {
  if (typeof rawReason !== 'string') {
    return validationError(422, 'requesterReason is required.');
  }

  const trimmed = rawReason.trim();
  if (
    trimmed.length < REQUESTER_REASON_MIN ||
    trimmed.length > REQUESTER_REASON_MAX
  ) {
    return validationError(
      422,
      `requesterReason must be between ${REQUESTER_REASON_MIN} and ${REQUESTER_REASON_MAX} characters.`,
    );
  }

  return { ok: true, value: trimmed };
}

function validateOptionalTextField(rawValue, maxLength, fieldName) {
  if (rawValue === undefined || rawValue === null) {
    return { ok: true, value: null };
  }
  if (typeof rawValue !== 'string') {
    return validationError(422, `${fieldName} must be a string or null.`);
  }
  const trimmed = rawValue.trim();
  if (trimmed.length > maxLength) {
    return validationError(
      422,
      `${fieldName} must be ${maxLength} characters or fewer.`,
    );
  }
  return { ok: true, value: trimmed === '' ? null : trimmed };
}

function validateRequestPayloadByType(requestType, rawPayload) {
  if (requestType === CANONICAL_REQUEST_TYPES.TASK_DELETION) {
    const body = rawPayload === undefined || rawPayload === null ? {} : rawPayload;
    if (!isPlainObject(body)) {
      return validationError(
        422,
        'payload for task_deletion must be an empty object.',
      );
    }
    const keyCheck = rejectUnexpectedFields(
      body,
      DELETION_PAYLOAD_KEYS,
      'task_deletion request payload',
    );
    if (!keyCheck.ok) {
      return keyCheck;
    }
    return { ok: true, value: {} };
  }

  if (!isPlainObject(rawPayload)) {
    return validationError(
      422,
      `payload must be a JSON object for requestType "${requestType}".`,
    );
  }

  if (requestType === CANONICAL_REQUEST_TYPES.TASK_CREATION) {
    const keyCheck = rejectUnexpectedFields(
      rawPayload,
      CREATION_PAYLOAD_KEYS,
      'task_creation request payload',
    );
    if (!keyCheck.ok) {
      return keyCheck;
    }

    const titleCheck = validateTaskTitle(rawPayload.title);
    if (!titleCheck.ok) {
      return titleCheck;
    }

    const descriptionCheck = validateTaskDescription(rawPayload.description);
    if (!descriptionCheck.ok) {
      return descriptionCheck;
    }

    const priorityCheck = validateTaskPriority(rawPayload.priority, {
      defaultIfUndefined: true,
    });
    if (!priorityCheck.ok) {
      return priorityCheck;
    }

    const dueDateCheck = validateDueDate(rawPayload.dueDate);
    if (!dueDateCheck.ok) {
      return dueDateCheck;
    }

    let assigneeUserId = null;
    if (
      rawPayload.assigneeUserId !== undefined &&
      rawPayload.assigneeUserId !== null
    ) {
      const assigneeCheck = parsePositiveIntId(
        rawPayload.assigneeUserId,
        'Proposed Assignee User ID',
      );
      if (!assigneeCheck.ok) {
        return validationError(
          422,
          'payload.assigneeUserId must be a positive integer or null.',
        );
      }
      assigneeUserId = assigneeCheck.value;
    }

    return {
      ok: true,
      value: {
        title: titleCheck.value,
        description: descriptionCheck.value,
        priority: priorityCheck.value,
        dueDate: dueDateCheck.provided ? dueDateCheck.value : null,
        assigneeUserId,
      },
    };
  }

  if (requestType === CANONICAL_REQUEST_TYPES.DEADLINE_PRIORITY_CHANGE) {
    const keyCheck = rejectUnexpectedFields(
      rawPayload,
      DEADLINE_PRIORITY_PAYLOAD_KEYS,
      'deadline_priority_change request payload',
    );
    if (!keyCheck.ok) {
      return keyCheck;
    }

    const normalized = {};
    if (Object.prototype.hasOwnProperty.call(rawPayload, 'dueDate')) {
      const dueDateCheck = validateDueDate(rawPayload.dueDate);
      if (!dueDateCheck.ok) {
        return dueDateCheck;
      }
      normalized.dueDate = dueDateCheck.value;
    }

    if (Object.prototype.hasOwnProperty.call(rawPayload, 'priority')) {
      const priorityCheck = validateTaskPriority(rawPayload.priority);
      if (!priorityCheck.ok) {
        return priorityCheck;
      }
      normalized.priority = priorityCheck.value;
    }

    if (Object.keys(normalized).length === 0) {
      return validationError(
        422,
        'deadline_priority_change payload requires at least one of: dueDate, priority.',
      );
    }

    return { ok: true, value: normalized };
  }

  if (requestType === CANONICAL_REQUEST_TYPES.TASK_REASSIGNMENT) {
    const keyCheck = rejectUnexpectedFields(
      rawPayload,
      REASSIGNMENT_PAYLOAD_KEYS,
      'task_reassignment request payload',
    );
    if (!keyCheck.ok) {
      return keyCheck;
    }

    const assigneeCheck = parsePositiveIntId(
      rawPayload.assigneeUserId,
      'Proposed Assignee User ID',
    );
    if (!assigneeCheck.ok) {
      return validationError(
        422,
        'payload.assigneeUserId must be a positive integer.',
      );
    }

    return {
      ok: true,
      value: {
        assigneeUserId: assigneeCheck.value,
      },
    };
  }

  return validationError(422, 'Unsupported requestType.');
}

/**
 * Validates submission payloads for POST /teams/:teamId/task-requests and
 * POST /projects/:projectId/task-requests.
 */
function validateSubmitTaskRequestPayload(payload, expectedScope) {
  if (!COLLABORATIVE_SCOPES.includes(expectedScope)) {
    return validationError(422, 'Unsupported collaborative request scope.');
  }

  if (!isPlainObject(payload)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const keyCheck = rejectUnexpectedFields(
    payload,
    SUBMIT_TOP_LEVEL_KEYS,
    'task request submission',
  );
  if (!keyCheck.ok) {
    return keyCheck;
  }

  const requestType =
    typeof payload.requestType === 'string' ? payload.requestType.trim() : '';
  if (!REQUEST_TYPE_SET.has(requestType)) {
    return validationError(
      422,
      `requestType must be one of: ${REQUEST_TYPE_VALUES.join(', ')}.`,
    );
  }

  const reasonCheck = validateRequesterReason(payload.requesterReason);
  if (!reasonCheck.ok) {
    return reasonCheck;
  }

  let taskId = null;
  if (requestType === CANONICAL_REQUEST_TYPES.TASK_CREATION) {
    if (payload.taskId !== undefined && payload.taskId !== null) {
      return validationError(
        422,
        'taskId must not be supplied for task_creation requests.',
      );
    }
  } else {
    const taskIdCheck = parsePositiveIntId(payload.taskId, 'Target Task ID');
    if (!taskIdCheck.ok) {
      return validationError(
        422,
        `taskId is required and must be a positive integer for ${requestType} requests.`,
      );
    }
    taskId = taskIdCheck.value;
  }

  const requestPayloadCheck = validateRequestPayloadByType(
    requestType,
    payload.payload,
  );
  if (!requestPayloadCheck.ok) {
    return requestPayloadCheck;
  }

  return {
    ok: true,
    value: {
      scopeType: expectedScope,
      requestType,
      taskId,
      payload: requestPayloadCheck.value,
      requesterReason: reasonCheck.value,
    },
  };
}

function validateApproveTaskRequestPayload(payload) {
  const body = payload === undefined ? {} : payload;
  if (!isPlainObject(body)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const keyCheck = rejectUnexpectedFields(
    body,
    APPROVE_ALLOWED_KEYS,
    'task request approval',
  );
  if (!keyCheck.ok) {
    return keyCheck;
  }

  const notesCheck = validateOptionalTextField(
    body.decisionNotes,
    DECISION_NOTES_MAX,
    'decisionNotes',
  );
  if (!notesCheck.ok) {
    return notesCheck;
  }

  let assigneeUserId = undefined;
  if (Object.prototype.hasOwnProperty.call(body, 'assigneeUserId')) {
    if (body.assigneeUserId === null) {
      return validationError(
        422,
        'assigneeUserId cannot be null when explicitly provided on approval.',
      );
    }
    const assigneeCheck = parsePositiveIntId(
      body.assigneeUserId,
      'Assignee User ID',
    );
    if (!assigneeCheck.ok) {
      return validationError(
        422,
        'assigneeUserId must be a positive integer.',
      );
    }
    assigneeUserId = assigneeCheck.value;
  }

  return {
    ok: true,
    value: {
      decisionNotes: notesCheck.value,
      assigneeUserId,
    },
  };
}

function validateRejectTaskRequestPayload(payload) {
  const body = payload === undefined ? {} : payload;
  if (!isPlainObject(body)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const keyCheck = rejectUnexpectedFields(
    body,
    REJECT_ALLOWED_KEYS,
    'task request rejection',
  );
  if (!keyCheck.ok) {
    return keyCheck;
  }

  const notesCheck = validateOptionalTextField(
    body.decisionNotes,
    DECISION_NOTES_MAX,
    'decisionNotes',
  );
  if (!notesCheck.ok) {
    return notesCheck;
  }

  return {
    ok: true,
    value: {
      decisionNotes: notesCheck.value,
    },
  };
}

function validateCancelTaskRequestPayload(payload) {
  const body = payload === undefined ? {} : payload;
  if (!isPlainObject(body)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const keyCheck = rejectUnexpectedFields(
    body,
    CANCEL_ALLOWED_KEYS,
    'task request cancellation',
  );
  if (!keyCheck.ok) {
    return keyCheck;
  }

  const reasonCheck = validateOptionalTextField(
    body.reason,
    CANCEL_REASON_MAX,
    'reason',
  );
  if (!reasonCheck.ok) {
    return reasonCheck;
  }

  return {
    ok: true,
    value: {
      reason: reasonCheck.value,
    },
  };
}

function validateListTaskRequestsQuery(query = {}) {
  const source = query === undefined || query === null ? {} : query;
  if (!isPlainObject(source)) {
    return validationError(400, 'Query parameters must be valid key-value pairs.');
  }

  let status = null;
  if (source.status !== undefined && String(source.status).trim() !== '') {
    const normalized = String(source.status).trim();
    if (!REQUEST_STATUS_SET.has(normalized)) {
      return validationError(
        422,
        `status filter must be one of: ${REQUEST_STATUS_VALUES.join(', ')}.`,
      );
    }
    status = normalized;
  }

  let requestType = null;
  if (
    source.requestType !== undefined &&
    String(source.requestType).trim() !== ''
  ) {
    const normalized = String(source.requestType).trim();
    if (!REQUEST_TYPE_SET.has(normalized)) {
      return validationError(
        422,
        `requestType filter must be one of: ${REQUEST_TYPE_VALUES.join(', ')}.`,
      );
    }
    requestType = normalized;
  }

  let taskId = null;
  if (source.taskId !== undefined && String(source.taskId).trim() !== '') {
    const taskIdCheck = parsePositiveIntId(String(source.taskId).trim(), 'Task ID');
    if (!taskIdCheck.ok) {
      return validationError(422, 'taskId filter must be a positive integer.');
    }
    taskId = taskIdCheck.value;
  }

  let mineOnly = false;
  if (source.mineOnly !== undefined && String(source.mineOnly).trim() !== '') {
    const normalized = String(source.mineOnly).trim().toLowerCase();
    if (normalized === 'true') {
      mineOnly = true;
    } else if (normalized === 'false') {
      mineOnly = false;
    } else {
      return validationError(422, 'mineOnly must be "true" or "false".');
    }
  }

  return {
    ok: true,
    value: {
      status,
      requestType,
      taskId,
      mineOnly,
    },
  };
}

module.exports = {
  REQUEST_TYPE_VALUES,
  REQUEST_STATUS_VALUES,
  REQUESTER_REASON_MIN,
  REQUESTER_REASON_MAX,
  DECISION_NOTES_MAX,
  CANCEL_REASON_MAX,
  TASK_PRIORITIES,
  TASK_TITLE_MIN,
  TASK_TITLE_MAX,
  TASK_DESCRIPTION_MAX,
  parseRequestId,
  parseTeamId,
  parseProjectId,
  validateRequesterReason,
  validateSubmitTaskRequestPayload,
  validateApproveTaskRequestPayload,
  validateRejectTaskRequestPayload,
  validateCancelTaskRequestPayload,
  validateListTaskRequestsQuery,
};
