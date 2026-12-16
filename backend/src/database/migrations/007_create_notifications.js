/**
 * Canonical Migration 007 — In-App Notifications
 *
 * Implements Foundation Plan v2.5 Group E (`notifications`), shifted cleanly to
 * slot 007 after `006_create_requests_approvals_and_audit.js`.
 * Target Engine: MySQL 8.0.46 (InnoDB, utf8mb4, utf8mb4_unicode_ci, UTC DATETIME(3)).
 *
 * Key Invariants:
 * - Recipient-scoped notifications referencing `users(id)` with
 *   `fk_notifications_recipient` (`ON DELETE CASCADE`) and optional
 *   `fk_notifications_actor` (`ON DELETE SET NULL`).
 * - Per-recipient deduplication enforced via
 *   `uq_notifications_recipient_idempotency (recipient_user_id, idempotency_key)`.
 * - Read state consistency enforced via `chk_notifications_is_read` and
 *   `chk_notifications_read_state`.
 * - MySQL 8.0.46 Error 3823 compatibility: neither `recipient_user_id` nor
 *   `actor_user_id` participates in any `CHECK` constraint, so explicit
 *   `ON DELETE CASCADE` and `ON DELETE SET NULL` clauses are safe.
 */

exports.up = async function up(knex) {
  await knex.schema.raw(`
    CREATE TABLE notifications (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      recipient_user_id BIGINT UNSIGNED NOT NULL,
      actor_user_id BIGINT UNSIGNED NULL,
      notification_type VARCHAR(64) NOT NULL,
      entity_type VARCHAR(64) NOT NULL,
      entity_id BIGINT UNSIGNED NOT NULL,
      idempotency_key VARCHAR(128) NOT NULL,
      title VARCHAR(200) NOT NULL,
      body TEXT NOT NULL,
      is_read TINYINT(1) NOT NULL DEFAULT 0,
      read_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      CONSTRAINT pk_notifications PRIMARY KEY (id),
      CONSTRAINT uq_notifications_recipient_idempotency UNIQUE (recipient_user_id, idempotency_key),
      CONSTRAINT chk_notifications_is_read CHECK (is_read IN (0, 1)),
      CONSTRAINT chk_notifications_read_state CHECK (
        (is_read = 0 AND read_at IS NULL)
        OR (is_read = 1 AND read_at IS NOT NULL)
      ),
      CONSTRAINT fk_notifications_recipient FOREIGN KEY (recipient_user_id)
        REFERENCES users (id) ON DELETE CASCADE,
      CONSTRAINT fk_notifications_actor FOREIGN KEY (actor_user_id)
        REFERENCES users (id) ON DELETE SET NULL,
      INDEX idx_notifications_recipient_unread (recipient_user_id, is_read, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
};

exports.down = async function down(knex) {
  await knex.schema.raw('DROP TABLE IF EXISTS notifications');
};
