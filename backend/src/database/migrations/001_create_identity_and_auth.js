/**
 * Canonical Migration 001 — Identity, External OIDC Links, Sessions, and Auth Tokens
 * Incorporates approved DEC-03 column: users.onboarding_completed_at DATETIME(3) NULL.
 * Status: Created cleanly; NOT YET APPLIED to any MySQL database.
 */

exports.up = async function up(knex) {
  await knex.schema.raw(`
    CREATE TABLE users (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      email VARCHAR(255) NOT NULL,
      username VARCHAR(64) NOT NULL,
      display_name VARCHAR(120) NOT NULL,
      password_hash VARCHAR(255) NULL,
      account_role ENUM('system_admin', 'standard_user') NOT NULL DEFAULT 'standard_user',
      account_status ENUM('pending_verification', 'active', 'suspended', 'disabled') NOT NULL DEFAULT 'pending_verification',
      email_verified TINYINT(1) NOT NULL DEFAULT 0,
      email_verified_at DATETIME(3) NULL,
      timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
      onboarding_completed_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      CONSTRAINT pk_users PRIMARY KEY (id),
      CONSTRAINT uq_users_email UNIQUE (email),
      CONSTRAINT uq_users_username UNIQUE (username),
      CONSTRAINT chk_users_email_verified CHECK (email_verified IN (0, 1)),
      INDEX idx_users_status (account_status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await knex.schema.raw(`
    CREATE TABLE user_auth_identities (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      provider ENUM('google') NOT NULL,
      provider_subject VARCHAR(255) NOT NULL,
      provider_email VARCHAR(255) NOT NULL,
      linked_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      last_login_at DATETIME(3) NULL,
      CONSTRAINT pk_user_auth_identities PRIMARY KEY (id),
      CONSTRAINT uq_identity_provider_sub UNIQUE (provider, provider_subject),
      CONSTRAINT uq_identity_user_provider UNIQUE (user_id, provider),
      CONSTRAINT fk_user_auth_identities_user FOREIGN KEY (user_id)
        REFERENCES users (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await knex.schema.raw(`
    CREATE TABLE sessions (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      token_hash CHAR(64) NOT NULL,
      ip_address VARCHAR(45) NULL,
      user_agent VARCHAR(512) NULL,
      expires_at DATETIME(3) NOT NULL,
      revoked_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      CONSTRAINT pk_sessions PRIMARY KEY (id),
      CONSTRAINT uq_sessions_token_hash UNIQUE (token_hash),
      CONSTRAINT fk_sessions_user FOREIGN KEY (user_id)
        REFERENCES users (id) ON DELETE CASCADE,
      INDEX idx_sessions_user_active (user_id, revoked_at, expires_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await knex.schema.raw(`
    CREATE TABLE auth_tokens (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      token_type ENUM('email_verify', 'password_reset') NOT NULL,
      token_hash CHAR(64) NOT NULL,
      expires_at DATETIME(3) NOT NULL,
      consumed_at DATETIME(3) NULL,
      invalidated_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      CONSTRAINT pk_auth_tokens PRIMARY KEY (id),
      CONSTRAINT uq_auth_tokens_hash UNIQUE (token_hash),
      CONSTRAINT fk_auth_tokens_user FOREIGN KEY (user_id)
        REFERENCES users (id) ON DELETE CASCADE,
      INDEX idx_auth_tokens_user_type (user_id, token_type, expires_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
};

exports.down = async function down(knex) {
  await knex.schema.raw('DROP TABLE IF EXISTS auth_tokens');
  await knex.schema.raw('DROP TABLE IF EXISTS sessions');
  await knex.schema.raw('DROP TABLE IF EXISTS user_auth_identities');
  await knex.schema.raw('DROP TABLE IF EXISTS users');
};
