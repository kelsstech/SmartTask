const { parsePositiveIntId } = require('../services/authorizationService');

const NOTIFICATION_STATUS_FILTERS = new Set(['all', 'unread', 'read']);
const TYPE_MAX = 64;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_OFFSET = 10000;

function validationError(status, message, code = 'VALIDATION_ERROR') {
  return {
    ok: false,
    status,
    code,
    message,
  };
}

function parseNotificationId(rawNotificationId) {
  return parsePositiveIntId(rawNotificationId, 'Notification ID');
}

function validateListNotificationsQuery(query = {}) {
  const source = query && typeof query === 'object' ? query : {};

  let status = 'all';
  if (source.status !== undefined && source.status !== null && String(source.status).trim() !== '') {
    const cleanStatus = String(source.status).trim().toLowerCase();
    if (!NOTIFICATION_STATUS_FILTERS.has(cleanStatus)) {
      return validationError(422, 'status filter must be all, unread, or read.');
    }
    status = cleanStatus;
  }

  let notificationType = null;
  if (
    source.notificationType !== undefined &&
    source.notificationType !== null &&
    String(source.notificationType).trim() !== ''
  ) {
    const cleanType = String(source.notificationType).trim();
    if (cleanType.length > TYPE_MAX) {
      return validationError(422, `notificationType cannot exceed ${TYPE_MAX} characters.`);
    }
    notificationType = cleanType;
  }

  let entityType = null;
  if (
    source.entityType !== undefined &&
    source.entityType !== null &&
    String(source.entityType).trim() !== ''
  ) {
    const cleanEntityType = String(source.entityType).trim();
    if (cleanEntityType.length > TYPE_MAX) {
      return validationError(422, `entityType cannot exceed ${TYPE_MAX} characters.`);
    }
    entityType = cleanEntityType;
  }

  let limit = DEFAULT_LIMIT;
  if (source.limit !== undefined && source.limit !== null && String(source.limit).trim() !== '') {
    const parsedLimit = Number(source.limit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > MAX_LIMIT) {
      return validationError(422, `limit must be an integer between 1 and ${MAX_LIMIT}.`);
    }
    limit = parsedLimit;
  }

  let offset = 0;
  if (source.offset !== undefined && source.offset !== null && String(source.offset).trim() !== '') {
    const parsedOffset = Number(source.offset);
    if (!Number.isInteger(parsedOffset) || parsedOffset < 0 || parsedOffset > MAX_OFFSET) {
      return validationError(422, `offset must be an integer between 0 and ${MAX_OFFSET}.`);
    }
    offset = parsedOffset;
  }

  return {
    ok: true,
    value: {
      status,
      notificationType,
      entityType,
      limit,
      offset,
    },
  };
}

module.exports = {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  parseNotificationId,
  validateListNotificationsQuery,
};
