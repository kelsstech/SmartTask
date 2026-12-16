const { PROJECT_ROLES, parsePositiveIntId } = require('../services/authorizationService');
const { isPlainObject } = require('./taskValidators');
const { validateOptionalReason, validateReplacementIdMap } = require('./teamValidators');

const PROJECT_NAME_MIN = 1;
const PROJECT_NAME_MAX = 160;
const PROJECT_DESCRIPTION_MAX = 10000;
const IANA_TIMEZONE_MAX = 64;

const CREATE_ALLOWED_KEYS = new Set(['name', 'description', 'timezone']);
const UPDATE_ALLOWED_KEYS = new Set(['name', 'description', 'timezone']);
const ARCHIVE_ALLOWED_KEYS = new Set();
const ADD_MEMBER_ALLOWED_KEYS = new Set(['userId', 'projectRole', 'reason']);
const CHANGE_ROLE_ALLOWED_KEYS = new Set(['projectRole', 'reason']);
const REMOVE_MEMBER_ALLOWED_KEYS = new Set([
  'reason',
  'replacementLeaderUserId',
  'taskHandovers',
]);
const PROJECT_ROLE_SET = new Set([PROJECT_ROLES.LEADER, PROJECT_ROLES.MEMBER]);

function validationError(status, message, code = 'VALIDATION_ERROR') {
  return {
    ok: false,
    status,
    code,
    message,
  };
}

function parseTeamId(rawTeamId) {
  return parsePositiveIntId(rawTeamId, 'Team ID');
}

function parseProjectId(rawProjectId) {
  return parsePositiveIntId(rawProjectId, 'Project ID');
}

function parseUserId(rawUserId) {
  return parsePositiveIntId(rawUserId, 'User ID');
}

function rejectUnexpectedFields(payload, allowedKeys) {
  for (const key of Object.keys(payload)) {
    if (!allowedKeys.has(key)) {
      return validationError(
        422,
        `Field "${key}" is not permitted on this project operation.`,
      );
    }
  }
  return { ok: true };
}

function validateProjectName(rawName) {
  if (typeof rawName !== 'string') {
    return validationError(422, 'Project name is required.');
  }

  const trimmed = rawName.trim();
  if (trimmed.length < PROJECT_NAME_MIN || trimmed.length > PROJECT_NAME_MAX) {
    return validationError(
      422,
      `Project name must be between ${PROJECT_NAME_MIN} and ${PROJECT_NAME_MAX} characters.`,
    );
  }

  return { ok: true, value: trimmed };
}

function validateProjectDescription(rawDescription) {
  if (rawDescription === undefined) {
    return { ok: true, provided: false, value: null };
  }

  if (rawDescription === null) {
    return { ok: true, provided: true, value: null };
  }

  if (typeof rawDescription !== 'string') {
    return validationError(422, 'Project description must be a string or null.');
  }

  const trimmed = rawDescription.trim();
  if (trimmed.length > PROJECT_DESCRIPTION_MAX) {
    return validationError(
      422,
      `Project description must be ${PROJECT_DESCRIPTION_MAX} characters or fewer.`,
    );
  }

  return {
    ok: true,
    provided: true,
    value: trimmed === '' ? null : trimmed,
  };
}

function validateProjectTimezone(rawTimezone) {
  if (rawTimezone === undefined) {
    return { ok: true, provided: false, value: null };
  }

  if (rawTimezone === null) {
    return { ok: true, provided: true, value: null };
  }

  if (typeof rawTimezone !== 'string') {
    return validationError(
      422,
      'Project timezone must be a valid IANA timezone identifier or null.',
    );
  }

  const trimmed = rawTimezone.trim();
  if (trimmed.length === 0) {
    return { ok: true, provided: true, value: null };
  }

  if (trimmed.length > IANA_TIMEZONE_MAX) {
    return validationError(
      422,
      `Project timezone must be ${IANA_TIMEZONE_MAX} characters or fewer.`,
    );
  }

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return { ok: true, provided: true, value: trimmed };
  } catch {
    return validationError(
      422,
      'Project timezone must be a valid IANA timezone identifier.',
    );
  }
}

function validateCreateProjectPayload(payload) {
  if (!isPlainObject(payload)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const fieldCheck = rejectUnexpectedFields(payload, CREATE_ALLOWED_KEYS);
  if (!fieldCheck.ok) {
    return fieldCheck;
  }

  const nameCheck = validateProjectName(payload.name);
  if (!nameCheck.ok) {
    return nameCheck;
  }

  const descCheck = validateProjectDescription(payload.description);
  if (!descCheck.ok) {
    return descCheck;
  }

  const timezoneCheck = validateProjectTimezone(payload.timezone);
  if (!timezoneCheck.ok) {
    return timezoneCheck;
  }

  return {
    ok: true,
    value: {
      name: nameCheck.value,
      description: descCheck.value,
      timezone: timezoneCheck.value,
    },
  };
}

function validateUpdateProjectPayload(payload) {
  if (!isPlainObject(payload)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const fieldCheck = rejectUnexpectedFields(payload, UPDATE_ALLOWED_KEYS);
  if (!fieldCheck.ok) {
    return fieldCheck;
  }

  const updates = {};
  let hasChanges = false;

  if (Object.prototype.hasOwnProperty.call(payload, 'name')) {
    const nameCheck = validateProjectName(payload.name);
    if (!nameCheck.ok) {
      return nameCheck;
    }
    updates.name = nameCheck.value;
    hasChanges = true;
  }

  if (Object.prototype.hasOwnProperty.call(payload, 'description')) {
    const descCheck = validateProjectDescription(payload.description);
    if (!descCheck.ok) {
      return descCheck;
    }
    updates.description = descCheck.value;
    hasChanges = true;
  }

  if (Object.prototype.hasOwnProperty.call(payload, 'timezone')) {
    const timezoneCheck = validateProjectTimezone(payload.timezone);
    if (!timezoneCheck.ok) {
      return timezoneCheck;
    }
    updates.timezone = timezoneCheck.value;
    hasChanges = true;
  }

  if (!hasChanges) {
    return validationError(
      422,
      'At least one updatable field (name, description, timezone) is required.',
    );
  }

  return {
    ok: true,
    value: updates,
  };
}

function validateArchiveProjectPayload(payload) {
  const body = payload === undefined ? {} : payload;
  if (!isPlainObject(body)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const fieldCheck = rejectUnexpectedFields(body, ARCHIVE_ALLOWED_KEYS);
  if (!fieldCheck.ok) {
    return fieldCheck;
  }

  return {
    ok: true,
    value: {},
  };
}

function validateAddProjectMemberPayload(payload) {
  if (!isPlainObject(payload)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const fieldCheck = rejectUnexpectedFields(payload, ADD_MEMBER_ALLOWED_KEYS);
  if (!fieldCheck.ok) {
    return fieldCheck;
  }

  const userIdCheck = parsePositiveIntId(payload.userId, 'Target User ID');
  if (!userIdCheck.ok) {
    return validationError(422, 'A valid target member userId is required.');
  }

  let projectRole = PROJECT_ROLES.MEMBER;
  const rawRole = payload.projectRole;
  if (rawRole !== undefined && rawRole !== null && rawRole !== '') {
    if (typeof rawRole !== 'string' || !PROJECT_ROLE_SET.has(rawRole.trim())) {
      return validationError(
        422,
        'projectRole must be either "project_leader" or "project_member".',
      );
    }
    projectRole = rawRole.trim();
  }

  const reasonCheck = validateOptionalReason(payload.reason);
  if (!reasonCheck.ok) {
    return reasonCheck;
  }

  return {
    ok: true,
    value: {
      userId: userIdCheck.value,
      projectRole,
      reason: reasonCheck.value,
    },
  };
}

function validateChangeProjectRolePayload(payload) {
  if (!isPlainObject(payload)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const fieldCheck = rejectUnexpectedFields(payload, CHANGE_ROLE_ALLOWED_KEYS);
  if (!fieldCheck.ok) {
    return fieldCheck;
  }

  if (
    typeof payload.projectRole !== 'string' ||
    !PROJECT_ROLE_SET.has(payload.projectRole.trim())
  ) {
    return validationError(
      422,
      'projectRole must be either "project_leader" or "project_member".',
    );
  }

  const reasonCheck = validateOptionalReason(payload.reason);
  if (!reasonCheck.ok) {
    return reasonCheck;
  }

  return {
    ok: true,
    value: {
      projectRole: payload.projectRole.trim(),
      reason: reasonCheck.value,
    },
  };
}

function validateRemoveProjectMemberPayload(payload) {
  const body = payload === undefined ? {} : payload;
  if (!isPlainObject(body)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const fieldCheck = rejectUnexpectedFields(body, REMOVE_MEMBER_ALLOWED_KEYS);
  if (!fieldCheck.ok) {
    return fieldCheck;
  }

  const reasonCheck = validateOptionalReason(body.reason);
  if (!reasonCheck.ok) {
    return reasonCheck;
  }

  let replacementLeaderUserId = null;
  if (
    body.replacementLeaderUserId !== undefined &&
    body.replacementLeaderUserId !== null
  ) {
    const replacementCheck = parsePositiveIntId(
      body.replacementLeaderUserId,
      'Replacement Leader User ID',
    );
    if (!replacementCheck.ok) {
      return validationError(
        422,
        'replacementLeaderUserId must be a positive integer.',
      );
    }
    replacementLeaderUserId = replacementCheck.value;
  }

  const taskMapCheck = validateReplacementIdMap(
    body.taskHandovers,
    'taskHandovers',
    'taskId',
    'userId',
  );
  if (!taskMapCheck.ok) {
    return taskMapCheck;
  }

  return {
    ok: true,
    value: {
      reason: reasonCheck.value,
      replacementLeaderUserId,
      taskHandovers: taskMapCheck.value,
    },
  };
}

module.exports = {
  PROJECT_NAME_MIN,
  PROJECT_NAME_MAX,
  PROJECT_DESCRIPTION_MAX,
  IANA_TIMEZONE_MAX,
  parseTeamId,
  parseProjectId,
  parseUserId,
  validateProjectName,
  validateProjectDescription,
  validateProjectTimezone,
  validateCreateProjectPayload,
  validateUpdateProjectPayload,
  validateArchiveProjectPayload,
  validateAddProjectMemberPayload,
  validateChangeProjectRolePayload,
  validateRemoveProjectMemberPayload,
};
