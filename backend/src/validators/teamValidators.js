const {
  ALLOWED_CO_LEADER_DELEGATION_CATEGORIES,
  TEAM_ROLES,
  parsePositiveIntId,
  validateCoLeaderDelegationCategory,
} = require('../services/authorizationService');
const { validateEmail } = require('./authValidators');
const { isPlainObject, resolveValidTimeZone } = require('./taskValidators');

const TEAM_NAME_MIN = 2;
const TEAM_NAME_MAX = 150;
const TEAM_SLUG_MIN = 2;
const TEAM_SLUG_MAX = 160;
const TEAM_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const IANA_TIMEZONE_MAX = 64;
const INVITATION_STATUS_VALUES = Object.freeze([
  'pending',
  'accepted',
  'declined',
  'revoked',
  'expired',
]);
const INVITATION_STATUS_SET = new Set(INVITATION_STATUS_VALUES);
const INVITATION_PROPOSED_ROLES = Object.freeze([
  TEAM_ROLES.MEMBER,
  TEAM_ROLES.LEADER,
]);
const INVITATION_PROPOSED_ROLE_SET = new Set(INVITATION_PROPOSED_ROLES);
const INVITATION_TOKEN_REGEX = /^[A-Za-z0-9_-]{32,256}$/;
const POSITIVE_INT_KEY_REGEX = /^[1-9]\d{0,18}$/;
const MEMBER_REASON_MAX = 500;
const UPDATE_TEAM_ALLOWED_KEYS = new Set(['name', 'timezone']);
const ARCHIVE_TEAM_ALLOWED_KEYS = new Set();
const ACTIVITY_FEED_DEFAULT_LIMIT = 25;
const ACTIVITY_FEED_MAX_LIMIT = 100;
const ACTIVITY_CURSOR_MAX_LENGTH = 512;
const ACTIVITY_FEED_CATEGORIES = Object.freeze([
  'team_membership',
  'project_membership',
  'delegation',
  'task',
]);
const ACTIVITY_FEED_CATEGORY_SET = new Set(ACTIVITY_FEED_CATEGORIES);
const ACTIVITY_SOURCE_RANKS = Object.freeze({
  team_membership: 4,
  delegation: 3,
  project_membership: 2,
  task: 1,
});
const VALID_SOURCE_RANKS = new Set(Object.values(ACTIVITY_SOURCE_RANKS));
const ISO_TIMESTAMP_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/;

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

function parseUserId(rawUserId) {
  return parsePositiveIntId(rawUserId, 'User ID');
}

function parseInvitationId(rawInvitationId) {
  return parsePositiveIntId(rawInvitationId, 'Invitation ID');
}

function validateTeamName(rawName) {
  if (typeof rawName !== 'string') {
    return validationError(422, 'Team name is required.');
  }

  const trimmed = rawName.trim();
  if (trimmed.length < TEAM_NAME_MIN || trimmed.length > TEAM_NAME_MAX) {
    return validationError(
      422,
      `Team name must be between ${TEAM_NAME_MIN} and ${TEAM_NAME_MAX} characters.`,
    );
  }

  return { ok: true, value: trimmed };
}

function generateSlugFromName(name) {
  const normalized = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  const base = normalized.length >= TEAM_SLUG_MIN ? normalized : 'team';
  return base.slice(0, 140).replace(/-+$/g, '') || 'team';
}

function validateTeamSlug(rawSlug) {
  if (rawSlug === undefined || rawSlug === null) {
    return { ok: true, provided: false, value: null };
  }

  if (typeof rawSlug !== 'string') {
    return validationError(422, 'Team slug must be a string.');
  }

  const trimmed = rawSlug.trim().toLowerCase();
  if (trimmed.length === 0) {
    return { ok: true, provided: false, value: null };
  }

  if (
    trimmed.length < TEAM_SLUG_MIN ||
    trimmed.length > TEAM_SLUG_MAX ||
    !TEAM_SLUG_REGEX.test(trimmed)
  ) {
    return validationError(
      422,
      `Team slug must be ${TEAM_SLUG_MIN}–${TEAM_SLUG_MAX} characters using lowercase letters, numbers, and single hyphens.`,
    );
  }

  return { ok: true, provided: true, value: trimmed };
}

function validateTeamTimezone(rawTimezone, defaultTimeZone = 'UTC') {
  if (rawTimezone === undefined || rawTimezone === null) {
    return {
      ok: true,
      provided: false,
      value: resolveValidTimeZone(defaultTimeZone),
    };
  }

  if (typeof rawTimezone !== 'string') {
    return validationError(422, 'Team timezone must be a valid IANA timezone identifier.');
  }

  const trimmed = rawTimezone.trim();
  if (trimmed.length === 0) {
    return {
      ok: true,
      provided: false,
      value: resolveValidTimeZone(defaultTimeZone),
    };
  }

  if (trimmed.length > IANA_TIMEZONE_MAX) {
    return validationError(422, 'Team timezone must be 64 characters or fewer.');
  }

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return { ok: true, provided: true, value: trimmed };
  } catch {
    return validationError(422, 'Team timezone must be a valid IANA timezone identifier.');
  }
}

function validateCreateTeamPayload(payload, { defaultTimeZone = 'UTC' } = {}) {
  if (!isPlainObject(payload)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const nameCheck = validateTeamName(payload.name);
  if (!nameCheck.ok) {
    return nameCheck;
  }

  const slugCheck = validateTeamSlug(payload.slug);
  if (!slugCheck.ok) {
    return slugCheck;
  }

  const timezoneCheck = validateTeamTimezone(payload.timezone, defaultTimeZone);
  if (!timezoneCheck.ok) {
    return timezoneCheck;
  }

  return {
    ok: true,
    value: {
      name: nameCheck.value,
      slugProvided: slugCheck.provided,
      slug: slugCheck.provided
        ? slugCheck.value
        : generateSlugFromName(nameCheck.value),
      timezone: timezoneCheck.value,
    },
  };
}

function validateAppointInitialLeaderPayload(payload) {
  if (!isPlainObject(payload)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const userIdCheck = parsePositiveIntId(payload.userId, 'Target User ID');
  if (!userIdCheck.ok) {
    return validationError(422, 'A valid target member userId is required.');
  }

  return {
    ok: true,
    value: {
      userId: userIdCheck.value,
    },
  };
}

function validateCreateInvitationPayload(payload) {
  if (!isPlainObject(payload)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const emailCheck = validateEmail(payload.email);
  if (!emailCheck.ok) {
    return validationError(422, emailCheck.message);
  }

  let proposedRole = TEAM_ROLES.MEMBER;
  const rawRole = payload.proposedRole;
  if (rawRole !== undefined && rawRole !== null && rawRole !== '') {
    if (typeof rawRole !== 'string' || !INVITATION_PROPOSED_ROLE_SET.has(rawRole.trim())) {
      return validationError(
        422,
        'proposedRole must be either "team_member" or "team_leader".',
      );
    }
    proposedRole = rawRole.trim();
  }

  return {
    ok: true,
    value: {
      email: emailCheck.value,
      proposedRole,
    },
  };
}

function validateInvitationStatusFilter(rawStatus) {
  if (rawStatus === undefined || rawStatus === null) {
    return { ok: true, value: null };
  }

  if (typeof rawStatus !== 'string') {
    return validationError(422, 'Invalid invitation status filter.');
  }

  const trimmed = rawStatus.trim().toLowerCase();
  if (trimmed === '') {
    return { ok: true, value: null };
  }

  if (!INVITATION_STATUS_SET.has(trimmed)) {
    return validationError(
      422,
      `status must be one of: ${INVITATION_STATUS_VALUES.join(', ')}.`,
    );
  }

  return { ok: true, value: trimmed };
}

function validateInvitationTokenPayload(payload) {
  if (!isPlainObject(payload)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const rawToken = typeof payload.token === 'string' ? payload.token.trim() : '';
  if (!INVITATION_TOKEN_REGEX.test(rawToken)) {
    return validationError(
      400,
      'Invitation token is invalid or malformed.',
      'INVALID_INVITATION_TOKEN',
    );
  }

  return {
    ok: true,
    value: {
      token: rawToken,
    },
  };
}

function validateOptionalReason(rawReason) {
  if (rawReason === undefined || rawReason === null) {
    return { ok: true, value: null };
  }

  if (typeof rawReason !== 'string') {
    return validationError(422, 'Reason must be a string.');
  }

  const trimmed = rawReason.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }

  if (trimmed.length > MEMBER_REASON_MAX) {
    return validationError(
      422,
      `Reason must be ${MEMBER_REASON_MAX} characters or fewer.`,
    );
  }

  return { ok: true, value: trimmed };
}

function validateChangeTeamRolePayload(payload) {
  if (!isPlainObject(payload)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  if (
    typeof payload.teamRole !== 'string' ||
    !INVITATION_PROPOSED_ROLE_SET.has(payload.teamRole.trim())
  ) {
    return validationError(
      422,
      'teamRole must be either "team_leader" or "team_member".',
    );
  }

  const reasonCheck = validateOptionalReason(payload.reason);
  if (!reasonCheck.ok) {
    return reasonCheck;
  }

  return {
    ok: true,
    value: {
      teamRole: payload.teamRole.trim(),
      reason: reasonCheck.value,
    },
  };
}

function validateReplacementIdMap(rawMap, mapName, keyLabel, valueLabel) {
  const result = new Map();
  if (rawMap === undefined) {
    return { ok: true, value: result };
  }

  if (!isPlainObject(rawMap)) {
    return validationError(422, `${mapName} must be an object mapping IDs to user IDs.`);
  }

  for (const [rawKey, rawVal] of Object.entries(rawMap)) {
    if (!POSITIVE_INT_KEY_REGEX.test(rawKey)) {
      return validationError(422, `${keyLabel} key "${rawKey}" in ${mapName} must be a positive integer.`);
    }

    const parsedKey = Number(rawKey);
    if (!Number.isSafeInteger(parsedKey) || parsedKey <= 0 || result.has(parsedKey)) {
      return validationError(422, `Invalid or duplicate ${keyLabel} in ${mapName}.`);
    }

    const valCheck = parsePositiveIntId(rawVal, valueLabel);
    if (!valCheck.ok) {
      return validationError(422, `Replacement ${valueLabel} for ${keyLabel} ${parsedKey} must be a positive integer.`);
    }

    result.set(parsedKey, valCheck.value);
  }

  return { ok: true, value: result };
}

function validateRemoveMemberPayload(payload) {
  const body = payload === undefined ? {} : payload;
  if (!isPlainObject(body)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const reasonCheck = validateOptionalReason(body.reason);
  if (!reasonCheck.ok) {
    return reasonCheck;
  }

  const projectMapCheck = validateReplacementIdMap(
    body.projectLeaderReplacements,
    'projectLeaderReplacements',
    'projectId',
    'userId',
  );
  if (!projectMapCheck.ok) {
    return projectMapCheck;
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
      projectLeaderReplacements: projectMapCheck.value,
      taskHandovers: taskMapCheck.value,
    },
  };
}

function rejectUnexpectedFields(payload, allowedKeys) {
  for (const key of Object.keys(payload)) {
    if (!allowedKeys.has(key)) {
      return validationError(
        422,
        `Field "${key}" is not permitted on this team operation.`,
      );
    }
  }
  return { ok: true };
}

function validateUpdateTeamPayload(payload) {
  if (!isPlainObject(payload)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const fieldCheck = rejectUnexpectedFields(payload, UPDATE_TEAM_ALLOWED_KEYS);
  if (!fieldCheck.ok) {
    return fieldCheck;
  }

  const updates = {};
  let hasChanges = false;

  if (Object.prototype.hasOwnProperty.call(payload, 'name')) {
    const nameCheck = validateTeamName(payload.name);
    if (!nameCheck.ok) {
      return nameCheck;
    }
    updates.name = nameCheck.value;
    hasChanges = true;
  }

  if (Object.prototype.hasOwnProperty.call(payload, 'timezone')) {
    if (typeof payload.timezone !== 'string' || payload.timezone.trim().length === 0) {
      return validationError(
        422,
        'Team timezone must be a valid non-empty IANA timezone identifier.',
      );
    }
    const timezoneCheck = validateTeamTimezone(payload.timezone);
    if (!timezoneCheck.ok) {
      return timezoneCheck;
    }
    updates.timezone = timezoneCheck.value;
    hasChanges = true;
  }

  if (!hasChanges) {
    return validationError(
      422,
      'At least one updatable field (name, timezone) is required.',
    );
  }

  return {
    ok: true,
    value: updates,
  };
}

function validateArchiveTeamPayload(payload) {
  const body = payload === undefined ? {} : payload;
  if (!isPlainObject(body)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const fieldCheck = rejectUnexpectedFields(body, ARCHIVE_TEAM_ALLOWED_KEYS);
  if (!fieldCheck.ok) {
    return fieldCheck;
  }

  return {
    ok: true,
    value: {},
  };
}

function validateLeaveTeamPayload(payload) {
  const body = payload === undefined ? {} : payload;
  if (!isPlainObject(body)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  const reasonCheck = validateOptionalReason(body.reason);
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

function parseStrictIsoTimestamp(rawValue, fieldName) {
  if (typeof rawValue !== 'string') {
    return validationError(422, `${fieldName} must be a valid ISO-8601 timestamp.`);
  }

  const trimmed = rawValue.trim();
  const match = ISO_TIMESTAMP_REGEX.exec(trimmed);
  if (!match) {
    return validationError(422, `${fieldName} must be a valid ISO-8601 timestamp.`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const tz = match[8];

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return validationError(422, `${fieldName} must be a valid ISO-8601 timestamp.`);
  }

  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    return validationError(422, `${fieldName} must be a valid calendar date.`);
  }

  if (tz !== 'Z') {
    const [offHourStr, offMinStr] = tz.slice(1).split(':');
    const offHour = Number(offHourStr);
    const offMin = Number(offMinStr);
    if (offHour > 23 || offMin > 59) {
      return validationError(422, `${fieldName} timezone offset is invalid.`);
    }
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return validationError(422, `${fieldName} must be a valid ISO-8601 timestamp.`);
  }

  return { ok: true, value: parsed };
}

function encodeActivityCursor({ occurredAt, sourceRank, sourceId }) {
  const payload = {
    t: occurredAt instanceof Date ? occurredAt.toISOString() : String(occurredAt),
    sr: Number(sourceRank),
    id: Number(sourceId),
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeActivityCursor(rawCursor) {
  if (typeof rawCursor !== 'string') {
    return validationError(422, 'cursor must be a valid base64url pagination token.');
  }

  const trimmed = rawCursor.trim();
  if (trimmed.length === 0 || trimmed.length > ACTIVITY_CURSOR_MAX_LENGTH) {
    return validationError(422, 'Invalid activity pagination cursor.');
  }

  if (!/^[A-Za-z0-9_-]+$/.test(trimmed)) {
    return validationError(422, 'Invalid activity pagination cursor.');
  }

  let parsed;
  try {
    const jsonText = Buffer.from(trimmed, 'base64url').toString('utf8');
    parsed = JSON.parse(jsonText);
  } catch {
    return validationError(422, 'Invalid activity pagination cursor.');
  }

  if (!isPlainObject(parsed)) {
    return validationError(422, 'Invalid activity pagination cursor.');
  }

  const allowedKeys = new Set(['t', 'sr', 'id']);
  for (const key of Object.keys(parsed)) {
    if (!allowedKeys.has(key)) {
      return validationError(422, 'Invalid activity pagination cursor.');
    }
  }

  const tsCheck = parseStrictIsoTimestamp(parsed.t, 'cursor timestamp');
  if (!tsCheck.ok) {
    return validationError(422, 'Invalid activity pagination cursor.');
  }

  if (!Number.isSafeInteger(parsed.sr) || !VALID_SOURCE_RANKS.has(parsed.sr)) {
    return validationError(422, 'Invalid activity pagination cursor.');
  }

  if (!Number.isSafeInteger(parsed.id) || parsed.id <= 0) {
    return validationError(422, 'Invalid activity pagination cursor.');
  }

  return {
    ok: true,
    value: {
      occurredAt: tsCheck.value,
      occurredAtMs: tsCheck.value.getTime(),
      sourceRank: parsed.sr,
      sourceId: parsed.id,
    },
  };
}

function validateListTeamActivityQuery(query = {}) {
  const source = query === undefined || query === null ? {} : query;
  if (!isPlainObject(source)) {
    return validationError(400, 'Query parameters must be valid key-value pairs.');
  }

  let limit = ACTIVITY_FEED_DEFAULT_LIMIT;
  if (source.limit !== undefined && source.limit !== null && String(source.limit).trim() !== '') {
    const rawLimit = String(source.limit).trim();
    if (!/^\d+$/.test(rawLimit)) {
      return validationError(
        422,
        `limit must be an integer between 1 and ${ACTIVITY_FEED_MAX_LIMIT}.`,
      );
    }
    const numericLimit = Number(rawLimit);
    if (
      !Number.isSafeInteger(numericLimit) ||
      numericLimit < 1 ||
      numericLimit > ACTIVITY_FEED_MAX_LIMIT
    ) {
      return validationError(
        422,
        `limit must be an integer between 1 and ${ACTIVITY_FEED_MAX_LIMIT}.`,
      );
    }
    limit = numericLimit;
  }

  let cursor = null;
  if (source.cursor !== undefined && source.cursor !== null && String(source.cursor).trim() !== '') {
    const cursorCheck = decodeActivityCursor(source.cursor);
    if (!cursorCheck.ok) {
      return cursorCheck;
    }
    cursor = cursorCheck.value;
  }

  let category = null;
  if (
    source.category !== undefined &&
    source.category !== null &&
    String(source.category).trim() !== ''
  ) {
    const normalizedCategory = String(source.category).trim();
    if (!ACTIVITY_FEED_CATEGORY_SET.has(normalizedCategory)) {
      return validationError(
        422,
        `category must be one of: ${ACTIVITY_FEED_CATEGORIES.join(', ')}.`,
      );
    }
    category = normalizedCategory;
  }

  let projectId = null;
  if (
    source.projectId !== undefined &&
    source.projectId !== null &&
    String(source.projectId).trim() !== ''
  ) {
    const projectCheck = parsePositiveIntId(String(source.projectId).trim(), 'Project ID');
    if (!projectCheck.ok) {
      return validationError(422, 'projectId must be a positive integer.');
    }
    projectId = projectCheck.value;
  }

  let actorUserId = null;
  if (
    source.actorUserId !== undefined &&
    source.actorUserId !== null &&
    String(source.actorUserId).trim() !== ''
  ) {
    const actorCheck = parsePositiveIntId(String(source.actorUserId).trim(), 'Actor User ID');
    if (!actorCheck.ok) {
      return validationError(422, 'actorUserId must be a positive integer.');
    }
    actorUserId = actorCheck.value;
  }

  let from = null;
  if (source.from !== undefined && source.from !== null && String(source.from).trim() !== '') {
    const fromCheck = parseStrictIsoTimestamp(String(source.from), 'from');
    if (!fromCheck.ok) {
      return fromCheck;
    }
    from = fromCheck.value;
  }

  let to = null;
  if (source.to !== undefined && source.to !== null && String(source.to).trim() !== '') {
    const toCheck = parseStrictIsoTimestamp(String(source.to), 'to');
    if (!toCheck.ok) {
      return toCheck;
    }
    to = toCheck.value;
  }

  if (from && to && from.getTime() > to.getTime()) {
    return validationError(
      422,
      'from timestamp must be less than or equal to to timestamp.',
    );
  }

  return {
    ok: true,
    value: {
      limit,
      cursor,
      category,
      projectId,
      actorUserId,
      from,
      to,
    },
  };
}

const DELEGATION_MUTATION_ALLOWED_KEYS = new Set(['category', 'reason']);
const DELEGATION_LIST_ALLOWED_KEYS = new Set([
  'includeRevoked',
  'userId',
  'category',
]);

function validateListTeamDelegationsQuery(query = {}) {
  const source = query === undefined || query === null ? {} : query;
  if (!isPlainObject(source)) {
    return validationError(400, 'Query parameters must be valid key-value pairs.');
  }

  for (const key of Object.keys(source)) {
    if (!DELEGATION_LIST_ALLOWED_KEYS.has(key)) {
      return validationError(
        422,
        `Query parameter "${key}" is not permitted when listing team delegations.`,
      );
    }
  }

  let includeRevoked = false;
  if (
    source.includeRevoked !== undefined &&
    source.includeRevoked !== null &&
    String(source.includeRevoked).trim() !== ''
  ) {
    const normalized =
      typeof source.includeRevoked === 'boolean'
        ? String(source.includeRevoked)
        : String(source.includeRevoked).trim().toLowerCase();
    if (normalized === 'true') {
      includeRevoked = true;
    } else if (normalized === 'false') {
      includeRevoked = false;
    } else {
      return validationError(422, 'includeRevoked must be "true" or "false".');
    }
  }

  let userId = null;
  if (
    source.userId !== undefined &&
    source.userId !== null &&
    String(source.userId).trim() !== ''
  ) {
    const userCheck = parsePositiveIntId(String(source.userId).trim(), 'User ID');
    if (!userCheck.ok) {
      return validationError(422, 'userId filter must be a positive integer.');
    }
    userId = userCheck.value;
  }

  let category = null;
  if (
    source.category !== undefined &&
    source.category !== null &&
    String(source.category).trim() !== ''
  ) {
    const categoryCheck = validateCoLeaderDelegationCategory(
      String(source.category).trim(),
    );
    if (!categoryCheck.ok) {
      return categoryCheck;
    }
    category = categoryCheck.category;
  }

  return {
    ok: true,
    value: {
      includeRevoked,
      userId,
      category,
    },
  };
}

function validateDelegationMutationPayload(payload, operationLabel = 'delegation') {
  const body = payload === undefined ? {} : payload;
  if (!isPlainObject(body)) {
    return validationError(400, 'Request body must be a JSON object.');
  }

  for (const key of Object.keys(body)) {
    if (!DELEGATION_MUTATION_ALLOWED_KEYS.has(key)) {
      return validationError(
        422,
        `Field "${key}" is not permitted on Co-Leader ${operationLabel}.`,
      );
    }
  }

  let category = ALLOWED_CO_LEADER_DELEGATION_CATEGORIES[0];
  if (body.category !== undefined) {
    if (typeof body.category !== 'string') {
      return validateCoLeaderDelegationCategory(body.category);
    }
    const categoryCheck = validateCoLeaderDelegationCategory(body.category.trim());
    if (!categoryCheck.ok) {
      return categoryCheck;
    }
    category = categoryCheck.category;
  }

  const reasonCheck = validateOptionalReason(body.reason);
  if (!reasonCheck.ok) {
    return reasonCheck;
  }

  return {
    ok: true,
    value: {
      category,
      reason: reasonCheck.value,
    },
  };
}

function validateGrantDelegationPayload(payload) {
  return validateDelegationMutationPayload(payload, 'grant');
}

function validateRevokeDelegationPayload(payload) {
  return validateDelegationMutationPayload(payload, 'revocation');
}

module.exports = {
  TEAM_NAME_MIN,
  TEAM_NAME_MAX,
  TEAM_SLUG_MIN,
  TEAM_SLUG_MAX,
  TEAM_SLUG_REGEX,
  INVITATION_STATUS_VALUES,
  INVITATION_PROPOSED_ROLES,
  INVITATION_TOKEN_REGEX,
  MEMBER_REASON_MAX,
  ACTIVITY_FEED_DEFAULT_LIMIT,
  ACTIVITY_FEED_MAX_LIMIT,
  ACTIVITY_FEED_CATEGORIES,
  ACTIVITY_SOURCE_RANKS,
  parseTeamId,
  parseUserId,
  parseInvitationId,
  validateTeamName,
  generateSlugFromName,
  validateTeamSlug,
  validateTeamTimezone,
  validateCreateTeamPayload,
  validateAppointInitialLeaderPayload,
  validateCreateInvitationPayload,
  validateInvitationStatusFilter,
  validateInvitationTokenPayload,
  validateOptionalReason,
  validateChangeTeamRolePayload,
  validateReplacementIdMap,
  validateRemoveMemberPayload,
  validateLeaveTeamPayload,
  validateUpdateTeamPayload,
  validateArchiveTeamPayload,
  encodeActivityCursor,
  decodeActivityCursor,
  validateListTeamActivityQuery,
  validateListTeamDelegationsQuery,
  validateGrantDelegationPayload,
  validateRevokeDelegationPayload,
};
