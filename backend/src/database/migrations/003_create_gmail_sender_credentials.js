
/**
 * Migration 003 — Gmail Sender Credentials
 *
 * Stores the encrypted Gmail OAuth refresh token separately
 * from the email_outbox table.
 *
 * Security:
 * - Refresh tokens must be encrypted before database insertion.
 * - Encryption keys are stored outside the database in .env.
 * - Only one Gmail sender credential record is permitted.
 */

exports.up = async function up(knex) {
  await knex.schema.raw(`
    CREATE TABLE gmail_sender_credentials (
      id TINYINT UNSIGNED NOT NULL DEFAULT 1,
      account_email VARCHAR(254) NOT NULL,
      encrypted_refresh_token TEXT NOT NULL,
      key_version VARCHAR(4) NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
        ON UPDATE CURRENT_TIMESTAMP(3),

      CONSTRAINT pk_gmail_sender_credentials
        PRIMARY KEY (id),

      CONSTRAINT uq_gmail_sender_credentials_email
        UNIQUE (account_email),

      CONSTRAINT chk_gmail_sender_credentials_singleton
        CHECK (id = 1)

    ) ENGINE=InnoDB
      DEFAULT CHARSET=utf8mb4
      COLLATE=utf8mb4_unicode_ci
  `);
};

exports.down = async function down(knex) {
  await knex.schema.raw(`
    DROP TABLE IF EXISTS gmail_sender_credentials
  `);
};
