const { getDb, withRepeatableReadTransaction } = require('../database/knex');

const ACCOUNT_ROLES = Object.freeze({
  SYSTEM_ADMIN: 'system_admin',
  STANDARD_USER: 'standard_user',
});

const TEAM_ROLES = Object.freeze({
  LEADER: 'team_leader',
  MEMBER: 'team_member',
});

const PROJECT_ROLES = Object.freeze({
  LEADER: 'project_leader',
  MEMBER: 'project_member',
});

const ALL_SCHEMA_DELEGATION_CATEGORIES = Object.freeze([
  'task_creation',
  'deadline_priority_change',
  'task_deletion',
  'workload_redistribution',
]);

// Foundation Plan v2.5: only workload_redistribution grants Co-Leader request authority.
const ALLOWED_CO_LEADER_DELEGATION_CATEGORIES = Object.freeze([
  'workload_redistribution',
]);

const ALLOWED_CO_LEADER_DELEGATION_SET = new Set(
  ALLOWED_CO_LEADER_DELEGATION_CATEGORIES,
);

const DISALLOWED_CO_LEADER_DELEGATION_CATEGORIES = Object.freeze([
  'task_creation',
  'deadline_priority_change',
  'task_deletion',
]);

const CANONICAL_REQUEST_TYPES = Object.freeze({
  TASK_CREATION: 'task_creation',
  DEADLINE_PRIORITY_CHANGE: 'deadline_priority_change',
  TASK_DELETION: 'task_deletion',
  TASK_REASSIGNMENT: 'task_reassignment',
});

const CANONICAL_REQUEST_TYPE_SET = new Set(Object.values(CANONICAL_REQUEST_TYPES));

// Foundation Plan v2.5 (Decision D): active Project Leader is primary approver
// for all four project-scoped request types.
const PROJECT_LEADER_APPROVABLE_REQUEST_TYPES = Object.freeze([
  CANONICAL_REQUEST_TYPES.TASK_CREATION,
  CANONICAL_REQUEST_TYPES.DEADLINE_PRIORITY_CHANGE,
  CANONICAL_REQUEST_TYPES.TASK_DELETION,
  CANONICAL_REQUEST_TYPES.TASK_REASSIGNMENT,
]);

// Canonical top-down row-locking hierarchy for REPEATABLE READ write transactions.
const CANONICAL_LOCK_ORDER = Object.freeze([
  'teams',
  'team_memberships',
  'co_leader_delegations',
  'projects',
  'project_memberships',
  'tasks',
  'task_assignments',
  'task_requests',
  'team_ownership_transfers',
  'team_invitations',
]);

const LOCK_ORDER_INDEX = new Map(
  CANONICAL_LOCK_ORDER.map((tableName, index) => [tableName, index]),
);

function authFail(status, code, message) {
  return {
    ok: false,
    status,
    code,
    message,
  };
}

function parsePositiveIntId(rawValue, label = 'Resource ID') {
  if (typeof rawValue === 'number') {
    if (Number.isSafeInteger(rawValue) && rawValue > 0) {
      return { ok: true, value: rawValue };
    }
    return authFail(400, 'VALIDATION_ERROR', `${label} must be a positive integer.`);
  }

  if (typeof rawValue === 'string') {
    const trimmed = rawValue.trim();
    if (/^[1-9]\d{0,18}$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        return { ok: true, value: parsed };
      }
    }
  }

  return authFail(400, 'VALIDATION_ERROR', `${label} must be a positive integer.`);
}

function normalizeActorContext(actorUserOrId) {
  if (actorUserOrId && typeof actorUserOrId === 'object') {
    const idCheck = parsePositiveIntId(actorUserOrId.id, 'User ID');
    if (!idCheck.ok) {
      return authFail(401, 'UNAUTHENTICATED', 'Authentication required.');
    }
    if (
      actorUserOrId.accountStatus !== undefined &&
      actorUserOrId.accountStatus !== 'active'
    ) {
      return authFail(401, 'UNAUTHENTICATED', 'Authentication required.');
    }
    if (
      actorUserOrId.emailVerified !== undefined &&
      !actorUserOrId.emailVerified
    ) {
      return authFail(401, 'UNAUTHENTICATED', 'Authentication required.');
    }
    return {
      ok: true,
      userId: idCheck.value,
      accountRole: actorUserOrId.accountRole || null,
    };
  }

  const idCheck = parsePositiveIntId(actorUserOrId, 'User ID');
  if (!idCheck.ok) {
    return authFail(401, 'UNAUTHENTICATED', 'Authentication required.');
  }

  return {
    ok: true,
    userId: idCheck.value,
    accountRole: null,
  };
}

/**
 * Tracks SELECT ... FOR UPDATE acquisitions inside a single REPEATABLE READ
 * transaction to prevent AB-BA deadlocks across collaborative write services.
 */
function createLockOrderTracker() {
  let highestIndex = -1;
  const acquiredTables = [];

  return {
    recordLock(tableName) {
      if (!LOCK_ORDER_INDEX.has(tableName)) {
        const error = new Error(
          `Unknown table '${String(tableName)}' in canonical lock hierarchy.`,
        );
        error.statusCode = 500;
        error.code = 'LOCK_ORDER_VIOLATION';
        throw error;
      }

      const nextIndex = LOCK_ORDER_INDEX.get(tableName);
      if (nextIndex < highestIndex) {
        const error = new Error(
          `Lock hierarchy violation: cannot lock '${tableName}' after '${acquiredTables[acquiredTables.length - 1]}'.`,
        );
        error.statusCode = 500;
        error.code = 'LOCK_ORDER_VIOLATION';
        throw error;
      }

      highestIndex = nextIndex;
      acquiredTables.push(tableName);
    },
    getAcquiredTables() {
      return [...acquiredTables];
    },
  };
}

function applyRowLock(query, tableName, { lock = false, lockTracker = null } = {}) {
  if (!lock) {
    return query;
  }
  if (lockTracker) {
    lockTracker.recordLock(tableName);
  }
  return query.forUpdate();
}

/**
 * System Admin role check. Only applies to explicit System Admin routes;
 * never treated as a bypass inside private Solo, Team, Project, or Task checks.
 */
function isSystemAdmin(authUser) {
  return Boolean(
    authUser &&
      authUser.accountRole === ACCOUNT_ROLES.SYSTEM_ADMIN &&
      (authUser.accountStatus === undefined || authUser.accountStatus === 'active'),
  );
}

/**
 * Pure ownership check for a personal Solo Workspace.
 * System Admin role explicitly does not grant bypass access to another user's workspace.
 */
function authorizeSoloWorkspaceAccess({
  actorUser,
  workspace,
  concealUnauthorized = false,
}) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  if (!workspace || workspace.owner_user_id === undefined || workspace.owner_user_id === null) {
    return authFail(
      404,
      'SOLO_WORKSPACE_NOT_FOUND',
      'Personal Solo Workspace was not found.',
    );
  }

  if (Number(workspace.owner_user_id) !== actorCheck.userId) {
    return concealUnauthorized
      ? authFail(404, 'SOLO_WORKSPACE_NOT_FOUND', 'Personal Solo Workspace was not found.')
      : authFail(403, 'FORBIDDEN', 'You do not have access to this Solo Workspace.');
  }

  return {
    ok: true,
    status: 200,
    ownerUserId: actorCheck.userId,
  };
}

function isActiveTeam(team) {
  return Boolean(team && team.status === 'active');
}

function isTeamOwner(team, userId) {
  const idCheck = parsePositiveIntId(userId, 'User ID');
  if (!idCheck.ok || !team) {
    return false;
  }
  return Number(team.owner_user_id) === idCheck.value;
}

function isActiveTeamMembership(membership, expectedTeamId = null) {
  if (!membership || membership.status !== 'active') {
    return false;
  }
  if (expectedTeamId !== null && expectedTeamId !== undefined) {
    return Number(membership.team_id) === Number(expectedTeamId);
  }
  return true;
}

function isActiveTeamLeader(membership, expectedTeamId = null) {
  return (
    isActiveTeamMembership(membership, expectedTeamId) &&
    membership.team_role === TEAM_ROLES.LEADER
  );
}

function validateCoLeaderDelegationCategory(category) {
  if (typeof category !== 'string' || !ALLOWED_CO_LEADER_DELEGATION_SET.has(category)) {
    return authFail(
      422,
      'DELEGATION_CATEGORY_NOT_ALLOWED',
      'Co-Leader delegated authority is restricted exclusively to workload_redistribution.',
    );
  }
  return { ok: true, category };
}

function isActiveCoLeaderDelegation(delegation, teamMembership) {
  if (!isActiveTeamMembership(teamMembership)) {
    return false;
  }
  if (!delegation || delegation.status !== 'active') {
    return false;
  }
  if (Number(delegation.team_membership_id) !== Number(teamMembership.id)) {
    return false;
  }
  return validateCoLeaderDelegationCategory(delegation.category).ok;
}

function isActiveProject(project, expectedTeamId = null) {
  if (!project || project.status !== 'active') {
    return false;
  }
  if (expectedTeamId !== null && expectedTeamId !== undefined) {
    return Number(project.team_id) === Number(expectedTeamId);
  }
  return true;
}

/**
 * Pure Team-level authorization evaluator.
 * - Team Owner (`teams.owner_user_id`) and Team Leader (`team_memberships.team_role === 'team_leader'`)
 *   are evaluated independently and are NOT interchangeable.
 * - Active team membership is required for Team Leader and Team Member access.
 * - Membership status ('removed' or 'left') is strictly rejected.
 */
function evaluateTeamAccess({
  actorUser,
  team,
  teamMembership,
  requireRole = null,
  requireOwner = false,
  allowOwner = false,
  concealUnauthorized = false,
} = {}) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  if (!team) {
    return authFail(404, 'TEAM_NOT_FOUND', 'Team was not found.');
  }

  const ownerMatch = isTeamOwner(team, actorCheck.userId);
  const ownerAllowed = Boolean(allowOwner && ownerMatch);
  const membershipActive =
    isActiveTeamMembership(teamMembership, team.id) &&
    Number(teamMembership.user_id) === actorCheck.userId;

  if (!membershipActive && !((requireOwner || allowOwner) && ownerMatch)) {
    return concealUnauthorized
      ? authFail(404, 'TEAM_NOT_FOUND', 'Team was not found.')
      : authFail(403, 'FORBIDDEN', 'Active team membership is required.');
  }

  if (requireOwner && !ownerMatch) {
    return concealUnauthorized
      ? authFail(404, 'TEAM_NOT_FOUND', 'Team was not found.')
      : authFail(403, 'TEAM_OWNER_REQUIRED', 'Only the Team Owner may perform this action.');
  }

  if (
    requireRole === TEAM_ROLES.LEADER &&
    !isActiveTeamLeader(teamMembership, team.id) &&
    !ownerAllowed
  ) {
    return authFail(
      403,
      'TEAM_LEADER_REQUIRED',
      'Active Team Leader membership is required.',
    );
  }

  if (
    requireRole === TEAM_ROLES.MEMBER &&
    (!membershipActive || teamMembership.team_role !== TEAM_ROLES.MEMBER)
  ) {
    return authFail(
      403,
      'FORBIDDEN',
      'Active Team Member role is required.',
    );
  }

  if (!isActiveTeam(team)) {
    return authFail(409, 'TEAM_ARCHIVED', 'This team is archived and read-only.');
  }

  return {
    ok: true,
    status: 200,
    authContext: {
      userId: actorCheck.userId,
      teamId: Number(team.id),
      team,
      teamMembership: membershipActive ? teamMembership : null,
      isTeamOwner: ownerMatch,
      isTeamLeader: isActiveTeamLeader(teamMembership, team.id),
      teamRole: membershipActive ? teamMembership.team_role : null,
    },
  };
}

/**
 * Pure Project-level authorization evaluator.
 * - Requires active parent-team membership; removed/left team members immediately
 *   lose Project Leader and Project Member authority.
 * - Cross-team project references fail closed as 404.
 * - Enforces composite team_membership_id alignment when present.
 */
function evaluateProjectAccess({
  actorUser,
  team,
  project,
  teamMembership,
  projectMembership,
  expectedTeamId = null,
  requireRole = null,
  allowTeamLeader = false,
  concealUnauthorized = false,
} = {}) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  if (!team || !project) {
    return authFail(404, 'PROJECT_NOT_FOUND', 'Project was not found.');
  }

  if (Number(project.team_id) !== Number(team.id)) {
    return authFail(404, 'PROJECT_NOT_FOUND', 'Project was not found.');
  }

  if (
    expectedTeamId !== null &&
    expectedTeamId !== undefined &&
    Number(project.team_id) !== Number(expectedTeamId)
  ) {
    return authFail(404, 'PROJECT_NOT_FOUND', 'Project was not found.');
  }

  const hasActiveTeam =
    isActiveTeamMembership(teamMembership, team.id) &&
    Number(teamMembership.user_id) === actorCheck.userId;

  if (!hasActiveTeam) {
    return concealUnauthorized
      ? authFail(404, 'PROJECT_NOT_FOUND', 'Project was not found.')
      : authFail(
          403,
          'FORBIDDEN',
          'Active parent team membership is required to access this project.',
        );
  }

  const teamLeaderActive = isActiveTeamLeader(teamMembership, team.id);
  const projectMemberValid =
    Boolean(projectMembership) &&
    projectMembership.status === 'active' &&
    Number(projectMembership.project_id) === Number(project.id) &&
    Number(projectMembership.team_id) === Number(team.id) &&
    Number(projectMembership.user_id) === actorCheck.userId &&
    (projectMembership.team_membership_id === undefined ||
      Number(projectMembership.team_membership_id) === Number(teamMembership.id));

  const projectLeaderActive =
    projectMemberValid && projectMembership.project_role === PROJECT_ROLES.LEADER;

  const allowedByTeamLeader = Boolean(allowTeamLeader && teamLeaderActive);

  if (requireRole === PROJECT_ROLES.LEADER) {
    if (!projectLeaderActive && !allowedByTeamLeader) {
      return concealUnauthorized
        ? authFail(404, 'PROJECT_NOT_FOUND', 'Project was not found.')
        : authFail(
            403,
            'PROJECT_LEADER_REQUIRED',
            'Active Project Leader authority is required.',
          );
    }
  } else if (!projectMemberValid && !allowedByTeamLeader) {
    return concealUnauthorized
      ? authFail(404, 'PROJECT_NOT_FOUND', 'Project was not found.')
      : authFail(
          403,
          'FORBIDDEN',
          'Active project membership is required to access this project.',
        );
  }

  if (!isActiveTeam(team)) {
    return authFail(409, 'TEAM_ARCHIVED', 'Parent team is archived and read-only.');
  }

  if (!isActiveProject(project, team.id)) {
    return authFail(409, 'PROJECT_ARCHIVED', 'This project is archived and read-only.');
  }

  return {
    ok: true,
    status: 200,
    authContext: {
      userId: actorCheck.userId,
      teamId: Number(team.id),
      projectId: Number(project.id),
      team,
      project,
      teamMembership,
      projectMembership: projectMemberValid ? projectMembership : null,
      isTeamLeader: teamLeaderActive,
      isProjectLeader: projectLeaderActive,
      projectRole: projectMemberValid ? projectMembership.project_role : null,
    },
  };
}

/**
 * Pure evaluator for direct collaborative task reassignment.
 * Direct reassignment is exclusively Team Leader authority; Co-Leaders,
 * Project Leaders, Members, and System Admins without Team Leader role are denied.
 */
function evaluateDirectTaskReassignment({
  actorUser,
  team,
  teamMembership,
  project = null,
  task,
} = {}) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  if (!task || (task.scope_type !== 'team' && task.scope_type !== 'project')) {
    return authFail(404, 'TASK_NOT_FOUND', 'Collaborative task was not found.');
  }

  if (!team || Number(task.team_id) !== Number(team.id)) {
    return authFail(404, 'TASK_NOT_FOUND', 'Collaborative task was not found.');
  }

  if (
    task.scope_type === 'project' &&
    (!project ||
      Number(project.id) !== Number(task.project_id) ||
      Number(project.team_id) !== Number(team.id))
  ) {
    return authFail(404, 'TASK_NOT_FOUND', 'Collaborative task was not found.');
  }

  if (
    !isActiveTeamMembership(teamMembership, team.id) ||
    Number(teamMembership.user_id) !== actorCheck.userId
  ) {
    return authFail(403, 'FORBIDDEN', 'Active team membership is required.');
  }

  if (!isActiveTeamLeader(teamMembership, team.id)) {
    return authFail(
      403,
      'DIRECT_REASSIGNMENT_FORBIDDEN',
      'Only an active Team Leader may directly reassign collaborative tasks.',
    );
  }

  if (!isActiveTeam(team)) {
    return authFail(409, 'TEAM_ARCHIVED', 'This team is archived and read-only.');
  }

  if (task.scope_type === 'project' && !isActiveProject(project, team.id)) {
    return authFail(409, 'PROJECT_ARCHIVED', 'This project is archived and read-only.');
  }

  if (task.is_archived) {
    return authFail(409, 'TASK_ARCHIVED', 'Archived tasks cannot be reassigned.');
  }

  return {
    ok: true,
    status: 200,
    authoritySource: 'team_leader',
  };
}

/**
 * Pure Foundation Plan v2.5 Request Approval Authority evaluator.
 * - Rejects self-approval (`requester_id === actorUserId`) for every role.
 * - Requires `request.status === 'pending'`.
 * - Team Leader: primary on team scope, override on project scope.
 * - Project Leader: primary on all 4 project-scoped request types (incl. task_reassignment).
 * - Co-Leader: eligible task_reassignment ONLY, requiring active `workload_redistribution`
 *   delegation + active team membership + active exact project membership for project scope.
 */
function evaluateRequestApprovalAuthority({
  actorUser,
  request,
  team,
  project = null,
  teamMembership,
  projectMembership = null,
  coLeaderDelegation = null,
  targetTask = null,
} = {}) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  if (!request || !CANONICAL_REQUEST_TYPE_SET.has(request.request_type)) {
    return authFail(404, 'REQUEST_NOT_FOUND', 'Task request was not found.');
  }

  if (!team || Number(request.team_id) !== Number(team.id)) {
    return authFail(404, 'REQUEST_NOT_FOUND', 'Task request was not found.');
  }

  if (request.scope_type === 'team' && request.project_id !== null && request.project_id !== undefined) {
    return authFail(404, 'REQUEST_NOT_FOUND', 'Task request scope is invalid.');
  }

  if (request.scope_type === 'project') {
    if (
      request.project_id === null ||
      request.project_id === undefined ||
      !project ||
      Number(project.id) !== Number(request.project_id) ||
      Number(project.team_id) !== Number(team.id)
    ) {
      return authFail(404, 'REQUEST_NOT_FOUND', 'Task request project was not found.');
    }
  } else if (request.scope_type !== 'team') {
    return authFail(404, 'REQUEST_NOT_FOUND', 'Task request was not found.');
  }

  if (
    !isActiveTeamMembership(teamMembership, team.id) ||
    Number(teamMembership.user_id) !== actorCheck.userId
  ) {
    return authFail(
      403,
      'FORBIDDEN',
      'Active team membership is required to review this request.',
    );
  }

  // Validate target task scope consistency if targetTask is supplied for existing-task requests.
  if (request.request_type !== CANONICAL_REQUEST_TYPES.TASK_CREATION && targetTask) {
    if (
      targetTask.scope_type !== request.scope_type ||
      Number(targetTask.team_id) !== Number(team.id) ||
      (request.scope_type === 'project'
        ? Number(targetTask.project_id) !== Number(request.project_id)
        : targetTask.project_id !== null)
    ) {
      return authFail(404, 'TASK_NOT_FOUND', 'Target task does not belong to request scope.');
    }
  }

  if (Number(request.requester_id) === actorCheck.userId) {
    return authFail(
      403,
      'SELF_APPROVAL_FORBIDDEN',
      'Users cannot approve or reject their own task requests.',
    );
  }

  if (request.status !== 'pending') {
    return authFail(
      409,
      'REQUEST_NOT_PENDING',
      'Only pending requests can be approved or rejected.',
    );
  }

  if (!isActiveTeam(team)) {
    return authFail(409, 'TEAM_ARCHIVED', 'This team is archived and read-only.');
  }

  if (request.scope_type === 'project' && !isActiveProject(project, team.id)) {
    return authFail(409, 'PROJECT_ARCHIVED', 'This project is archived and read-only.');
  }

  if (targetTask && targetTask.is_archived) {
    return authFail(409, 'TASK_ARCHIVED', 'Cannot approve a request targeting an archived task.');
  }

  // 1. Active Team Leader (team scope primary; project scope override)
  if (isActiveTeamLeader(teamMembership, team.id)) {
    return {
      ok: true,
      status: 200,
      authoritySource: 'team_leader',
    };
  }

  const validProjectMembership =
    request.scope_type === 'project' &&
    Boolean(projectMembership) &&
    projectMembership.status === 'active' &&
    Number(projectMembership.project_id) === Number(request.project_id) &&
    Number(projectMembership.team_id) === Number(team.id) &&
    Number(projectMembership.user_id) === actorCheck.userId &&
    (projectMembership.team_membership_id === undefined ||
      Number(projectMembership.team_membership_id) === Number(teamMembership.id));

  // 2. Active Project Leader (primary approver for all 4 project-scoped request types)
  if (
    request.scope_type === 'project' &&
    validProjectMembership &&
    projectMembership.project_role === PROJECT_ROLES.LEADER &&
    PROJECT_LEADER_APPROVABLE_REQUEST_TYPES.includes(request.request_type)
  ) {
    return {
      ok: true,
      status: 200,
      authoritySource: 'project_leader',
    };
  }

  // 3. Co-Leader delegation (strictly task_reassignment + workload_redistribution only)
  if (coLeaderDelegation && coLeaderDelegation.status === 'active') {
    const categoryCheck = validateCoLeaderDelegationCategory(coLeaderDelegation.category);
    if (!categoryCheck.ok) {
      return categoryCheck;
    }

    if (
      request.request_type === CANONICAL_REQUEST_TYPES.TASK_REASSIGNMENT &&
      isActiveCoLeaderDelegation(coLeaderDelegation, teamMembership)
    ) {
      if (request.scope_type === 'project' && !validProjectMembership) {
        return authFail(
          403,
          'FORBIDDEN',
          'Project membership is required for delegated project reassignment approval.',
        );
      }

      return {
        ok: true,
        status: 200,
        authoritySource: 'co_leader_delegation',
      };
    }
  }

  return authFail(
    403,
    'INSUFFICIENT_AUTHORITY',
    'You do not have authority to approve or reject this request.',
  );
}

/**
 * Low-level DB lookup helpers using canonical lock hierarchy when `lock = true`.
 */
async function findTeamById(dbOrTrx, teamId, { lock = false, lockTracker = null } = {}) {
  const query = applyRowLock(
    dbOrTrx('teams')
      .select('id', 'name', 'slug', 'owner_user_id', 'timezone', 'status', 'archived_at')
      .where({ id: teamId }),
    'teams',
    { lock, lockTracker },
  );
  return query.first();
}

async function findActiveTeamMembership(
  dbOrTrx,
  teamId,
  userId,
  { lock = false, lockTracker = null } = {},
) {
  const query = applyRowLock(
    dbOrTrx('team_memberships')
      .select('id', 'team_id', 'user_id', 'team_role', 'status', 'joined_at', 'removed_at')
      .where({
        team_id: teamId,
        user_id: userId,
        status: 'active',
      })
      .orderBy('id', 'asc'),
    'team_memberships',
    { lock, lockTracker },
  );
  return query.first();
}

async function findActiveCoLeaderDelegation(
  dbOrTrx,
  teamMembershipId,
  category,
  { lock = false, lockTracker = null } = {},
) {
  const categoryCheck = validateCoLeaderDelegationCategory(category);
  if (!categoryCheck.ok) {
    return null;
  }

  const query = applyRowLock(
    dbOrTrx('co_leader_delegations')
      .select('id', 'team_membership_id', 'category', 'status', 'granted_by', 'granted_at')
      .where({
        team_membership_id: teamMembershipId,
        category: categoryCheck.category,
        status: 'active',
      })
      .orderBy('id', 'asc'),
    'co_leader_delegations',
    { lock, lockTracker },
  );
  return query.first();
}

async function findProjectById(
  dbOrTrx,
  projectId,
  { lock = false, lockTracker = null } = {},
) {
  const query = applyRowLock(
    dbOrTrx('projects')
      .select('id', 'team_id', 'name', 'timezone', 'status', 'archived_at')
      .where({ id: projectId }),
    'projects',
    { lock, lockTracker },
  );
  return query.first();
}

async function findActiveProjectMembership(
  dbOrTrx,
  projectId,
  userId,
  { lock = false, lockTracker = null } = {},
) {
  const query = applyRowLock(
    dbOrTrx('project_memberships')
      .select(
        'id',
        'project_id',
        'team_id',
        'team_membership_id',
        'user_id',
        'project_role',
        'status',
        'joined_at',
        'removed_at',
      )
      .where({
        project_id: projectId,
        user_id: userId,
        status: 'active',
      })
      .orderBy('id', 'asc'),
    'project_memberships',
    { lock, lockTracker },
  );
  return query.first();
}

/**
 * Verifies Team access against the database.
 * Read-only callers keep `lock = false`; transactional write callers pass `trx`,
 * `lock: true`, and `lockTracker`.
 */
async function verifyTeamAccess(
  dbOrTrx,
  {
    actorUser,
    teamId,
    requireRole = null,
    requireOwner = false,
    allowOwner = false,
    concealUnauthorized = false,
    lock = false,
    lockTracker = null,
  } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const teamIdCheck = parsePositiveIntId(teamId, 'Team ID');
  if (!teamIdCheck.ok) {
    return teamIdCheck;
  }

  const db = dbOrTrx || getDb();
  const team = await findTeamById(db, teamIdCheck.value, { lock, lockTracker });
  if (!team) {
    return authFail(404, 'TEAM_NOT_FOUND', 'Team was not found.');
  }

  const teamMembership = await findActiveTeamMembership(
    db,
    team.id,
    actorCheck.userId,
    { lock, lockTracker },
  );

  return evaluateTeamAccess({
    actorUser,
    team,
    teamMembership: teamMembership || null,
    requireRole,
    requireOwner,
    allowOwner,
    concealUnauthorized,
  });
}

/**
 * Verifies Co-Leader delegation access against the database.
 * Rejects every category other than `workload_redistribution`.
 */
async function verifyCoLeaderDelegationAccess(
  dbOrTrx,
  {
    actorUser,
    teamId,
    category = 'workload_redistribution',
    projectId = null,
    concealUnauthorized = false,
    lock = false,
    lockTracker = null,
  } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const categoryCheck = validateCoLeaderDelegationCategory(category);
  if (!categoryCheck.ok) {
    return categoryCheck;
  }

  const teamIdCheck = parsePositiveIntId(teamId, 'Team ID');
  if (!teamIdCheck.ok) {
    return teamIdCheck;
  }

  let normalizedProjectId = null;
  if (projectId !== null && projectId !== undefined) {
    const projectIdCheck = parsePositiveIntId(projectId, 'Project ID');
    if (!projectIdCheck.ok) {
      return projectIdCheck;
    }
    normalizedProjectId = projectIdCheck.value;
  }

  const db = dbOrTrx || getDb();
  const team = await findTeamById(db, teamIdCheck.value, { lock, lockTracker });
  if (!team) {
    return authFail(404, 'TEAM_NOT_FOUND', 'Team was not found.');
  }

  const teamMembership = await findActiveTeamMembership(
    db,
    team.id,
    actorCheck.userId,
    { lock, lockTracker },
  );

  const delegation = teamMembership
    ? await findActiveCoLeaderDelegation(db, teamMembership.id, categoryCheck.category, {
        lock,
        lockTracker,
      })
    : null;

  let project = null;
  let projectMembership = null;
  if (normalizedProjectId !== null) {
    project = await findProjectById(db, normalizedProjectId, { lock, lockTracker });
    if (!project || Number(project.team_id) !== Number(team.id)) {
      return authFail(404, 'PROJECT_NOT_FOUND', 'Project was not found.');
    }
    projectMembership = await findActiveProjectMembership(
      db,
      project.id,
      actorCheck.userId,
      { lock, lockTracker },
    );
  }

  const teamAuth = evaluateTeamAccess({
    actorUser,
    team,
    teamMembership: teamMembership || null,
    concealUnauthorized,
  });
  if (!teamAuth.ok) {
    return teamAuth;
  }

  if (!isActiveCoLeaderDelegation(delegation, teamMembership)) {
    return authFail(
      403,
      'CO_LEADER_DELEGATION_REQUIRED',
      'Active workload_redistribution Co-Leader delegation is required.',
    );
  }

  if (normalizedProjectId !== null) {
    const projectAuth = evaluateProjectAccess({
      actorUser,
      team,
      project,
      teamMembership,
      projectMembership: projectMembership || null,
      concealUnauthorized,
    });
    if (!projectAuth.ok) {
      return projectAuth;
    }
  }

  return {
    ok: true,
    status: 200,
    authContext: {
      userId: actorCheck.userId,
      teamId: Number(team.id),
      projectId: project ? Number(project.id) : null,
      team,
      teamMembership,
      delegation,
      project,
      projectMembership,
    },
  };
}

/**
 * Verifies Project access against the database.
 * Uses a preliminary non-locking team_id lookup when `lock = true` and `teamId`
 * is omitted, then acquires locks strictly in canonical top-down order and
 * revalidates `project.team_id === team.id` after locks are held.
 */
async function verifyProjectAccess(
  dbOrTrx,
  {
    actorUser,
    projectId,
    teamId = null,
    requireRole = null,
    allowTeamLeader = false,
    concealUnauthorized = false,
    lock = false,
    lockTracker = null,
  } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const projectIdCheck = parsePositiveIntId(projectId, 'Project ID');
  if (!projectIdCheck.ok) {
    return projectIdCheck;
  }

  let expectedTeamId = null;
  if (teamId !== null && teamId !== undefined) {
    const teamIdCheck = parsePositiveIntId(teamId, 'Team ID');
    if (!teamIdCheck.ok) {
      return teamIdCheck;
    }
    expectedTeamId = teamIdCheck.value;
  }

  const db = dbOrTrx || getDb();

  let lookupTeamId = expectedTeamId;
  if (lookupTeamId === null) {
    const prelimProject = await db('projects')
      .select('id', 'team_id')
      .where({ id: projectIdCheck.value })
      .first();

    if (!prelimProject) {
      return authFail(404, 'PROJECT_NOT_FOUND', 'Project was not found.');
    }
    lookupTeamId = Number(prelimProject.team_id);
  }

  const team = await findTeamById(db, lookupTeamId, { lock, lockTracker });
  if (!team) {
    return authFail(404, 'PROJECT_NOT_FOUND', 'Project was not found.');
  }

  const teamMembership = await findActiveTeamMembership(
    db,
    team.id,
    actorCheck.userId,
    { lock, lockTracker },
  );

  const project = await findProjectById(db, projectIdCheck.value, {
    lock,
    lockTracker,
  });

  if (!project || Number(project.team_id) !== Number(team.id)) {
    return authFail(404, 'PROJECT_NOT_FOUND', 'Project was not found.');
  }

  const projectMembership = await findActiveProjectMembership(
    db,
    project.id,
    actorCheck.userId,
    { lock, lockTracker },
  );

  return evaluateProjectAccess({
    actorUser,
    team,
    project,
    teamMembership: teamMembership || null,
    projectMembership: projectMembership || null,
    expectedTeamId,
    requireRole,
    allowTeamLeader,
    concealUnauthorized,
  });
}

async function runReadAuthorization(work, { dbOverride = null } = {}) {
  const db = dbOverride || getDb();
  return work(db);
}

async function runLockedAuthorization(work, { dbOverride = null } = {}) {
  return withRepeatableReadTransaction(async (trx, meta) => {
    const lockTracker = createLockOrderTracker();
    return work(trx, { ...meta, lockTracker });
  }, dbOverride);
}

module.exports = {
  ACCOUNT_ROLES,
  TEAM_ROLES,
  PROJECT_ROLES,
  ALL_SCHEMA_DELEGATION_CATEGORIES,
  ALLOWED_CO_LEADER_DELEGATION_CATEGORIES,
  DISALLOWED_CO_LEADER_DELEGATION_CATEGORIES,
  CANONICAL_REQUEST_TYPES,
  PROJECT_LEADER_APPROVABLE_REQUEST_TYPES,
  CANONICAL_LOCK_ORDER,
  authFail,
  parsePositiveIntId,
  normalizeActorContext,
  createLockOrderTracker,
  isSystemAdmin,
  authorizeSoloWorkspaceAccess,
  isActiveTeam,
  isTeamOwner,
  isActiveTeamMembership,
  isActiveTeamLeader,
  validateCoLeaderDelegationCategory,
  isActiveCoLeaderDelegation,
  isActiveProject,
  evaluateTeamAccess,
  evaluateProjectAccess,
  evaluateDirectTaskReassignment,
  evaluateRequestApprovalAuthority,
  findTeamById,
  findActiveTeamMembership,
  findActiveCoLeaderDelegation,
  findProjectById,
  findActiveProjectMembership,
  verifyTeamAccess,
  verifyCoLeaderDelegationAccess,
  verifyProjectAccess,
  runReadAuthorization,
  runLockedAuthorization,
};
