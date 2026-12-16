const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const migration006 = require('../src/database/migrations/006_create_requests_approvals_and_audit');

const MIGRATION_006_PATH = path.resolve(
  __dirname,
  '../src/database/migrations/006_create_requests_approvals_and_audit.js',
);

const ALLOWED_REQUEST_TYPES = new Set([
  'task_creation',
  'deadline_priority_change',
  'task_deletion',
  'task_reassignment',
]);
const ALLOWED_SCOPES = new Set(['team', 'project']);
const ALLOWED_STATUSES = new Set(['pending', 'approved', 'rejected', 'cancelled']);
const ALLOWED_AUTHORITIES = new Set([
  'team_leader',
  'co_leader_delegation',
  'project_leader',
]);
const ALLOWED_DECISIONS = new Set(['approved', 'rejected']);

function createMockKnexCollector() {
  const statements = [];
  const knex = {
    schema: {
      async raw(sql) {
        statements.push(sql.trim());
      },
    },
  };
  return { knex, statements };
}

/**
 * In-memory relational model enforcing the exact Schema, FK, Unique, and CHECK
 * invariants declared across Migrations 001-006 without connecting to MySQL.
 */
function createSchemaInvariantHarness({
  users = [],
  teams = [],
  projects = [],
  tasks = [],
} = {}) {
  const state = {
    users: new Map(users.map((u) => [u.id, { ...u }])),
    teams: new Map(teams.map((t) => [t.id, { ...t }])),
    projects: new Map(projects.map((p) => [p.id, { ...p }])),
    tasks: new Map(tasks.map((t) => [t.id, { ...t }])),
    task_requests: [],
    approval_decisions: [],
    task_audit_logs: [],
    nextIds: {
      task_requests: 1,
      approval_decisions: 1,
      task_audit_logs: 1,
    },
  };

  function insertTaskRequest(input) {
    const row = {
      id: input.id ?? state.nextIds.task_requests++,
      request_type: input.request_type,
      scope_type: input.scope_type,
      team_id: input.team_id,
      project_id: input.project_id ?? null,
      task_id: input.task_id ?? null,
      resulting_task_id: input.resulting_task_id ?? null,
      requester_id: input.requester_id,
      status: input.status ?? 'pending',
      payload_json: input.payload_json ?? {},
      requester_reason: input.requester_reason,
      created_at: input.created_at ?? '2026-12-14T00:00:00.000Z',
      resolved_at: input.resolved_at ?? null,
    };

    if (!ALLOWED_REQUEST_TYPES.has(row.request_type)) {
      throw new Error(`Invalid enum value for request_type: ${row.request_type}`);
    }
    if (!ALLOWED_SCOPES.has(row.scope_type)) {
      throw new Error(`Invalid enum value for scope_type: ${row.scope_type}`);
    }
    if (!ALLOWED_STATUSES.has(row.status)) {
      throw new Error(`Invalid enum value for status: ${row.status}`);
    }

    // chk_tr_scope_project_consistency
    const scopeOk =
      (row.scope_type === 'team' && row.project_id === null) ||
      (row.scope_type === 'project' && row.project_id !== null);
    if (!scopeOk) {
      throw new Error('CHECK constraint chk_tr_scope_project_consistency violated.');
    }

    // chk_tr_type_target_task
    const targetOk =
      (row.request_type === 'task_creation' && row.task_id === null) ||
      (row.request_type !== 'task_creation' &&
        row.task_id !== null &&
        row.resulting_task_id === null);
    if (!targetOk) {
      throw new Error('CHECK constraint chk_tr_type_target_task violated.');
    }

    // chk_tr_resulting_task_approved_creation
    const resultingOk =
      row.resulting_task_id === null ||
      (row.request_type === 'task_creation' && row.status === 'approved');
    if (!resultingOk) {
      throw new Error(
        'CHECK constraint chk_tr_resulting_task_approved_creation violated.',
      );
    }

    // chk_tr_requester_reason_valid
    if (typeof row.requester_reason !== 'string') {
      throw new Error('requester_reason must be NOT NULL string.');
    }
    const trimmedLen = row.requester_reason.trim().length;
    if (trimmedLen < 1 || trimmedLen > 1000) {
      throw new Error('CHECK constraint chk_tr_requester_reason_valid violated.');
    }

    // fk_tr_team
    if (!state.teams.has(row.team_id)) {
      throw new Error('Foreign key constraint fails: fk_tr_team');
    }

    // fk_tr_project_team
    if (row.project_id !== null) {
      const proj = state.projects.get(row.project_id);
      if (!proj || proj.team_id !== row.team_id) {
        throw new Error('Foreign key constraint fails: fk_tr_project_team');
      }
    }

    // fk_tr_task: single-column FK enforces referenced tasks(id) existence only.
    // Cross-team, cross-project, and Solo-task target isolation is reserved for
    // future collaborative task-request service transactions.
    if (row.task_id !== null && !state.tasks.has(row.task_id)) {
      throw new Error('Foreign key constraint fails: fk_tr_task');
    }

    // fk_tr_resulting_task + uq_task_requests_resulting_task
    if (row.resulting_task_id !== null) {
      if (!state.tasks.has(row.resulting_task_id)) {
        throw new Error('Foreign key constraint fails: fk_tr_resulting_task');
      }
      const duplicateResulting = state.task_requests.some(
        (existing) => existing.resulting_task_id === row.resulting_task_id,
      );
      if (duplicateResulting) {
        throw new Error(
          'Duplicate entry for key uq_task_requests_resulting_task',
        );
      }
    }

    // fk_tr_requester
    if (!state.users.has(row.requester_id)) {
      throw new Error('Foreign key constraint fails: fk_tr_requester');
    }

    state.task_requests.push(row);
    return row;
  }

  function linkTaskSourceRequest(taskId, sourceRequestId) {
    const task = state.tasks.get(taskId);
    if (!task) {
      throw new Error('Task not found.');
    }
    if (sourceRequestId !== null) {
      const reqExists = state.task_requests.some((r) => r.id === sourceRequestId);
      if (!reqExists) {
        throw new Error('Foreign key constraint fails: fk_tasks_source_request');
      }
    }
    task.source_request_id = sourceRequestId;
    return task;
  }

  function insertApprovalDecision(input) {
    const row = {
      id: input.id ?? state.nextIds.approval_decisions++,
      task_request_id: input.task_request_id,
      decided_by: input.decided_by,
      authority_source: input.authority_source,
      decision: input.decision,
      decision_notes: input.decision_notes ?? null,
      decided_at: input.decided_at ?? '2026-12-14T00:05:00.000Z',
    };

    if (!ALLOWED_AUTHORITIES.has(row.authority_source)) {
      throw new Error(
        `Invalid enum value for authority_source: ${row.authority_source}`,
      );
    }
    if (!ALLOWED_DECISIONS.has(row.decision)) {
      throw new Error(`Invalid enum value for decision: ${row.decision}`);
    }

    // fk_approval_decisions_request
    const reqExists = state.task_requests.some((r) => r.id === row.task_request_id);
    if (!reqExists) {
      throw new Error(
        'Foreign key constraint fails: fk_approval_decisions_request',
      );
    }

    // uq_approval_task_request
    const duplicate = state.approval_decisions.some(
      (existing) => existing.task_request_id === row.task_request_id,
    );
    if (duplicate) {
      throw new Error('Duplicate entry for key uq_approval_task_request');
    }

    // fk_approval_decisions_actor
    if (!state.users.has(row.decided_by)) {
      throw new Error('Foreign key constraint fails: fk_approval_decisions_actor');
    }

    state.approval_decisions.push(row);
    return row;
  }

  function insertAuditLog(input) {
    const row = {
      id: input.id ?? state.nextIds.task_audit_logs++,
      task_id: input.task_id ?? null,
      task_request_id: input.task_request_id ?? null,
      actor_user_id: input.actor_user_id,
      action_type: input.action_type,
      before_json: input.before_json ?? null,
      after_json: input.after_json ?? null,
      created_at: input.created_at ?? '2026-12-14T00:05:00.000Z',
    };

    // chk_task_audit_target_present
    if (row.task_id === null && row.task_request_id === null) {
      throw new Error(
        'CHECK constraint chk_task_audit_target_present violated.',
      );
    }

    if (row.task_id !== null && !state.tasks.has(row.task_id)) {
      throw new Error('Foreign key constraint fails: fk_task_audit_task');
    }

    if (
      row.task_request_id !== null &&
      !state.task_requests.some((r) => r.id === row.task_request_id)
    ) {
      throw new Error('Foreign key constraint fails: fk_task_audit_request');
    }

    if (!state.users.has(row.actor_user_id)) {
      throw new Error('Foreign key constraint fails: fk_task_audit_actor');
    }

    if (!row.action_type || typeof row.action_type !== 'string') {
      throw new Error('action_type must be NOT NULL string.');
    }

    state.task_audit_logs.push(row);
    return row;
  }

  function deleteTaskRequestUnsafeAttempt(requestId) {
    if (
      Array.from(state.tasks.values()).some(
        (t) => t.source_request_id === requestId,
      )
    ) {
      throw new Error('RESTRICT: fk_tasks_source_request');
    }
    if (state.approval_decisions.some((d) => d.task_request_id === requestId)) {
      throw new Error('RESTRICT: fk_approval_decisions_request');
    }
    if (state.task_audit_logs.some((a) => a.task_request_id === requestId)) {
      throw new Error('RESTRICT: fk_task_audit_request');
    }
    state.task_requests = state.task_requests.filter((r) => r.id !== requestId);
  }

  return {
    state,
    insertTaskRequest,
    linkTaskSourceRequest,
    insertApprovalDecision,
    insertAuditLog,
    deleteTaskRequestUnsafeAttempt,
  };
}

test('Migration 006 emits canonical DDL in exact forward creation and reverse rollback order', async () => {
  const { knex: upKnex, statements: upSql } = createMockKnexCollector();
  await migration006.up(upKnex);

  assert.equal(upSql.length, 4);
  assert.match(upSql[0], /^CREATE TABLE task_requests\b/i);
  assert.match(
    upSql[1],
    /^ALTER TABLE tasks\s+ADD CONSTRAINT fk_tasks_source_request FOREIGN KEY \(source_request_id\)\s+REFERENCES task_requests \(id\) ON DELETE RESTRICT$/i,
  );
  assert.match(upSql[2], /^CREATE TABLE approval_decisions\b/i);
  assert.match(upSql[3], /^CREATE TABLE task_audit_logs\b/i);

  const { knex: downKnex, statements: downSql } = createMockKnexCollector();
  await migration006.down(downKnex);

  assert.deepEqual(downSql, [
    'DROP TABLE IF EXISTS task_audit_logs',
    'DROP TABLE IF EXISTS approval_decisions',
    'ALTER TABLE tasks DROP FOREIGN KEY fk_tasks_source_request',
    'DROP TABLE IF EXISTS task_requests',
  ]);
});

test('Migration 006 adheres to Foundation Plan v2.5 enum, MySQL 8.0.46 Error 3823, and charset conventions', () => {
  const ddl = fs.readFileSync(MIGRATION_006_PATH, 'utf8');

  // Engine & charset conventions matching 001-005
  assert.equal(
    (ddl.match(/ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci/g) || [])
      .length,
    3,
  );

  // Canonical request_type values (no task_edit / task_details_change)
  assert.match(
    ddl,
    /request_type ENUM\('task_creation', 'deadline_priority_change', 'task_deletion', 'task_reassignment'\) NOT NULL/,
  );
  assert.equal(/\btask_edit\b/.test(ddl), false);
  assert.equal(/\btask_details_change\b/.test(ddl), false);

  // Scope enum excludes solo
  assert.match(ddl, /scope_type ENUM\('team', 'project'\) NOT NULL/);

  // MySQL 8.0.46 Error 3823 compliance: FKs involving CHECK columns omit ON DELETE/ON UPDATE
  assert.match(
    ddl,
    /CONSTRAINT fk_tr_project_team FOREIGN KEY \(project_id, team_id\)\s+REFERENCES projects \(id, team_id\),/,
  );
  assert.match(
    ddl,
    /CONSTRAINT fk_tr_task FOREIGN KEY \(task_id\)\s+REFERENCES tasks \(id\),/,
  );
  assert.match(
    ddl,
    /CONSTRAINT fk_tr_resulting_task FOREIGN KEY \(resulting_task_id\)\s+REFERENCES tasks \(id\),/,
  );
  assert.match(
    ddl,
    /CONSTRAINT fk_task_audit_task FOREIGN KEY \(task_id\)\s+REFERENCES tasks \(id\),/,
  );
  assert.match(
    ddl,
    /CONSTRAINT fk_task_audit_request FOREIGN KEY \(task_request_id\)\s+REFERENCES task_requests \(id\),/,
  );

  // Required indexes
  assert.match(ddl, /INDEX idx_task_requests_scope_status \(team_id, project_id, status, created_at\)/);
  assert.match(ddl, /INDEX idx_task_requests_requester \(requester_id, status\)/);
  assert.match(ddl, /INDEX idx_task_requests_task_type_status \(task_id, request_type, status\)/);
  assert.match(ddl, /INDEX idx_approval_decisions_actor \(decided_by, decided_at\)/);
  assert.match(ddl, /INDEX idx_task_audit_task_time \(task_id, created_at\)/);
  assert.match(ddl, /INDEX idx_task_audit_request_time \(task_request_id, created_at\)/);
  assert.match(ddl, /INDEX idx_task_audit_actor_time \(actor_user_id, created_at\)/);
});

test('task_requests validates request types, team/project scope consistency, and nullable target task for task_creation', () => {
  const harness = createSchemaInvariantHarness({
    users: [{ id: 1 }, { id: 2 }],
    teams: [{ id: 10 }, { id: 20 }],
    projects: [
      { id: 100, team_id: 10 },
      { id: 200, team_id: 20 },
    ],
    tasks: [
      { id: 500, scope_type: 'team', team_id: 10, project_id: null, source_request_id: null },
      { id: 501, scope_type: 'project', team_id: 10, project_id: 100, source_request_id: null },
    ],
  });

  // Valid team-scoped task_creation with task_id = null
  const teamCreateReq = harness.insertTaskRequest({
    request_type: 'task_creation',
    scope_type: 'team',
    team_id: 10,
    project_id: null,
    task_id: null,
    requester_id: 1,
    payload_json: { title: 'Prepare deployment checklist', assignee_user_id: 2 },
    requester_reason: 'Need a shared team rollout checklist.',
  });
  assert.equal(teamCreateReq.task_id, null);
  assert.equal(teamCreateReq.status, 'pending');

  // Valid project-scoped task_creation with task_id = null
  const projCreateReq = harness.insertTaskRequest({
    request_type: 'task_creation',
    scope_type: 'project',
    team_id: 10,
    project_id: 100,
    task_id: null,
    requester_id: 1,
    payload_json: { title: 'Add integration specs' },
    requester_reason: 'Milestone verification deliverable.',
  });
  assert.equal(projCreateReq.project_id, 100);

  // Reject team scope with non-null project_id (chk_tr_scope_project_consistency)
  assert.throws(
    () =>
      harness.insertTaskRequest({
        request_type: 'task_creation',
        scope_type: 'team',
        team_id: 10,
        project_id: 100,
        task_id: null,
        requester_id: 1,
        requester_reason: 'Invalid combination',
      }),
    /chk_tr_scope_project_consistency/,
  );

  // Reject project scope with null project_id
  assert.throws(
    () =>
      harness.insertTaskRequest({
        request_type: 'task_creation',
        scope_type: 'project',
        team_id: 10,
        project_id: null,
        task_id: null,
        requester_id: 1,
        requester_reason: 'Missing project ID',
      }),
    /chk_tr_scope_project_consistency/,
  );

  // Reject task_creation supplying task_id (chk_tr_type_target_task)
  assert.throws(
    () =>
      harness.insertTaskRequest({
        request_type: 'task_creation',
        scope_type: 'team',
        team_id: 10,
        project_id: null,
        task_id: 500,
        requester_id: 1,
        requester_reason: 'Cannot reference existing task for creation',
      }),
    /chk_tr_type_target_task/,
  );

  // Reject non-creation request missing target task_id
  for (const requestType of [
    'deadline_priority_change',
    'task_deletion',
    'task_reassignment',
  ]) {
    assert.throws(
      () =>
        harness.insertTaskRequest({
          request_type: requestType,
          scope_type: 'project',
          team_id: 10,
          project_id: 100,
          task_id: null,
          requester_id: 1,
          requester_reason: 'Target task required',
        }),
      /chk_tr_type_target_task/,
    );
  }

  // Reject resulting_task_id unless request_type = 'task_creation' and status = 'approved'
  assert.throws(
    () =>
      harness.insertTaskRequest({
        request_type: 'task_creation',
        scope_type: 'team',
        team_id: 10,
        project_id: null,
        task_id: null,
        resulting_task_id: 500,
        status: 'pending',
        requester_id: 1,
        requester_reason: 'Cannot bind resulting task while pending',
      }),
    /chk_tr_resulting_task_approved_creation/,
  );

  // Reject whitespace-only requester_reason (chk_tr_requester_reason_valid)
  assert.throws(
    () =>
      harness.insertTaskRequest({
        request_type: 'task_deletion',
        scope_type: 'team',
        team_id: 10,
        project_id: null,
        task_id: 500,
        requester_id: 1,
        requester_reason: '   \t\n ',
      }),
    /chk_tr_requester_reason_valid/,
  );

  // Reject unapproved request type such as task_details_change
  assert.throws(
    () =>
      harness.insertTaskRequest({
        request_type: 'task_details_change',
        scope_type: 'team',
        team_id: 10,
        project_id: null,
        task_id: 500,
        requester_id: 1,
        requester_reason: 'Not part of canonical enum',
      }),
    /Invalid enum value for request_type/,
  );
});

test('task_requests enforces valid FK references and composite cross-team project constraints', () => {
  const harness = createSchemaInvariantHarness({
    users: [{ id: 1 }],
    teams: [{ id: 10 }, { id: 20 }],
    projects: [
      { id: 100, team_id: 10 },
      { id: 200, team_id: 20 },
    ],
    tasks: [
      { id: 500, scope_type: 'team', team_id: 10, project_id: null },
      { id: 501, scope_type: 'project', team_id: 10, project_id: 100 },
      { id: 601, scope_type: 'project', team_id: 20, project_id: 200 },
    ],
  });

  // Valid task and project-team references
  const validProjectChange = harness.insertTaskRequest({
    request_type: 'deadline_priority_change',
    scope_type: 'project',
    team_id: 10,
    project_id: 100,
    task_id: 501,
    requester_id: 1,
    payload_json: { due_date: '2026-12-30' },
    requester_reason: 'Extended integration window.',
  });
  assert.equal(validProjectChange.task_id, 501);

  const validTeamDeletion = harness.insertTaskRequest({
    request_type: 'task_deletion',
    scope_type: 'team',
    team_id: 10,
    project_id: null,
    task_id: 500,
    requester_id: 1,
    requester_reason: 'Duplicate checklist task.',
  });
  assert.equal(validTeamDeletion.task_id, 500);

  // DB composite FK rejection: project 200 belongs to team 20, not team 10 (fk_tr_project_team)
  assert.throws(
    () =>
      harness.insertTaskRequest({
        request_type: 'task_reassignment',
        scope_type: 'project',
        team_id: 10,
        project_id: 200,
        task_id: 601,
        requester_id: 1,
        requester_reason: 'Cross-team project reference rejected by fk_tr_project_team.',
      }),
    /fk_tr_project_team/,
  );

  // DB FK rejection: unknown task_id (fk_tr_task guarantees task existence only)
  assert.throws(
    () =>
      harness.insertTaskRequest({
        request_type: 'task_deletion',
        scope_type: 'team',
        team_id: 10,
        project_id: null,
        task_id: 999999,
        requester_id: 1,
        requester_reason: 'Non-existent task.',
      }),
    /fk_tr_task/,
  );

  // DB FK rejection: unknown resulting_task_id (fk_tr_resulting_task)
  assert.throws(
    () =>
      harness.insertTaskRequest({
        request_type: 'task_creation',
        scope_type: 'team',
        team_id: 10,
        project_id: null,
        task_id: null,
        resulting_task_id: 999999,
        status: 'approved',
        requester_id: 1,
        requester_reason: 'Non-existent resulting task.',
      }),
    /fk_tr_resulting_task/,
  );
});

test('approval_decisions enforces 1:1 request decision uniqueness and prevents duplicate or contradictory decisions', () => {
  const harness = createSchemaInvariantHarness({
    users: [{ id: 1 }, { id: 2 }, { id: 3 }],
    teams: [{ id: 10 }],
    projects: [{ id: 100, team_id: 10 }],
    tasks: [{ id: 501, scope_type: 'project', team_id: 10, project_id: 100 }],
  });

  const req = harness.insertTaskRequest({
    request_type: 'task_reassignment',
    scope_type: 'project',
    team_id: 10,
    project_id: 100,
    task_id: 501,
    requester_id: 1,
    payload_json: { target_assignee_id: 3 },
    requester_reason: 'Rebalance sprint workload.',
  });

  const decision = harness.insertApprovalDecision({
    task_request_id: req.id,
    decided_by: 2,
    authority_source: 'project_leader',
    decision: 'approved',
    decision_notes: 'Approved by Project Leader per workload plan.',
  });
  assert.equal(decision.decision, 'approved');
  assert.equal(decision.authority_source, 'project_leader');

  // Second contradictory or duplicate decision on same request must fail uq_approval_task_request
  assert.throws(
    () =>
      harness.insertApprovalDecision({
        task_request_id: req.id,
        decided_by: 3,
        authority_source: 'team_leader',
        decision: 'rejected',
        decision_notes: 'Contradictory override attempt.',
      }),
    /uq_approval_task_request/,
  );

  // Unknown request FK must fail
  assert.throws(
    () =>
      harness.insertApprovalDecision({
        task_request_id: 9999,
        decided_by: 2,
        authority_source: 'team_leader',
        decision: 'approved',
      }),
    /fk_approval_decisions_request/,
  );
});

test('task_audit_logs supports task-only, request-only, and dual records while rejecting missing targets and unknown FKs', () => {
  const harness = createSchemaInvariantHarness({
    users: [{ id: 1 }, { id: 2 }],
    teams: [{ id: 10 }],
    projects: [],
    tasks: [{ id: 500, scope_type: 'team', team_id: 10, project_id: null }],
  });

  const req = harness.insertTaskRequest({
    request_type: 'task_creation',
    scope_type: 'team',
    team_id: 10,
    project_id: null,
    task_id: null,
    requester_id: 1,
    requester_reason: 'Audit verification test',
  });

  // Request-only audit entry (e.g., creation request submitted or rejected before task exists)
  const requestOnlyAudit = harness.insertAuditLog({
    task_id: null,
    task_request_id: req.id,
    actor_user_id: 1,
    action_type: 'request_submitted',
    before_json: null,
    after_json: { scope_type: 'team', status: 'pending' },
  });
  assert.equal(requestOnlyAudit.task_id, null);
  assert.equal(requestOnlyAudit.task_request_id, req.id);

  // Task-only audit entry (e.g., direct Team Leader action or Solo audit event)
  const taskOnlyAudit = harness.insertAuditLog({
    task_id: 500,
    task_request_id: null,
    actor_user_id: 2,
    action_type: 'progress_updated',
    before_json: { progress_percent: 0 },
    after_json: { progress_percent: 45 },
  });
  assert.equal(taskOnlyAudit.task_id, 500);

  // Dual task + request audit entry (e.g., archival cancels pending request)
  const dualAudit = harness.insertAuditLog({
    task_id: 500,
    task_request_id: req.id,
    actor_user_id: 2,
    action_type: 'request_cancelled_task_archived',
    before_json: { status: 'pending' },
    after_json: { status: 'cancelled' },
  });
  assert.equal(dualAudit.action_type, 'request_cancelled_task_archived');

  // Reject both task_id and task_request_id NULL (chk_task_audit_target_present)
  assert.throws(
    () =>
      harness.insertAuditLog({
        task_id: null,
        task_request_id: null,
        actor_user_id: 1,
        action_type: 'invalid_orphan_event',
      }),
    /chk_task_audit_target_present/,
  );

  // Reject invalid actor FK
  assert.throws(
    () =>
      harness.insertAuditLog({
        task_id: 500,
        task_request_id: null,
        actor_user_id: 9999,
        action_type: 'progress_updated',
      }),
    /fk_task_audit_actor/,
  );
});

test('existing Solo tasks remain compatible with NULL source_request_id while collaborative tasks enforce fk_tasks_source_request', () => {
  const harness = createSchemaInvariantHarness({
    users: [{ id: 1 }, { id: 2 }],
    teams: [{ id: 10 }],
    projects: [],
    tasks: [
      {
        id: 101,
        scope_type: 'solo',
        solo_workspace_id: 5,
        team_id: null,
        project_id: null,
        source_request_id: null,
      },
      {
        id: 202,
        scope_type: 'team',
        solo_workspace_id: null,
        team_id: 10,
        project_id: null,
        source_request_id: null,
      },
    ],
  });

  // Existing Solo row keeps source_request_id = null without violating fk_tasks_source_request
  const soloTask = harness.linkTaskSourceRequest(101, null);
  assert.equal(soloTask.scope_type, 'solo');
  assert.equal(soloTask.source_request_id, null);

  // Approved creation request can link to newly created collaborative task
  const req = harness.insertTaskRequest({
    request_type: 'task_creation',
    scope_type: 'team',
    team_id: 10,
    project_id: null,
    task_id: null,
    resulting_task_id: 202,
    status: 'approved',
    requester_id: 2,
    requester_reason: 'Create onboarding checklist task',
  });
  const teamTask = harness.linkTaskSourceRequest(202, req.id);
  assert.equal(teamTask.source_request_id, req.id);

  // Reject linking non-existent source_request_id
  assert.throws(
    () => harness.linkTaskSourceRequest(202, 999999),
    /fk_tasks_source_request/,
  );

  // Deleting a referenced task_requests row must fail RESTRICT unless dependents are absent
  assert.throws(
    () => harness.deleteTaskRequestUnsafeAttempt(req.id),
    /RESTRICT: fk_tasks_source_request/,
  );
});
