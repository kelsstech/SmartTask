/**
 * Canonical Migration 002 — Workspaces, Teams, Delegations, Invitations, and Outbox
 * Includes mandatory approved requirement:
 * email_outbox.claim_generation BIGINT UNSIGNED NOT NULL DEFAULT 0.
 * Status: Created cleanly; NOT YET APPLIED to any MySQL database.
 */

exports.up = async function up(knex) {
  await knex.schema.raw(`
    CREATE TABLE solo_workspaces (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      owner_user_id BIGINT UNSIGNED NOT NULL,
      name VARCHAR(120) NOT NULL DEFAULT 'Personal Workspace',
      timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      CONSTRAINT pk_solo_workspaces PRIMARY KEY (id),
      CONSTRAINT uq_solo_workspace_owner UNIQUE (owner_user_id),
      CONSTRAINT fk_solo_workspaces_owner FOREIGN KEY (owner_user_id)
        REFERENCES users (id) ON DELETE RESTRICT
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await knex.schema.raw(`
    CREATE TABLE teams (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      name VARCHAR(150) NOT NULL,
      slug VARCHAR(160) NOT NULL,
      owner_user_id BIGINT UNSIGNED NOT NULL,
      timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
      status ENUM('active', 'archived') NOT NULL DEFAULT 'active',
      created_by BIGINT UNSIGNED NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      archived_at DATETIME(3) NULL,
      CONSTRAINT pk_teams PRIMARY KEY (id),
      CONSTRAINT uq_teams_slug UNIQUE (slug),
      CONSTRAINT fk_teams_owner FOREIGN KEY (owner_user_id)
        REFERENCES users (id) ON DELETE RESTRICT,
      CONSTRAINT fk_teams_created_by FOREIGN KEY (created_by)
        REFERENCES users (id) ON DELETE RESTRICT,
      INDEX idx_teams_owner (owner_user_id),
      INDEX idx_teams_status (status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await knex.schema.raw(`
    CREATE TABLE team_ownership_transfers (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      team_id BIGINT UNSIGNED NOT NULL,
      from_owner_user_id BIGINT UNSIGNED NOT NULL,
      to_owner_user_id BIGINT UNSIGNED NOT NULL,
      initiated_by BIGINT UNSIGNED NOT NULL,
      status ENUM('pending', 'accepted', 'declined', 'cancelled', 'expired') NOT NULL DEFAULT 'pending',
      active_pending_team_id BIGINT UNSIGNED GENERATED ALWAYS AS (
        IF(status = 'pending', team_id, NULL)
      ) STORED,
      transfer_reason VARCHAR(500) NULL,
      expires_at DATETIME(3) NOT NULL,
      responded_at DATETIME(3) NULL,
      responded_by BIGINT UNSIGNED NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      CONSTRAINT pk_team_ownership_transfers PRIMARY KEY (id),
      CONSTRAINT uq_team_pending_ownership_transfer UNIQUE (active_pending_team_id),
      CONSTRAINT chk_team_transfers_distinct_owners CHECK (from_owner_user_id <> to_owner_user_id),
      CONSTRAINT fk_team_transfers_team FOREIGN KEY (team_id)
        REFERENCES teams (id) ON DELETE RESTRICT,
      CONSTRAINT fk_team_transfers_from_owner FOREIGN KEY (from_owner_user_id)
        REFERENCES users (id),
      CONSTRAINT fk_team_transfers_to_owner FOREIGN KEY (to_owner_user_id)
        REFERENCES users (id),
      CONSTRAINT fk_team_transfers_initiated_by FOREIGN KEY (initiated_by)
        REFERENCES users (id) ON DELETE RESTRICT,
      CONSTRAINT fk_team_transfers_responded_by FOREIGN KEY (responded_by)
        REFERENCES users (id) ON DELETE RESTRICT,
      INDEX idx_team_transfers_team_time (team_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await knex.schema.raw(`
    CREATE TABLE team_memberships (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      team_id BIGINT UNSIGNED NOT NULL,
      user_id BIGINT UNSIGNED NOT NULL,
      team_role ENUM('team_leader', 'team_member') NOT NULL,
      status ENUM('active', 'removed', 'left') NOT NULL DEFAULT 'active',
      active_membership_key VARCHAR(64) GENERATED ALWAYS AS (
        IF(status = 'active', CONCAT(team_id, ':', user_id), NULL)
      ) STORED,
      added_by BIGINT UNSIGNED NOT NULL,
      joined_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      removed_at DATETIME(3) NULL,
      removed_by BIGINT UNSIGNED NULL,
      removal_reason VARCHAR(500) NULL,
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      CONSTRAINT pk_team_memberships PRIMARY KEY (id),
      CONSTRAINT uq_tm_active_key UNIQUE (active_membership_key),
      CONSTRAINT uq_tm_id_team_user UNIQUE (id, team_id, user_id),
      CONSTRAINT chk_tm_status_removed_at CHECK (
        (status = 'active' AND removed_at IS NULL)
        OR (status IN ('removed', 'left') AND removed_at IS NOT NULL)
      ),
      CONSTRAINT fk_tm_team FOREIGN KEY (team_id)
        REFERENCES teams (id) ON DELETE RESTRICT,
      CONSTRAINT fk_tm_user FOREIGN KEY (user_id)
        REFERENCES users (id) ON DELETE RESTRICT,
      CONSTRAINT fk_tm_added_by FOREIGN KEY (added_by)
        REFERENCES users (id) ON DELETE RESTRICT,
      CONSTRAINT fk_tm_removed_by FOREIGN KEY (removed_by)
        REFERENCES users (id) ON DELETE RESTRICT,
      INDEX idx_tm_team_status (team_id, status, team_role),
      INDEX idx_tm_user_status (user_id, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await knex.schema.raw(`
    CREATE TABLE team_membership_events (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      team_membership_id BIGINT UNSIGNED NOT NULL,
      team_id BIGINT UNSIGNED NOT NULL,
      user_id BIGINT UNSIGNED NOT NULL,
      event_type ENUM('added', 'role_changed', 'removed', 'left', 'rejoined') NOT NULL,
      previous_role ENUM('team_leader', 'team_member') NULL,
      new_role ENUM('team_leader', 'team_member') NULL,
      previous_status ENUM('active', 'removed', 'left') NULL,
      new_status ENUM('active', 'removed', 'left') NULL,
      actor_user_id BIGINT UNSIGNED NOT NULL,
      reason VARCHAR(500) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      CONSTRAINT pk_team_membership_events PRIMARY KEY (id),
      CONSTRAINT fk_tm_events_membership FOREIGN KEY (team_membership_id)
        REFERENCES team_memberships (id) ON DELETE RESTRICT,
      CONSTRAINT fk_tm_events_team FOREIGN KEY (team_id)
        REFERENCES teams (id) ON DELETE RESTRICT,
      CONSTRAINT fk_tm_events_user FOREIGN KEY (user_id)
        REFERENCES users (id) ON DELETE RESTRICT,
      CONSTRAINT fk_tm_events_actor FOREIGN KEY (actor_user_id)
        REFERENCES users (id) ON DELETE RESTRICT,
      INDEX idx_tm_events_membership_time (team_membership_id, created_at),
      INDEX idx_tm_events_team_time (team_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await knex.schema.raw(`
    CREATE TABLE co_leader_delegations (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      team_membership_id BIGINT UNSIGNED NOT NULL,
      category ENUM('task_creation', 'deadline_priority_change', 'task_deletion', 'workload_redistribution') NOT NULL,
      status ENUM('active', 'revoked') NOT NULL DEFAULT 'active',
      active_delegation_key VARCHAR(80) GENERATED ALWAYS AS (
        IF(status = 'active', CONCAT(team_membership_id, ':', category), NULL)
      ) STORED,
      granted_by BIGINT UNSIGNED NOT NULL,
      granted_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      revoked_by BIGINT UNSIGNED NULL,
      revoked_at DATETIME(3) NULL,
      revoke_reason VARCHAR(500) NULL,
      CONSTRAINT pk_co_leader_delegations PRIMARY KEY (id),
      CONSTRAINT uq_co_leader_active_delegation UNIQUE (active_delegation_key),
      CONSTRAINT chk_co_leader_delegations_state CHECK (
        (status = 'active' AND revoked_at IS NULL AND revoked_by IS NULL)
        OR (status = 'revoked' AND revoked_at IS NOT NULL AND revoked_by IS NOT NULL)
      ),
      CONSTRAINT fk_co_leader_delegations_tm FOREIGN KEY (team_membership_id)
        REFERENCES team_memberships (id) ON DELETE RESTRICT,
      CONSTRAINT fk_co_leader_delegations_granted_by FOREIGN KEY (granted_by)
        REFERENCES users (id) ON DELETE RESTRICT,
      CONSTRAINT fk_co_leader_delegations_revoked_by FOREIGN KEY (revoked_by)
        REFERENCES users (id),
      INDEX idx_co_leader_delegations_lookup (team_membership_id, category, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await knex.schema.raw(`
    CREATE TABLE co_leader_delegation_events (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      co_leader_delegation_id BIGINT UNSIGNED NOT NULL,
      team_membership_id BIGINT UNSIGNED NOT NULL,
      team_id BIGINT UNSIGNED NOT NULL,
      user_id BIGINT UNSIGNED NOT NULL,
      category ENUM('task_creation', 'deadline_priority_change', 'task_deletion', 'workload_redistribution') NOT NULL,
      event_type ENUM('granted', 'revoked') NOT NULL,
      actor_user_id BIGINT UNSIGNED NOT NULL,
      reason VARCHAR(500) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      CONSTRAINT pk_co_leader_delegation_events PRIMARY KEY (id),
      CONSTRAINT fk_co_leader_del_events_delegation FOREIGN KEY (co_leader_delegation_id)
        REFERENCES co_leader_delegations (id) ON DELETE RESTRICT,
      CONSTRAINT fk_co_leader_del_events_tm FOREIGN KEY (team_membership_id)
        REFERENCES team_memberships (id) ON DELETE RESTRICT,
      CONSTRAINT fk_co_leader_del_events_team FOREIGN KEY (team_id)
        REFERENCES teams (id) ON DELETE RESTRICT,
      CONSTRAINT fk_co_leader_del_events_user FOREIGN KEY (user_id)
        REFERENCES users (id) ON DELETE RESTRICT,
      CONSTRAINT fk_co_leader_del_events_actor FOREIGN KEY (actor_user_id)
        REFERENCES users (id) ON DELETE RESTRICT,
      INDEX idx_co_leader_del_events_del_time (co_leader_delegation_id, created_at),
      INDEX idx_co_leader_del_events_team_time (team_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await knex.schema.raw(`
    CREATE TABLE team_invitations (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      team_id BIGINT UNSIGNED NOT NULL,
      invitee_email VARCHAR(255) NOT NULL,
      invitee_user_id BIGINT UNSIGNED NULL,
      invited_by BIGINT UNSIGNED NOT NULL,
      proposed_team_role ENUM('team_leader', 'team_member') NOT NULL DEFAULT 'team_member',
      token_hash CHAR(64) NOT NULL,
      status ENUM('pending', 'accepted', 'declined', 'revoked', 'expired') NOT NULL DEFAULT 'pending',
      active_invite_key VARCHAR(300) GENERATED ALWAYS AS (
        IF(status = 'pending', CONCAT(team_id, ':', LOWER(invitee_email)), NULL)
      ) STORED,
      expires_at DATETIME(3) NOT NULL,
      responded_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      CONSTRAINT pk_team_invitations PRIMARY KEY (id),
      CONSTRAINT uq_team_invitations_token UNIQUE (token_hash),
      CONSTRAINT uq_team_invitations_active UNIQUE (active_invite_key),
      CONSTRAINT fk_team_invitations_team FOREIGN KEY (team_id)
        REFERENCES teams (id) ON DELETE RESTRICT,
      CONSTRAINT fk_team_invitations_invitee_user FOREIGN KEY (invitee_user_id)
        REFERENCES users (id) ON DELETE SET NULL,
      CONSTRAINT fk_team_invitations_invited_by FOREIGN KEY (invited_by)
        REFERENCES users (id) ON DELETE RESTRICT,
      INDEX idx_team_invitations_email_status (invitee_email, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await knex.schema.raw(`
    CREATE TABLE email_outbox (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      recipient_user_id BIGINT UNSIGNED NULL,
      auth_token_id BIGINT UNSIGNED NULL,
      team_invitation_id BIGINT UNSIGNED NULL,
      team_ownership_transfer_id BIGINT UNSIGNED NULL,
      email_type ENUM('email_verify', 'password_reset', 'team_invitation', 'ownership_transfer', 'system_alert') NOT NULL,
      recipient_email VARCHAR(255) NOT NULL,
      encrypted_payload TEXT NOT NULL,
      status ENUM('pending', 'processing', 'sent', 'dead_letter') NOT NULL DEFAULT 'pending',
      attempt_count INT UNSIGNED NOT NULL DEFAULT 0,
      next_attempt_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      locked_at DATETIME(3) NULL,
      claim_generation BIGINT UNSIGNED NOT NULL DEFAULT 0,
      last_error VARCHAR(500) NULL,
      sent_at DATETIME(3) NULL,
      scrubbed_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      CONSTRAINT pk_email_outbox PRIMARY KEY (id),
      CONSTRAINT fk_email_outbox_recipient_user FOREIGN KEY (recipient_user_id)
        REFERENCES users (id) ON DELETE SET NULL,
      CONSTRAINT fk_email_outbox_auth_token FOREIGN KEY (auth_token_id)
        REFERENCES auth_tokens (id) ON DELETE SET NULL,
      CONSTRAINT fk_email_outbox_team_invitation FOREIGN KEY (team_invitation_id)
        REFERENCES team_invitations (id) ON DELETE SET NULL,
      CONSTRAINT fk_email_outbox_ownership_transfer FOREIGN KEY (team_ownership_transfer_id)
        REFERENCES team_ownership_transfers (id) ON DELETE SET NULL,
      INDEX idx_email_outbox_poll (status, next_attempt_at, created_at),
      INDEX idx_email_outbox_lease (status, locked_at),
      INDEX idx_email_outbox_transfer (team_ownership_transfer_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
};

exports.down = async function down(knex) {
  await knex.schema.raw('DROP TABLE IF EXISTS email_outbox');
  await knex.schema.raw('DROP TABLE IF EXISTS team_invitations');
  await knex.schema.raw('DROP TABLE IF EXISTS co_leader_delegation_events');
  await knex.schema.raw('DROP TABLE IF EXISTS co_leader_delegations');
  await knex.schema.raw('DROP TABLE IF EXISTS team_membership_events');
  await knex.schema.raw('DROP TABLE IF EXISTS team_memberships');
  await knex.schema.raw('DROP TABLE IF EXISTS team_ownership_transfers');
  await knex.schema.raw('DROP TABLE IF EXISTS teams');
  await knex.schema.raw('DROP TABLE IF EXISTS solo_workspaces');
};
