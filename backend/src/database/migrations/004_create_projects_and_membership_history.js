/**
 * Canonical Migration 004 — Projects and Project Membership History
 *
 * Implements Foundation Plan v2.5 Group C (`projects`, `project_memberships`,
 * `project_membership_events`), shifted cleanly to slot 004 because slot 003 is
 * occupied by `003_create_gmail_sender_credentials.js`.
 *
 * Replaces the unapplied `004_create_solo_tasks.js` per PO-approved Option A.
 * Target Engine: MySQL 8.0.46 (InnoDB, utf8mb4, utf8mb4_unicode_ci, UTC DATETIME(3)).
 */

exports.up = async function up(knex) {
  await knex.schema.raw(`
    CREATE TABLE projects (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      team_id BIGINT UNSIGNED NOT NULL,
      name VARCHAR(160) NOT NULL,
      description TEXT NULL,
      timezone VARCHAR(64) NULL,
      status ENUM('active', 'archived') NOT NULL DEFAULT 'active',
      created_by BIGINT UNSIGNED NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      archived_at DATETIME(3) NULL,
      CONSTRAINT pk_projects PRIMARY KEY (id),
      CONSTRAINT uq_projects_id_team UNIQUE (id, team_id),
      CONSTRAINT fk_projects_team FOREIGN KEY (team_id)
        REFERENCES teams (id) ON DELETE RESTRICT,
      CONSTRAINT fk_projects_created_by FOREIGN KEY (created_by)
        REFERENCES users (id) ON DELETE RESTRICT,
      INDEX idx_projects_team_status (team_id, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await knex.schema.raw(`
    CREATE TABLE project_memberships (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      project_id BIGINT UNSIGNED NOT NULL,
      team_id BIGINT UNSIGNED NOT NULL,
      team_membership_id BIGINT UNSIGNED NOT NULL,
      user_id BIGINT UNSIGNED NOT NULL,
      project_role ENUM('project_leader', 'project_member') NOT NULL DEFAULT 'project_member',
      status ENUM('active', 'removed') NOT NULL DEFAULT 'active',
      active_project_member_key VARCHAR(64) GENERATED ALWAYS AS (
        IF(status = 'active', CONCAT(project_id, ':', user_id), NULL)
      ) STORED,
      active_project_leader_key BIGINT UNSIGNED GENERATED ALWAYS AS (
        IF(status = 'active' AND project_role = 'project_leader', project_id, NULL)
      ) STORED,
      added_by BIGINT UNSIGNED NOT NULL,
      joined_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      removed_at DATETIME(3) NULL,
      removed_by BIGINT UNSIGNED NULL,
      removal_reason VARCHAR(500) NULL,
      CONSTRAINT pk_project_memberships PRIMARY KEY (id),
      CONSTRAINT uq_pm_active_member UNIQUE (active_project_member_key),
      CONSTRAINT uq_pm_active_leader UNIQUE (active_project_leader_key),
      CONSTRAINT chk_pm_status_removed_at CHECK (
        (status = 'active' AND removed_at IS NULL)
        OR (status = 'removed' AND removed_at IS NOT NULL)
      ),
      CONSTRAINT fk_pm_project_team FOREIGN KEY (project_id, team_id)
        REFERENCES projects (id, team_id) ON DELETE RESTRICT,
      CONSTRAINT fk_pm_team_membership FOREIGN KEY (team_membership_id, team_id, user_id)
        REFERENCES team_memberships (id, team_id, user_id) ON DELETE RESTRICT,
      CONSTRAINT fk_pm_added_by FOREIGN KEY (added_by)
        REFERENCES users (id) ON DELETE RESTRICT,
      CONSTRAINT fk_pm_removed_by FOREIGN KEY (removed_by)
        REFERENCES users (id) ON DELETE RESTRICT,
      INDEX idx_pm_project_status (project_id, status, project_role),
      INDEX idx_pm_tm (team_membership_id, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await knex.schema.raw(`
    CREATE TABLE project_membership_events (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      project_membership_id BIGINT UNSIGNED NOT NULL,
      project_id BIGINT UNSIGNED NOT NULL,
      team_id BIGINT UNSIGNED NOT NULL,
      user_id BIGINT UNSIGNED NOT NULL,
      event_type ENUM('added', 'role_changed', 'removed', 'readded') NOT NULL,
      previous_role ENUM('project_leader', 'project_member') NULL,
      new_role ENUM('project_leader', 'project_member') NULL,
      previous_status ENUM('active', 'removed') NULL,
      new_status ENUM('active', 'removed') NULL,
      actor_user_id BIGINT UNSIGNED NOT NULL,
      reason VARCHAR(500) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      CONSTRAINT pk_project_membership_events PRIMARY KEY (id),
      CONSTRAINT fk_pm_events_pm FOREIGN KEY (project_membership_id)
        REFERENCES project_memberships (id) ON DELETE RESTRICT,
      CONSTRAINT fk_pm_events_project FOREIGN KEY (project_id)
        REFERENCES projects (id) ON DELETE RESTRICT,
      CONSTRAINT fk_pm_events_team FOREIGN KEY (team_id)
        REFERENCES teams (id) ON DELETE RESTRICT,
      CONSTRAINT fk_pm_events_user FOREIGN KEY (user_id)
        REFERENCES users (id) ON DELETE RESTRICT,
      CONSTRAINT fk_pm_events_actor FOREIGN KEY (actor_user_id)
        REFERENCES users (id) ON DELETE RESTRICT,
      INDEX idx_pm_events_pm_time (project_membership_id, created_at),
      INDEX idx_pm_events_project_time (project_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
};

exports.down = async function down(knex) {
  await knex.schema.raw('DROP TABLE IF EXISTS project_membership_events');
  await knex.schema.raw('DROP TABLE IF EXISTS project_memberships');
  await knex.schema.raw('DROP TABLE IF EXISTS projects');
};
