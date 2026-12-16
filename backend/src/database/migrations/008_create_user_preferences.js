/**
 * Migration 008 — User Preferences
 *
 * Stores persistent per-user interface and task display preferences.
 * Timezone remains in users.timezone (Migration 001).
 */

exports.up = async function up(knex) {
  await knex.schema.raw(`
    CREATE TABLE user_preferences (
      user_id BIGINT UNSIGNED NOT NULL,
      theme ENUM('system', 'light', 'dark') NOT NULL DEFAULT 'system',
      language VARCHAR(10) NOT NULL DEFAULT 'en',
      default_task_view ENUM('list', 'board') NOT NULL DEFAULT 'list',
      default_task_sort ENUM('due_date', 'priority', 'created_at')
        NOT NULL DEFAULT 'due_date',
      tasks_per_page SMALLINT UNSIGNED NOT NULL DEFAULT 20,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
        ON UPDATE CURRENT_TIMESTAMP(3),
      CONSTRAINT pk_user_preferences PRIMARY KEY (user_id),
      CONSTRAINT chk_user_preferences_tasks_per_page
        CHECK (tasks_per_page IN (10, 20, 50, 100)),
      CONSTRAINT fk_user_preferences_user FOREIGN KEY (user_id)
        REFERENCES users (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
};

exports.down = async function down(knex) {
  await knex.schema.raw('DROP TABLE IF EXISTS user_preferences');
};
