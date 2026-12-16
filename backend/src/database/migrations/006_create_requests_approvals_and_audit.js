/**
 * Canonical Migration 006 — Task Requests, Approval Decisions, Deferred Source
 * Request Foreign Key, and Task Audit Logs
 *
 * Implements Foundation Plan v2.5 Group E (`task_requests`, `approval_decisions`,
 * `task_audit_logs`) plus the deferred `tasks.source_request_id` FK
 * (`fk_tasks_source_request`), shifted cleanly to slot 006 after
 * `005_create_tasks_assignments_dependencies_and_events.js`.
 * Target Engine: MySQL 8.0.46 (InnoDB, utf8mb4, utf8mb4_unicode_ci, UTC DATETIME(3)).
 *
 * Key Invariants:
 * - Canonical `request_type` values: `task_creation`, `deadline_priority_change`,
 *   `task_deletion`, and `task_reassignment` (per Foundation Plan v2.5).
 * - `task_creation` requests keep `task_id IS NULL` and store the created task
 *   in `resulting_task_id` only when `status = 'approved'`.
 * - Composite FK `fk_tr_project_team (project_id, team_id) -> projects(id, team_id)`
 *   prevents cross-team project references.
 * - `fk_tasks_source_request` on `tasks(source_request_id)` preserves existing
 *   Solo tasks (`source_request_id IS NULL`) while enforcing valid `task_requests(id)`
 *   references when present.
 * - `approval_decisions` enforces 1:1 final decision uniqueness per request via
 *   `uq_approval_task_request`; `approval_decisions` and `task_audit_logs` are
 *   strictly append-only in application logic (`UPDATE`/`DELETE` forbidden).
 * - MySQL 8.0.46 Error 3823 compliance: FKs whose child columns participate in
 *   `CHECK` constraints (`fk_tr_project_team`, `fk_tr_task`, `fk_tr_resulting_task`,
 *   `fk_task_audit_task`, `fk_task_audit_request`) omit explicit `ON DELETE` /
 *   `ON UPDATE` clauses and default to InnoDB `NO ACTION` / `RESTRICT`.
 */

exports.up = async function up(knex) {
  await knex.schema.raw(`
    CREATE TABLE task_requests (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      request_type ENUM('task_creation', 'deadline_priority_change', 'task_deletion', 'task_reassignment') NOT NULL,
      scope_type ENUM('team', 'project') NOT NULL,
      team_id BIGINT UNSIGNED NOT NULL,
      project_id BIGINT UNSIGNED NULL,
      task_id BIGINT UNSIGNED NULL,
      resulting_task_id BIGINT UNSIGNED NULL,
      requester_id BIGINT UNSIGNED NOT NULL,
      status ENUM('pending', 'approved', 'rejected', 'cancelled') NOT NULL DEFAULT 'pending',
      payload_json JSON NOT NULL,
      requester_reason TEXT NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      resolved_at DATETIME(3) NULL,
      CONSTRAINT pk_task_requests PRIMARY KEY (id),
      CONSTRAINT uq_task_requests_resulting_task UNIQUE (resulting_task_id),
      CONSTRAINT chk_tr_scope_project_consistency CHECK (
        (scope_type = 'team' AND project_id IS NULL)
        OR (scope_type = 'project' AND project_id IS NOT NULL)
      ),
      CONSTRAINT chk_tr_type_target_task CHECK (
        (request_type = 'task_creation' AND task_id IS NULL)
        OR (
          request_type IN ('deadline_priority_change', 'task_deletion', 'task_reassignment')
          AND task_id IS NOT NULL
          AND resulting_task_id IS NULL
        )
      ),
      CONSTRAINT chk_tr_resulting_task_approved_creation CHECK (
        resulting_task_id IS NULL
        OR (request_type = 'task_creation' AND status = 'approved')
      ),
      CONSTRAINT chk_tr_requester_reason_valid CHECK (
        CHAR_LENGTH(TRIM(requester_reason)) BETWEEN 1 AND 1000
      ),
      CONSTRAINT fk_tr_team FOREIGN KEY (team_id)
        REFERENCES teams (id) ON DELETE RESTRICT,
      CONSTRAINT fk_tr_project_team FOREIGN KEY (project_id, team_id)
        REFERENCES projects (id, team_id),
      CONSTRAINT fk_tr_task FOREIGN KEY (task_id)
        REFERENCES tasks (id),
      CONSTRAINT fk_tr_resulting_task FOREIGN KEY (resulting_task_id)
        REFERENCES tasks (id),
      CONSTRAINT fk_tr_requester FOREIGN KEY (requester_id)
        REFERENCES users (id) ON DELETE RESTRICT,
      INDEX idx_task_requests_scope_status (team_id, project_id, status, created_at),
      INDEX idx_task_requests_requester (requester_id, status),
      INDEX idx_task_requests_task_type_status (task_id, request_type, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await knex.schema.raw(`
    ALTER TABLE tasks
      ADD CONSTRAINT fk_tasks_source_request FOREIGN KEY (source_request_id)
        REFERENCES task_requests (id) ON DELETE RESTRICT
  `);

  await knex.schema.raw(`
    CREATE TABLE approval_decisions (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      task_request_id BIGINT UNSIGNED NOT NULL,
      decided_by BIGINT UNSIGNED NOT NULL,
      authority_source ENUM('team_leader', 'co_leader_delegation', 'project_leader') NOT NULL,
      decision ENUM('approved', 'rejected') NOT NULL,
      decision_notes TEXT NULL,
      decided_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      CONSTRAINT pk_approval_decisions PRIMARY KEY (id),
      CONSTRAINT uq_approval_task_request UNIQUE (task_request_id),
      CONSTRAINT fk_approval_decisions_request FOREIGN KEY (task_request_id)
        REFERENCES task_requests (id) ON DELETE RESTRICT,
      CONSTRAINT fk_approval_decisions_actor FOREIGN KEY (decided_by)
        REFERENCES users (id) ON DELETE RESTRICT,
      INDEX idx_approval_decisions_actor (decided_by, decided_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await knex.schema.raw(`
    CREATE TABLE task_audit_logs (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      task_id BIGINT UNSIGNED NULL,
      task_request_id BIGINT UNSIGNED NULL,
      actor_user_id BIGINT UNSIGNED NOT NULL,
      action_type VARCHAR(64) NOT NULL,
      before_json JSON NULL,
      after_json JSON NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      CONSTRAINT pk_task_audit_logs PRIMARY KEY (id),
      CONSTRAINT chk_task_audit_target_present CHECK (
        task_id IS NOT NULL OR task_request_id IS NOT NULL
      ),
      CONSTRAINT fk_task_audit_task FOREIGN KEY (task_id)
        REFERENCES tasks (id),
      CONSTRAINT fk_task_audit_request FOREIGN KEY (task_request_id)
        REFERENCES task_requests (id),
      CONSTRAINT fk_task_audit_actor FOREIGN KEY (actor_user_id)
        REFERENCES users (id) ON DELETE RESTRICT,
      INDEX idx_task_audit_task_time (task_id, created_at),
      INDEX idx_task_audit_request_time (task_request_id, created_at),
      INDEX idx_task_audit_actor_time (actor_user_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
};

exports.down = async function down(knex) {
  await knex.schema.raw('DROP TABLE IF EXISTS task_audit_logs');
  await knex.schema.raw('DROP TABLE IF EXISTS approval_decisions');
  await knex.schema.raw('ALTER TABLE tasks DROP FOREIGN KEY fk_tasks_source_request');
  await knex.schema.raw('DROP TABLE IF EXISTS task_requests');
};
