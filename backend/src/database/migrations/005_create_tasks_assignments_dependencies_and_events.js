/**
 * Canonical Migration 005 — Unified Tasks, Assignments, Dependencies,
 * Completion Events, and Reopen Events
 *
 * Implements Foundation Plan v2.5 Group D (`tasks`, `task_assignments`,
 * `task_dependencies`, `task_completion_events`, `task_reopen_events`),
 * shifted cleanly to slot 005 after `003_create_gmail_sender_credentials.js`
 * and `004_create_projects_and_membership_history.js`.
 *
 * Key Invariants:
 * - Unified `tasks` table with `scope_type ENUM('solo', 'team', 'project')`
 *   and `chk_tasks_scope_boundaries`.
 * - Option A composite FK: `task_assignments.task_scope_type` shares exact
 *   `ENUM('solo', 'team', 'project')` with `tasks.scope_type`, paired with
 *   `chk_ta_collaborative_scope_only` (`IN ('team', 'project')`) and
 *   `fk_ta_task_scope` referencing `tasks(id, scope_type)` so Solo tasks can
 *   never receive collaborative assignments.
 * - Soft archival uses `is_archived`, `archived_at`, and `archived_by` with
 *   `chk_tasks_archive_consistency`.
 * - MySQL 8.0.46 Error 3823 compliance: FKs whose child columns appear in
 *   table `CHECK` constraints omit explicit `ON DELETE` / `ON UPDATE` clauses
 *   (defaulting to InnoDB `NO ACTION` / `RESTRICT`).
 * - Deferred FK `fk_tasks_source_request` (`tasks.source_request_id` ->
 *   `task_requests.id`) will be added in future Migration 006 when
 *   `task_requests` is created.
 */

exports.up = async function up(knex) {
  await knex.schema.raw(`
    CREATE TABLE tasks (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      scope_type ENUM('solo', 'team', 'project') NOT NULL,
      solo_workspace_id BIGINT UNSIGNED NULL,
      team_id BIGINT UNSIGNED NULL,
      project_id BIGINT UNSIGNED NULL,
      title VARCHAR(255) NOT NULL,
      description TEXT NULL,
      priority ENUM('low', 'medium', 'high') NOT NULL DEFAULT 'medium',
      workflow_status ENUM('pending', 'in_progress', 'completed') NOT NULL DEFAULT 'pending',
      progress_percent TINYINT UNSIGNED NOT NULL DEFAULT 0,
      due_date DATE NULL,
      created_by BIGINT UNSIGNED NOT NULL,
      source_request_id BIGINT UNSIGNED NULL,
      is_archived TINYINT(1) NOT NULL DEFAULT 0,
      archived_at DATETIME(3) NULL,
      archived_by BIGINT UNSIGNED NULL,
      completed_at DATETIME(3) NULL,
      completed_by BIGINT UNSIGNED NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      CONSTRAINT pk_tasks PRIMARY KEY (id),
      CONSTRAINT uq_tasks_id_scope UNIQUE (id, scope_type),
      CONSTRAINT chk_tasks_progress_bounds CHECK (progress_percent <= 100),
      CONSTRAINT chk_tasks_status_progress_sync CHECK (
        (progress_percent = 0 AND workflow_status = 'pending')
        OR (progress_percent BETWEEN 1 AND 99 AND workflow_status = 'in_progress')
        OR (progress_percent = 100 AND workflow_status = 'completed')
      ),
      CONSTRAINT chk_tasks_scope_boundaries CHECK (
        (scope_type = 'solo' AND solo_workspace_id IS NOT NULL AND team_id IS NULL AND project_id IS NULL)
        OR (scope_type = 'team' AND solo_workspace_id IS NULL AND team_id IS NOT NULL AND project_id IS NULL)
        OR (scope_type = 'project' AND solo_workspace_id IS NULL AND team_id IS NOT NULL AND project_id IS NOT NULL)
      ),
      CONSTRAINT chk_tasks_is_archived CHECK (is_archived IN (0, 1)),
      CONSTRAINT chk_tasks_archive_consistency CHECK (
        (is_archived = 0 AND archived_at IS NULL AND archived_by IS NULL)
        OR (is_archived = 1 AND archived_at IS NOT NULL AND archived_by IS NOT NULL)
      ),
      CONSTRAINT fk_tasks_solo_workspace FOREIGN KEY (solo_workspace_id)
        REFERENCES solo_workspaces (id),
      CONSTRAINT fk_tasks_team FOREIGN KEY (team_id)
        REFERENCES teams (id),
      CONSTRAINT fk_tasks_project_team FOREIGN KEY (project_id, team_id)
        REFERENCES projects (id, team_id),
      CONSTRAINT fk_tasks_created_by FOREIGN KEY (created_by)
        REFERENCES users (id) ON DELETE RESTRICT,
      CONSTRAINT fk_tasks_archived_by FOREIGN KEY (archived_by)
        REFERENCES users (id),
      CONSTRAINT fk_tasks_completed_by FOREIGN KEY (completed_by)
        REFERENCES users (id) ON DELETE RESTRICT,
      INDEX idx_tasks_scope_team (team_id, project_id, is_archived, workflow_status),
      INDEX idx_tasks_solo (solo_workspace_id, is_archived, workflow_status),
      INDEX idx_tasks_created_by (created_by, is_archived),
      INDEX idx_tasks_source_request (source_request_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await knex.schema.raw(`
    CREATE TABLE task_assignments (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      task_id BIGINT UNSIGNED NOT NULL,
      task_scope_type ENUM('solo', 'team', 'project') NOT NULL,
      assignee_user_id BIGINT UNSIGNED NOT NULL,
      assigned_by BIGINT UNSIGNED NOT NULL,
      is_current TINYINT(1) NOT NULL DEFAULT 1,
      active_task_assignment_key BIGINT UNSIGNED GENERATED ALWAYS AS (
        IF(is_current = 1, task_id, NULL)
      ) STORED,
      assignment_reason VARCHAR(120) NULL,
      assigned_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      unassigned_at DATETIME(3) NULL,
      unassigned_by BIGINT UNSIGNED NULL,
      CONSTRAINT pk_task_assignments PRIMARY KEY (id),
      CONSTRAINT uq_task_current_assignment UNIQUE (active_task_assignment_key),
      CONSTRAINT chk_ta_collaborative_scope_only CHECK (task_scope_type IN ('team', 'project')),
      CONSTRAINT chk_ta_is_current_flag CHECK (is_current IN (0, 1)),
      CONSTRAINT chk_ta_current_unassigned_consistency CHECK (
        (is_current = 1 AND unassigned_at IS NULL AND unassigned_by IS NULL)
        OR (is_current = 0 AND unassigned_at IS NOT NULL AND unassigned_by IS NOT NULL)
      ),
      CONSTRAINT fk_ta_task_scope FOREIGN KEY (task_id, task_scope_type)
        REFERENCES tasks (id, scope_type),
      CONSTRAINT fk_ta_assignee FOREIGN KEY (assignee_user_id)
        REFERENCES users (id) ON DELETE RESTRICT,
      CONSTRAINT fk_ta_assigned_by FOREIGN KEY (assigned_by)
        REFERENCES users (id) ON DELETE RESTRICT,
      CONSTRAINT fk_ta_unassigned_by FOREIGN KEY (unassigned_by)
        REFERENCES users (id),
      INDEX idx_task_assignments_task_time (task_id, assigned_at),
      INDEX idx_task_assignments_assignee_current (assignee_user_id, is_current, task_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await knex.schema.raw(`
    CREATE TABLE task_dependencies (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      task_id BIGINT UNSIGNED NOT NULL,
      prerequisite_task_id BIGINT UNSIGNED NOT NULL,
      created_by BIGINT UNSIGNED NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      CONSTRAINT pk_task_dependencies PRIMARY KEY (id),
      CONSTRAINT uq_task_dependency_pair UNIQUE (task_id, prerequisite_task_id),
      CONSTRAINT chk_task_dependencies_no_self CHECK (task_id <> prerequisite_task_id),
      CONSTRAINT fk_task_dependencies_task FOREIGN KEY (task_id)
        REFERENCES tasks (id),
      CONSTRAINT fk_task_dependencies_prereq FOREIGN KEY (prerequisite_task_id)
        REFERENCES tasks (id),
      CONSTRAINT fk_task_dependencies_created_by FOREIGN KEY (created_by)
        REFERENCES users (id) ON DELETE RESTRICT,
      INDEX idx_task_dependencies_prereq (prerequisite_task_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await knex.schema.raw(`
    CREATE TABLE task_completion_events (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      task_id BIGINT UNSIGNED NOT NULL,
      completed_by BIGINT UNSIGNED NOT NULL,
      assignee_user_id_at_completion BIGINT UNSIGNED NULL,
      previous_progress TINYINT UNSIGNED NOT NULL,
      completed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      CONSTRAINT pk_task_completion_events PRIMARY KEY (id),
      CONSTRAINT chk_task_completion_prev_progress CHECK (previous_progress BETWEEN 0 AND 99),
      CONSTRAINT fk_task_completion_task FOREIGN KEY (task_id)
        REFERENCES tasks (id) ON DELETE RESTRICT,
      CONSTRAINT fk_task_completion_actor FOREIGN KEY (completed_by)
        REFERENCES users (id) ON DELETE RESTRICT,
      CONSTRAINT fk_task_completion_assignee FOREIGN KEY (assignee_user_id_at_completion)
        REFERENCES users (id) ON DELETE RESTRICT,
      INDEX idx_task_completion_task_time (task_id, completed_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await knex.schema.raw(`
    CREATE TABLE task_reopen_events (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      task_id BIGINT UNSIGNED NOT NULL,
      reopened_by BIGINT UNSIGNED NOT NULL,
      selected_progress TINYINT UNSIGNED NOT NULL,
      reason TEXT NOT NULL,
      reopened_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      CONSTRAINT pk_task_reopen_events PRIMARY KEY (id),
      CONSTRAINT chk_task_reopen_selected_progress CHECK (selected_progress BETWEEN 1 AND 99),
      CONSTRAINT fk_task_reopen_task FOREIGN KEY (task_id)
        REFERENCES tasks (id) ON DELETE RESTRICT,
      CONSTRAINT fk_task_reopen_actor FOREIGN KEY (reopened_by)
        REFERENCES users (id) ON DELETE RESTRICT,
      INDEX idx_task_reopen_task_time (task_id, reopened_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
};

exports.down = async function down(knex) {
  await knex.schema.raw('DROP TABLE IF EXISTS task_reopen_events');
  await knex.schema.raw('DROP TABLE IF EXISTS task_completion_events');
  await knex.schema.raw('DROP TABLE IF EXISTS task_dependencies');
  await knex.schema.raw('DROP TABLE IF EXISTS task_assignments');
  await knex.schema.raw('DROP TABLE IF EXISTS tasks');
};
