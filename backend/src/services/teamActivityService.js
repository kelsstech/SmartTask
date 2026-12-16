const {
  authFail,
  normalizeActorContext,
  runReadAuthorization,
  verifyTeamAccess,
} = require('./authorizationService');
const {
  ACTIVITY_SOURCE_RANKS,
  encodeActivityCursor,
  parseTeamId,
  validateListTeamActivityQuery,
} = require('../validators/teamValidators');

function serializeIsoTimestamp(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function toTimestampDate(value) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function parseJsonSafe(rawValue) {
  if (rawValue === null || rawValue === undefined) {
    return null;
  }
  if (typeof rawValue === 'object') {
    return rawValue;
  }
  if (typeof rawValue !== 'string') {
    return null;
  }
  try {
    const parsed = JSON.parse(rawValue);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function serializeUserIdentity(userId, userMap) {
  if (userId === null || userId === undefined) {
    return null;
  }
  const numericId = Number(userId);
  if (!Number.isSafeInteger(numericId) || numericId <= 0) {
    return null;
  }
  const row = userMap.get(numericId);
  return {
    userId: numericId,
    username: row ? row.username || null : null,
    displayName: row ? row.display_name || null : null,
  };
}

function applyCommonSourceFilters(
  query,
  { timestampCol, idCol, actorCol, sourceRank, filters },
) {
  if (filters.actorUserId !== null) {
    query.where(actorCol, filters.actorUserId);
  }
  if (filters.from !== null) {
    query.where(timestampCol, '>=', filters.from);
  }
  if (filters.to !== null) {
    query.where(timestampCol, '<=', filters.to);
  }
  if (filters.cursor) {
    if (sourceRank < filters.cursor.sourceRank) {
      query.where(timestampCol, '<=', filters.cursor.occurredAt);
    } else if (sourceRank > filters.cursor.sourceRank) {
      query.where(timestampCol, '<', filters.cursor.occurredAt);
    } else {
      query.where(function applySameSourceKeyset() {
        this.where(timestampCol, '<', filters.cursor.occurredAt).orWhere(
          function applyTieBreaker() {
            this.where(timestampCol, '=', filters.cursor.occurredAt).andWhere(
              idCol,
              '<',
              filters.cursor.sourceId,
            );
          },
        );
      });
    }
  }

  return query
    .orderBy(timestampCol, 'desc')
    .orderBy(idCol, 'desc')
    .limit(filters.limit + 1);
}

function isStrictlyAfterCursor(candidate, cursor) {
  if (!cursor) {
    return true;
  }
  if (candidate.occurredAtMs !== cursor.occurredAtMs) {
    return candidate.occurredAtMs < cursor.occurredAtMs;
  }
  if (candidate.sourceRank !== cursor.sourceRank) {
    return candidate.sourceRank < cursor.sourceRank;
  }
  return candidate.sourceId < cursor.sourceId;
}

function compareCandidatesDescending(a, b) {
  if (a.occurredAtMs !== b.occurredAtMs) {
    return b.occurredAtMs - a.occurredAtMs;
  }
  if (a.sourceRank !== b.sourceRank) {
    return b.sourceRank - a.sourceRank;
  }
  return b.sourceId - a.sourceId;
}

function buildTeamMembershipSummary(row, actorIdentity, subjectIdentity) {
  const actorLabel = actorIdentity?.displayName || actorIdentity?.username || 'A team member';
  const subjectLabel =
    subjectIdentity?.displayName || subjectIdentity?.username || 'a team member';

  switch (row.event_type) {
    case 'added':
      if (row.reason === 'team_created') {
        return `${actorLabel} created the team`;
      }
      return `${subjectLabel} joined the team as ${row.new_role || 'team_member'}`;
    case 'rejoined':
      return `${subjectLabel} rejoined the team as ${row.new_role || 'team_member'}`;
    case 'role_changed':
      return `${actorLabel} changed ${subjectLabel}'s team role from ${row.previous_role || 'unknown'} to ${row.new_role || 'unknown'}`;
    case 'removed':
      return `${actorLabel} removed ${subjectLabel} from the team`;
    case 'left':
      return `${subjectLabel} left the team`;
    default:
      return `Team membership event: ${row.event_type}`;
  }
}

function buildDelegationSummary(row, actorIdentity, subjectIdentity) {
  const actorLabel = actorIdentity?.displayName || actorIdentity?.username || 'A team leader';
  const subjectLabel =
    subjectIdentity?.displayName || subjectIdentity?.username || 'a team member';
  return `${actorLabel} ${row.event_type} co-leader delegation (${row.category}) for ${subjectLabel}`;
}

function buildProjectMembershipSummary(row, actorIdentity, subjectIdentity) {
  const actorLabel = actorIdentity?.displayName || actorIdentity?.username || 'A leader';
  const subjectLabel =
    subjectIdentity?.displayName || subjectIdentity?.username || 'a member';
  const projectLabel = row.project_name || `Project #${row.project_id}`;

  switch (row.event_type) {
    case 'added':
      return `${actorLabel} added ${subjectLabel} to ${projectLabel} as ${row.new_role || 'project_member'}`;
    case 'readded':
      return `${actorLabel} re-added ${subjectLabel} to ${projectLabel} as ${row.new_role || 'project_member'}`;
    case 'role_changed':
      return `${actorLabel} changed ${subjectLabel}'s role in ${projectLabel} from ${row.previous_role || 'unknown'} to ${row.new_role || 'unknown'}`;
    case 'removed':
      return `${actorLabel} removed ${subjectLabel} from ${projectLabel}`;
    default:
      return `Project membership event in ${projectLabel}: ${row.event_type}`;
  }
}

function extractTaskAuditMetadata(row, beforeObj, afterObj, userMap) {
  const metadata = {};
  const changedFieldSet = new Set();

  if (row.action_type === 'details_updated') {
    for (const [rawKey, camelKey] of [
      ['title', 'title'],
      ['description', 'description'],
      ['priority', 'priority'],
      ['due_date', 'dueDate'],
    ]) {
      if (
        (beforeObj && Object.prototype.hasOwnProperty.call(beforeObj, rawKey)) ||
        (afterObj && Object.prototype.hasOwnProperty.call(afterObj, rawKey))
      ) {
        changedFieldSet.add(camelKey);
      }
    }
    if (changedFieldSet.size > 0) {
      metadata.changedFields = [...changedFieldSet];
    }
  }

  if (afterObj && typeof afterObj.priority === 'string') {
    metadata.priority = afterObj.priority;
  }
  if (afterObj && typeof afterObj.due_date === 'string') {
    metadata.dueDate = afterObj.due_date;
  }
  if (afterObj && typeof afterObj.workflow_status === 'string') {
    metadata.workflowStatus = afterObj.workflow_status;
  }
  if (beforeObj && typeof beforeObj.workflow_status === 'string') {
    metadata.previousWorkflowStatus = beforeObj.workflow_status;
  }
  if (afterObj && Number.isFinite(Number(afterObj.progress_percent))) {
    metadata.progressPercent = Number(afterObj.progress_percent);
  }
  if (beforeObj && Number.isFinite(Number(beforeObj.progress_percent))) {
    metadata.previousProgressPercent = Number(beforeObj.progress_percent);
  }
  if (afterObj && afterObj.assignee_user_id !== undefined && afterObj.assignee_user_id !== null) {
    metadata.assignee = serializeUserIdentity(afterObj.assignee_user_id, userMap);
  }
  if (beforeObj && beforeObj.assignee_user_id !== undefined && beforeObj.assignee_user_id !== null) {
    metadata.previousAssignee = serializeUserIdentity(beforeObj.assignee_user_id, userMap);
  }
  if (afterObj && typeof afterObj.assignment_reason === 'string') {
    metadata.assignmentReason = afterObj.assignment_reason;
  }
  if (afterObj && typeof afterObj.reason === 'string') {
    metadata.reason = afterObj.reason;
  }
  if (afterObj && typeof afterObj.status === 'string') {
    metadata.requestStatus = afterObj.status;
  }

  return metadata;
}

function buildTaskAuditSummary(row, actorIdentity, taskTitle, metadata) {
  const actorLabel = actorIdentity?.displayName || actorIdentity?.username || 'A team member';
  const taskLabel = taskTitle
    ? `"${taskTitle}"`
    : row.task_id
      ? `Task #${row.task_id}`
      : `Request #${row.task_request_id}`;

  switch (row.action_type) {
    case 'created':
      return `${actorLabel} created task ${taskLabel}`;
    case 'details_updated':
      return `${actorLabel} updated details on task ${taskLabel}`;
    case 'assigned':
      return `${actorLabel} assigned task ${taskLabel}${metadata.assignee?.displayName ? ` to ${metadata.assignee.displayName}` : ''}`;
    case 'reassigned':
    case 'reassigned_on_member_departure':
      return `${actorLabel} reassigned task ${taskLabel}${metadata.assignee?.displayName ? ` to ${metadata.assignee.displayName}` : ''}`;
    case 'progress_updated':
      return `${actorLabel} updated progress on task ${taskLabel} to ${metadata.progressPercent ?? 0}%`;
    case 'completed':
      return `${actorLabel} completed task ${taskLabel}`;
    case 'reopened':
      return `${actorLabel} reopened task ${taskLabel}`;
    case 'archived':
      return `${actorLabel} archived task ${taskLabel}`;
    case 'restored':
      return `${actorLabel} restored task ${taskLabel}`;
    default:
      return `${actorLabel} performed ${row.action_type} on ${taskLabel}`;
  }
}

function collectCandidateUserIds(candidates, userIdSet) {
  for (const item of candidates) {
    const row = item.raw;
    if (row.actor_user_id) {
      userIdSet.add(Number(row.actor_user_id));
    }
    if (row.user_id) {
      userIdSet.add(Number(row.user_id));
    }
    if (item.category === 'task') {
      const beforeObj = item.beforeObj;
      const afterObj = item.afterObj;
      for (const candidateId of [
        beforeObj?.assignee_user_id,
        afterObj?.assignee_user_id,
        beforeObj?.requester_id,
      ]) {
        if (candidateId !== null && candidateId !== undefined) {
          const num = Number(candidateId);
          if (Number.isSafeInteger(num) && num > 0) {
            userIdSet.add(num);
          }
        }
      }
    }
  }
}

function serializeCandidate(item, resolvedTeamId, userMap) {
  const row = item.raw;
  const actor = serializeUserIdentity(row.actor_user_id, userMap);
  const occurredAt = serializeIsoTimestamp(item.occurredAtDate);

  if (item.category === 'team_membership') {
    const targetUser = serializeUserIdentity(row.user_id, userMap);
    return {
      id: `team_membership_event:${item.sourceId}`,
      category: 'team_membership',
      eventType: row.event_type,
      occurredAt,
      actor,
      subject: {
        entityType: 'team_membership',
        entityId: Number(row.team_membership_id),
        userId: targetUser ? targetUser.userId : null,
        username: targetUser ? targetUser.username : null,
        displayName: targetUser ? targetUser.displayName : null,
      },
      scope: {
        scopeType: 'team',
        teamId: resolvedTeamId,
        projectId: null,
        projectName: null,
        taskId: null,
        taskTitle: null,
      },
      summary: buildTeamMembershipSummary(row, actor, targetUser),
      metadata: {
        previousRole: row.previous_role ?? null,
        newRole: row.new_role ?? null,
        previousStatus: row.previous_status ?? null,
        newStatus: row.new_status ?? null,
        reason: row.reason ?? null,
      },
    };
  }

  if (item.category === 'delegation') {
    const targetUser = serializeUserIdentity(row.user_id, userMap);
    return {
      id: `co_leader_delegation_event:${item.sourceId}`,
      category: 'delegation',
      eventType: row.event_type,
      occurredAt,
      actor,
      subject: {
        entityType: 'co_leader_delegation',
        entityId: Number(row.co_leader_delegation_id),
        userId: targetUser ? targetUser.userId : null,
        username: targetUser ? targetUser.username : null,
        displayName: targetUser ? targetUser.displayName : null,
      },
      scope: {
        scopeType: 'team',
        teamId: resolvedTeamId,
        projectId: null,
        projectName: null,
        taskId: null,
        taskTitle: null,
      },
      summary: buildDelegationSummary(row, actor, targetUser),
      metadata: {
        category: row.category,
        delegationId: Number(row.co_leader_delegation_id),
        reason: row.reason ?? null,
      },
    };
  }

  if (item.category === 'project_membership') {
    const targetUser = serializeUserIdentity(row.user_id, userMap);
    return {
      id: `project_membership_event:${item.sourceId}`,
      category: 'project_membership',
      eventType: row.event_type,
      occurredAt,
      actor,
      subject: {
        entityType: 'project_membership',
        entityId: Number(row.project_membership_id),
        userId: targetUser ? targetUser.userId : null,
        username: targetUser ? targetUser.username : null,
        displayName: targetUser ? targetUser.displayName : null,
      },
      scope: {
        scopeType: 'project',
        teamId: resolvedTeamId,
        projectId: Number(row.project_id),
        projectName: row.project_name || null,
        taskId: null,
        taskTitle: null,
      },
      summary: buildProjectMembershipSummary(row, actor, targetUser),
      metadata: {
        previousRole: row.previous_role ?? null,
        newRole: row.new_role ?? null,
        previousStatus: row.previous_status ?? null,
        newStatus: row.new_status ?? null,
        reason: row.reason ?? null,
      },
    };
  }

  const effectiveScopeType = row.task_scope_type || row.request_scope_type || 'team';
  const effectiveProjectId =
    row.task_project_id !== null && row.task_project_id !== undefined
      ? Number(row.task_project_id)
      : row.request_project_id !== null && row.request_project_id !== undefined
        ? Number(row.request_project_id)
        : null;
  const effectiveProjectName = row.task_project_name || row.request_project_name || null;
  const effectiveTaskId =
    row.task_id !== null && row.task_id !== undefined ? Number(row.task_id) : null;
  const effectiveTaskTitle = row.task_title || item.afterObj?.title || null;
  const metadata = extractTaskAuditMetadata(row, item.beforeObj, item.afterObj, userMap);
  const subjectUser = metadata.assignee || null;

  return {
    id: `task_audit_log:${item.sourceId}`,
    category: 'task',
    eventType: row.action_type,
    occurredAt,
    actor,
    subject: {
      entityType: effectiveTaskId !== null ? 'task' : 'task_request',
      entityId:
        effectiveTaskId !== null
          ? effectiveTaskId
          : Number(row.task_request_id),
      userId: subjectUser ? subjectUser.userId : null,
      username: subjectUser ? subjectUser.username : null,
      displayName: subjectUser ? subjectUser.displayName : null,
    },
    scope: {
      scopeType: effectiveScopeType,
      teamId: resolvedTeamId,
      projectId: effectiveScopeType === 'project' ? effectiveProjectId : null,
      projectName: effectiveScopeType === 'project' ? effectiveProjectName : null,
      taskId: effectiveTaskId,
      taskTitle: effectiveTaskTitle,
    },
    summary: buildTaskAuditSummary(row, actor, effectiveTaskTitle, metadata),
    metadata,
  };
}

/**
 * Retrieves the paginated Team Activity Feed for an active team member.
 * - Team Owner & Team Leaders view all team and project activities in the team.
 * - Ordinary `team_member` users view team-wide activities plus project
 *   activities only for projects where they hold active `project_memberships`.
 * - Removed/left members, cross-team outsiders, and `system_admin` are denied (`403 FORBIDDEN`).
 * - Archived teams follow existing read conventions (`409 TEAM_ARCHIVED` for members).
 */
async function listTeamActivity(
  { actorUser, teamId, query = {} },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const teamIdCheck = parseTeamId(teamId);
  if (!teamIdCheck.ok) {
    return teamIdCheck;
  }

  const queryCheck = validateListTeamActivityQuery(query);
  if (!queryCheck.ok) {
    return queryCheck;
  }
  const filters = queryCheck.value;

  return runReadAuthorization(
    async (db) => {
      const auth = await verifyTeamAccess(db, {
        actorUser,
        teamId: teamIdCheck.value,
        concealUnauthorized: false,
        lock: false,
      });
      if (!auth.ok) {
        return auth;
      }

      const resolvedTeamId = auth.authContext.teamId;
      const canViewAllProjects = Boolean(
        auth.authContext.isTeamOwner || auth.authContext.isTeamLeader,
      );

      let allowedProjectIds = [];
      let allowedProjectIdSet = null;
      if (!canViewAllProjects) {
        const pmRows = await db('project_memberships as pm')
          .innerJoin('projects as p', 'p.id', 'pm.project_id')
          .select('pm.project_id')
          .where({
            'pm.team_id': resolvedTeamId,
            'pm.user_id': auth.authContext.userId,
            'pm.status': 'active',
            'p.team_id': resolvedTeamId,
          });
        allowedProjectIds = [...new Set(pmRows.map((r) => Number(r.project_id)))];
        allowedProjectIdSet = new Set(allowedProjectIds);
      }

      if (filters.projectId !== null) {
        const requestedProject = await db('projects')
          .select('id', 'team_id')
          .where({ id: filters.projectId })
          .first();

        if (!requestedProject || Number(requestedProject.team_id) !== resolvedTeamId) {
          return authFail(404, 'PROJECT_NOT_FOUND', 'Project was not found.');
        }

        if (!canViewAllProjects && !allowedProjectIdSet.has(filters.projectId)) {
          return authFail(
            403,
            'FORBIDDEN',
            'Active project membership is required to access this project.',
          );
        }
      }

      const shouldQueryTeamMembership =
        (!filters.category || filters.category === 'team_membership') &&
        filters.projectId === null;
      const shouldQueryDelegation =
        (!filters.category || filters.category === 'delegation') &&
        filters.projectId === null;
      const shouldQueryProjectMembership =
        (!filters.category || filters.category === 'project_membership') &&
        (canViewAllProjects || filters.projectId !== null || allowedProjectIds.length > 0);
      const shouldQueryTask = !filters.category || filters.category === 'task';

      const [
        teamMembershipRows,
        delegationRows,
        projectMembershipRows,
        taskAuditRows,
      ] = await Promise.all([
        shouldQueryTeamMembership
          ? applyCommonSourceFilters(
              db('team_membership_events as tme')
                .select(
                  'tme.id',
                  'tme.team_membership_id',
                  'tme.team_id',
                  'tme.user_id',
                  'tme.event_type',
                  'tme.previous_role',
                  'tme.new_role',
                  'tme.previous_status',
                  'tme.new_status',
                  'tme.actor_user_id',
                  'tme.reason',
                  'tme.created_at',
                )
                .where('tme.team_id', resolvedTeamId),
              {
                timestampCol: 'tme.created_at',
                idCol: 'tme.id',
                actorCol: 'tme.actor_user_id',
                sourceRank: ACTIVITY_SOURCE_RANKS.team_membership,
                filters,
              },
            )
          : [],
        shouldQueryDelegation
          ? applyCommonSourceFilters(
              db('co_leader_delegation_events as cde')
                .select(
                  'cde.id',
                  'cde.co_leader_delegation_id',
                  'cde.team_membership_id',
                  'cde.team_id',
                  'cde.user_id',
                  'cde.category',
                  'cde.event_type',
                  'cde.actor_user_id',
                  'cde.reason',
                  'cde.created_at',
                )
                .where('cde.team_id', resolvedTeamId),
              {
                timestampCol: 'cde.created_at',
                idCol: 'cde.id',
                actorCol: 'cde.actor_user_id',
                sourceRank: ACTIVITY_SOURCE_RANKS.delegation,
                filters,
              },
            )
          : [],
        shouldQueryProjectMembership
          ? (() => {
              const q = db('project_membership_events as pme')
                .leftJoin('projects as p', 'p.id', 'pme.project_id')
                .select(
                  'pme.id',
                  'pme.project_membership_id',
                  'pme.project_id',
                  'pme.team_id',
                  'pme.user_id',
                  'pme.event_type',
                  'pme.previous_role',
                  'pme.new_role',
                  'pme.previous_status',
                  'pme.new_status',
                  'pme.actor_user_id',
                  'pme.reason',
                  'pme.created_at',
                  'p.name as project_name',
                )
                .where('pme.team_id', resolvedTeamId);

              if (filters.projectId !== null) {
                q.where('pme.project_id', filters.projectId);
              } else if (!canViewAllProjects) {
                q.whereIn('pme.project_id', allowedProjectIds);
              }

              return applyCommonSourceFilters(q, {
                timestampCol: 'pme.created_at',
                idCol: 'pme.id',
                actorCol: 'pme.actor_user_id',
                sourceRank: ACTIVITY_SOURCE_RANKS.project_membership,
                filters,
              });
            })()
          : [],
        shouldQueryTask
          ? (() => {
              const q = db('task_audit_logs as tal')
                .leftJoin('tasks as t', 't.id', 'tal.task_id')
                .leftJoin('task_requests as tr', 'tr.id', 'tal.task_request_id')
                .leftJoin('projects as tp', 'tp.id', 't.project_id')
                .leftJoin('projects as trp', 'trp.id', 'tr.project_id')
                .select(
                  'tal.id',
                  'tal.task_id',
                  'tal.task_request_id',
                  'tal.actor_user_id',
                  'tal.action_type',
                  'tal.before_json',
                  'tal.after_json',
                  'tal.created_at',
                  't.scope_type as task_scope_type',
                  't.team_id as task_team_id',
                  't.project_id as task_project_id',
                  't.title as task_title',
                  'tr.scope_type as request_scope_type',
                  'tr.team_id as request_team_id',
                  'tr.project_id as request_project_id',
                  'tp.name as task_project_name',
                  'trp.name as request_project_name',
                )
                .where(function scopeToTeam() {
                  this.where('t.team_id', resolvedTeamId).orWhere(function viaReq() {
                    this.whereNull('tal.task_id').andWhere('tr.team_id', resolvedTeamId);
                  });
                });

              if (filters.projectId !== null) {
                q.where(function filterProjectScope() {
                  this.where(function byTaskProject() {
                    this.where('t.scope_type', 'project').andWhere(
                      't.project_id',
                      filters.projectId,
                    );
                  }).orWhere(function byRequestProject() {
                    this.whereNull('tal.task_id')
                      .andWhere('tr.scope_type', 'project')
                      .andWhere('tr.project_id', filters.projectId);
                  });
                });
              } else if (!canViewAllProjects) {
                q.where(function filterMemberVisibility() {
                  this.where('t.scope_type', 'team').orWhere(function reqTeamScope() {
                    this.whereNull('tal.task_id').andWhere('tr.scope_type', 'team');
                  });
                  if (allowedProjectIds.length > 0) {
                    this.orWhere(function taskAllowedProjects() {
                      this.where('t.scope_type', 'project').whereIn(
                        't.project_id',
                        allowedProjectIds,
                      );
                    }).orWhere(function reqAllowedProjects() {
                      this.whereNull('tal.task_id')
                        .andWhere('tr.scope_type', 'project')
                        .whereIn('tr.project_id', allowedProjectIds);
                    });
                  }
                });
              }

              return applyCommonSourceFilters(q, {
                timestampCol: 'tal.created_at',
                idCol: 'tal.id',
                actorCol: 'tal.actor_user_id',
                sourceRank: ACTIVITY_SOURCE_RANKS.task,
                filters,
              });
            })()
          : [],
      ]);

      const candidates = [];

      const pushCandidates = (rows, category, sourceRank, extraBuilder = null) => {
        for (const row of rows) {
          const occurredAtDate = toTimestampDate(row.created_at);
          if (!occurredAtDate) {
            continue;
          }
          const candidate = {
            category,
            sourceRank,
            sourceId: Number(row.id),
            occurredAtDate,
            occurredAtMs: occurredAtDate.getTime(),
            raw: row,
            ...(extraBuilder ? extraBuilder(row) : {}),
          };
          if (isStrictlyAfterCursor(candidate, filters.cursor)) {
            candidates.push(candidate);
          }
        }
      };

      pushCandidates(
        teamMembershipRows,
        'team_membership',
        ACTIVITY_SOURCE_RANKS.team_membership,
      );
      pushCandidates(
        delegationRows,
        'delegation',
        ACTIVITY_SOURCE_RANKS.delegation,
      );
      pushCandidates(
        projectMembershipRows,
        'project_membership',
        ACTIVITY_SOURCE_RANKS.project_membership,
      );
      pushCandidates(taskAuditRows, 'task', ACTIVITY_SOURCE_RANKS.task, (row) => ({
        beforeObj: parseJsonSafe(row.before_json),
        afterObj: parseJsonSafe(row.after_json),
      }));

      candidates.sort(compareCandidatesDescending);

      const hasMore = candidates.length > filters.limit;
      const pageItems = candidates.slice(0, filters.limit);

      const userIdSet = new Set();
      collectCandidateUserIds(pageItems, userIdSet);

      const userIds = [...userIdSet];
      const userRows =
        userIds.length > 0
          ? await db('users')
              .select('id', 'username', 'display_name')
              .whereIn('id', userIds)
          : [];
      const userMap = new Map(userRows.map((u) => [Number(u.id), u]));

      const activities = pageItems.map((item) =>
        serializeCandidate(item, resolvedTeamId, userMap),
      );

      const lastItem = pageItems[pageItems.length - 1] || null;
      const nextCursor =
        hasMore && lastItem
          ? encodeActivityCursor({
              occurredAt: lastItem.occurredAtDate,
              sourceRank: lastItem.sourceRank,
              sourceId: lastItem.sourceId,
            })
          : null;

      return {
        ok: true,
        status: 200,
        teamId: resolvedTeamId,
        activities,
        pagination: {
          limit: filters.limit,
          hasMore,
          nextCursor,
        },
      };
    },
    { dbOverride },
  );
}

module.exports = {
  listTeamActivity,
};
