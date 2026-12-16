const { parsePositiveIntId } = require('../services/authorizationService');
const { isPlainObject } = require('./taskValidators');

const ADD_DEPENDENCY_ALLOWED_KEYS = new Set(['prerequisiteTaskId']);

function validationError(status, message, code = 'VALIDATION_ERROR') {
  return {
    ok: false,
    status,
    code,
    message,
  };
}

function parseTaskIdParam(rawTaskId, label = 'Task ID') {
  return parsePositiveIntId(rawTaskId, label);
}

function validateAddDependencyPayload(payload, targetTaskId = null) {
  if (!isPlainObject(payload)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  for (const key of Object.keys(payload)) {
    if (!ADD_DEPENDENCY_ALLOWED_KEYS.has(key)) {
      return validationError(
        422,
        `Field "${key}" is not permitted when adding a task dependency.`,
      );
    }
  }

  const prereqCheck = parsePositiveIntId(
    payload.prerequisiteTaskId,
    'Prerequisite Task ID',
  );
  if (!prereqCheck.ok) {
    return validationError(
      422,
      'prerequisiteTaskId must be a valid positive integer.',
    );
  }

  if (
    targetTaskId !== null &&
    targetTaskId !== undefined &&
    Number(targetTaskId) === prereqCheck.value
  ) {
    return validationError(
      422,
      'A task cannot depend on itself.',
      'SELF_DEPENDENCY_FORBIDDEN',
    );
  }

  return {
    ok: true,
    value: {
      prerequisiteTaskId: prereqCheck.value,
    },
  };
}

module.exports = {
  parseTaskIdParam,
  validateAddDependencyPayload,
};
