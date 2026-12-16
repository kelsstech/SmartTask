const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const migration007 = require('../src/database/migrations/007_create_notifications');

const MIGRATIONS_DIR = path.resolve(__dirname, '../src/database/migrations');
const MIGRATION_001_PATH = path.join(
  MIGRATIONS_DIR,
  '001_create_identity_and_auth.js',
);
const MIGRATION_007_PATH = path.join(
  MIGRATIONS_DIR,
  '007_create_notifications.js',
);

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
 * invariants declared for `notifications` and `users(id)` without connecting to MySQL.
 */
function createNotificationSchemaHarness({ users = [] } = {}) {
  const state = {
    users: new Map(users.map((u) => [u.id, { ...u }])),
    notifications: [],
    nextId: 1,
  };

  function insertNotification(input) {
    const row = {
      id: input.id ?? state.nextId++,
      recipient_user_id: input.recipient_user_id,
      actor_user_id: input.actor_user_id ?? null,
      notification_type: input.notification_type,
      entity_type: input.entity_type,
      entity_id: input.entity_id,
      idempotency_key: input.idempotency_key,
      title: input.title,
      body: input.body,
      is_read: input.is_read ?? 0,
      read_at: input.read_at ?? null,
      created_at: input.created_at ?? '2026-12-14T00:00:00.000Z',
    };

    const notNullStrings = [
      'notification_type',
      'entity_type',
      'idempotency_key',
      'title',
      'body',
    ];
    for (const field of notNullStrings) {
      if (typeof row[field] !== 'string') {
        throw new Error(`Column '${field}' cannot be null.`);
      }
    }

    if (
      typeof row.recipient_user_id !== 'number' ||
      row.recipient_user_id <= 0
    ) {
      throw new Error("Column 'recipient_user_id' cannot be null.");
    }
    if (typeof row.entity_id !== 'number' || row.entity_id <= 0) {
      throw new Error("Column 'entity_id' cannot be null.");
    }
    if (
      row.notification_type.length > 64 ||
      row.entity_type.length > 64 ||
      row.idempotency_key.length > 128 ||
      row.title.length > 200
    ) {
      throw new Error('Data too long for column.');
    }

    // chk_notifications_is_read
    if (row.is_read !== 0 && row.is_read !== 1) {
      throw new Error('CHECK constraint chk_notifications_is_read violated.');
    }

    // chk_notifications_read_state
    const readStateOk =
      (row.is_read === 0 && row.read_at === null) ||
      (row.is_read === 1 && row.read_at !== null);
    if (!readStateOk) {
      throw new Error('CHECK constraint chk_notifications_read_state violated.');
    }

    // fk_notifications_recipient
    if (!state.users.has(row.recipient_user_id)) {
      throw new Error(
        'Foreign key constraint fails: fk_notifications_recipient',
      );
    }

    // fk_notifications_actor
    if (row.actor_user_id !== null && !state.users.has(row.actor_user_id)) {
      throw new Error('Foreign key constraint fails: fk_notifications_actor');
    }

    // uq_notifications_recipient_idempotency
    const duplicate = state.notifications.some(
      (n) =>
        n.recipient_user_id === row.recipient_user_id &&
        n.idempotency_key === row.idempotency_key,
    );
    if (duplicate) {
      throw new Error(
        'Duplicate entry for key uq_notifications_recipient_idempotency',
      );
    }

    state.notifications.push(row);
    return row;
  }

  function updateReadState(notificationId, { is_read, read_at }) {
    const row = state.notifications.find((n) => n.id === notificationId);
    if (!row) {
      throw new Error('Notification not found.');
    }
    if (is_read !== 0 && is_read !== 1) {
      throw new Error('CHECK constraint chk_notifications_is_read violated.');
    }
    const readStateOk =
      (is_read === 0 && read_at === null) ||
      (is_read === 1 && read_at !== null);
    if (!readStateOk) {
      throw new Error('CHECK constraint chk_notifications_read_state violated.');
    }
    row.is_read = is_read;
    row.read_at = read_at;
    return row;
  }

  function deleteUserCascadeAndSetNull(userId) {
    if (!state.users.has(userId)) {
      throw new Error('User not found.');
    }
    state.users.delete(userId);
    // fk_notifications_recipient ON DELETE CASCADE
    state.notifications = state.notifications.filter(
      (n) => n.recipient_user_id !== userId,
    );
    // fk_notifications_actor ON DELETE SET NULL
    for (const notification of state.notifications) {
      if (notification.actor_user_id === userId) {
        notification.actor_user_id = null;
      }
    }
  }

  return {
    state,
    insertNotification,
    updateReadState,
    deleteUserCascadeAndSetNull,
  };
}

test('Migration 007 emits exact canonical forward DDL and reverse rollback order', async () => {
  const { knex: upKnex, statements: upSql } = createMockKnexCollector();
  await migration007.up(upKnex);

  assert.equal(upSql.length, 1);
  assert.match(upSql[0], /^CREATE TABLE notifications\b/i);

  const { knex: downKnex, statements: downSql } = createMockKnexCollector();
  await migration007.down(downKnex);

  assert.deepEqual(downSql, ['DROP TABLE IF EXISTS notifications']);
});

test('Migration 007 matches canonical columns, nullability, indexes, uniqueness, and MySQL 8.0.46 Error 3823 compatibility', () => {
  const ddl = fs.readFileSync(MIGRATION_007_PATH, 'utf8');

  // Engine, charset, identifiers, and timestamps matching 001-006
  assert.match(
    ddl,
    /ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci/,
  );
  assert.match(ddl, /id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,/);
  assert.match(ddl, /recipient_user_id BIGINT UNSIGNED NOT NULL,/);
  assert.match(ddl, /actor_user_id BIGINT UNSIGNED NULL,/);
  assert.match(ddl, /notification_type VARCHAR\(64\) NOT NULL,/);
  assert.match(ddl, /entity_type VARCHAR\(64\) NOT NULL,/);
  assert.match(ddl, /entity_id BIGINT UNSIGNED NOT NULL,/);
  assert.match(ddl, /idempotency_key VARCHAR\(128\) NOT NULL,/);
  assert.match(ddl, /title VARCHAR\(200\) NOT NULL,/);
  assert.match(ddl, /body TEXT NOT NULL,/);
  assert.match(ddl, /is_read TINYINT\(1\) NOT NULL DEFAULT 0,/);
  assert.match(ddl, /read_at DATETIME\(3\) NULL,/);
  assert.match(
    ddl,
    /created_at DATETIME\(3\) NOT NULL DEFAULT CURRENT_TIMESTAMP\(3\),/,
  );

  // Primary key, unique constraint, CHECK constraints, foreign keys, and index
  assert.match(ddl, /CONSTRAINT pk_notifications PRIMARY KEY \(id\),/);
  assert.match(
    ddl,
    /CONSTRAINT uq_notifications_recipient_idempotency UNIQUE \(recipient_user_id, idempotency_key\),/,
  );
  assert.match(
    ddl,
    /CONSTRAINT chk_notifications_is_read CHECK \(is_read IN \(0, 1\)\),/,
  );
  assert.match(
    ddl,
    /CONSTRAINT chk_notifications_read_state CHECK \(\s*\(is_read = 0 AND read_at IS NULL\)\s*OR \(is_read = 1 AND read_at IS NOT NULL\)\s*\),/,
  );
  assert.match(
    ddl,
    /CONSTRAINT fk_notifications_recipient FOREIGN KEY \(recipient_user_id\)\s+REFERENCES users \(id\) ON DELETE CASCADE,/,
  );
  assert.match(
    ddl,
    /CONSTRAINT fk_notifications_actor FOREIGN KEY \(actor_user_id\)\s+REFERENCES users \(id\) ON DELETE SET NULL,/,
  );
  assert.match(
    ddl,
    /INDEX idx_notifications_recipient_unread \(recipient_user_id, is_read, created_at\)/,
  );

  // Verify no triggers or extra unapproved columns are introduced
  assert.equal(/CREATE\s+TRIGGER/i.test(ddl), false);
  assert.equal(/\bteam_id\b/.test(ddl), false);
  assert.equal(/\bproject_id\b/.test(ddl), false);
  assert.equal(/\btask_id\b/.test(ddl), false);

  // Error 3823 invariant: neither recipient_user_id nor actor_user_id appears in CHECK clauses
  const checkSectionStart = ddl.indexOf('CONSTRAINT chk_notifications_');
  const fkSectionStart = ddl.indexOf('CONSTRAINT fk_notifications_recipient');
  assert.notEqual(checkSectionStart, -1);
  assert.ok(fkSectionStart > checkSectionStart);
  const checkSection = ddl.slice(checkSectionStart, fkSectionStart);
  assert.equal(/\brecipient_user_id\b/.test(checkSection), false);
  assert.equal(/\bactor_user_id\b/.test(checkSection), false);
});

test('Migration 007 is sequentially ordered and schema-compatible with Migrations 001-006', () => {
  const migrationFiles = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.js'))
    .sort();

  assert.deepEqual(migrationFiles, [
    '001_create_identity_and_auth.js',
    '002_create_workspaces_teams_delegations_and_outbox.js',
    '003_create_gmail_sender_credentials.js',
    '004_create_projects_and_membership_history.js',
    '005_create_tasks_assignments_dependencies_and_events.js',
    '006_create_requests_approvals_and_audit.js',
    '007_create_notifications.js',
    '008_create_user_preferences.js',
  ]);

  const migration001Source = fs.readFileSync(MIGRATION_001_PATH, 'utf8');
  const migration007Source = fs.readFileSync(MIGRATION_007_PATH, 'utf8');

  // Verify referenced users.id column type matches BIGINT UNSIGNED
  assert.match(
    migration001Source,
    /CREATE TABLE users[\s\S]*?id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,/,
  );
  assert.match(
    migration007Source,
    /recipient_user_id BIGINT UNSIGNED NOT NULL,/,
  );
  assert.match(
    migration007Source,
    /actor_user_id BIGINT UNSIGNED NULL,/,
  );
});

test('notifications enforces per-recipient idempotency, read-state CHECKs, and FK CASCADE/SET NULL behavior', () => {
  const harness = createNotificationSchemaHarness({
    users: [{ id: 1 }, { id: 2 }],
  });

  // Valid unread notification for recipient 1 triggered by actor 2
  const n1 = harness.insertNotification({
    recipient_user_id: 1,
    actor_user_id: 2,
    notification_type: 'task_assigned',
    entity_type: 'task',
    entity_id: 42,
    idempotency_key: 'task_assigned:42:v1',
    title: 'New task assigned',
    body: 'You were assigned to Finish API contract review.',
  });
  assert.equal(n1.is_read, 0);
  assert.equal(n1.read_at, null);

  // Same idempotency_key is permitted for a different recipient
  const n2 = harness.insertNotification({
    recipient_user_id: 2,
    actor_user_id: null,
    notification_type: 'task_assigned',
    entity_type: 'task',
    entity_id: 42,
    idempotency_key: 'task_assigned:42:v1',
    title: 'Task assignment alert',
    body: 'System copy for second recipient.',
  });
  assert.equal(n2.actor_user_id, null);

  // Duplicate (recipient_user_id, idempotency_key) must fail uq_notifications_recipient_idempotency
  assert.throws(
    () =>
      harness.insertNotification({
        recipient_user_id: 1,
        actor_user_id: 2,
        notification_type: 'task_assigned',
        entity_type: 'task',
        entity_id: 42,
        idempotency_key: 'task_assigned:42:v1',
        title: 'Duplicate delivery',
        body: 'Should be deduplicated.',
      }),
    /uq_notifications_recipient_idempotency/,
  );

  // Read-state CHECK enforcement
  assert.throws(
    () =>
      harness.insertNotification({
        recipient_user_id: 1,
        actor_user_id: null,
        notification_type: 'request_approved',
        entity_type: 'task_request',
        entity_id: 7,
        idempotency_key: 'req_approved:7',
        title: 'Approved',
        body: 'Invalid read state.',
        is_read: 1,
        read_at: null,
      }),
    /chk_notifications_read_state/,
  );

  assert.throws(
    () =>
      harness.insertNotification({
        recipient_user_id: 1,
        actor_user_id: null,
        notification_type: 'request_approved',
        entity_type: 'task_request',
        entity_id: 7,
        idempotency_key: 'req_approved:7b',
        title: 'Approved',
        body: 'Invalid unread timestamp.',
        is_read: 0,
        read_at: '2026-12-14T00:01:00.000Z',
      }),
    /chk_notifications_read_state/,
  );

  assert.throws(
    () =>
      harness.insertNotification({
        recipient_user_id: 1,
        actor_user_id: null,
        notification_type: 'request_approved',
        entity_type: 'task_request',
        entity_id: 7,
        idempotency_key: 'req_approved:7c',
        title: 'Approved',
        body: 'Invalid is_read flag.',
        is_read: 2,
        read_at: null,
      }),
    /chk_notifications_is_read/,
  );

  // Valid transition to read state
  const readRow = harness.updateReadState(n1.id, {
    is_read: 1,
    read_at: '2026-12-14T00:05:00.000Z',
  });
  assert.equal(readRow.is_read, 1);
  assert.equal(readRow.read_at, '2026-12-14T00:05:00.000Z');

  // Unknown recipient/actor FKs fail
  assert.throws(
    () =>
      harness.insertNotification({
        recipient_user_id: 9999,
        actor_user_id: 1,
        notification_type: 'task_assigned',
        entity_type: 'task',
        entity_id: 42,
        idempotency_key: 'unknown_recipient',
        title: 'Invalid',
        body: 'Unknown recipient.',
      }),
    /fk_notifications_recipient/,
  );

  assert.throws(
    () =>
      harness.insertNotification({
        recipient_user_id: 1,
        actor_user_id: 9999,
        notification_type: 'task_assigned',
        entity_type: 'task',
        entity_id: 42,
        idempotency_key: 'unknown_actor',
        title: 'Invalid',
        body: 'Unknown actor.',
      }),
    /fk_notifications_actor/,
  );

  // Deleting user 2 cascades user 2's recipient notifications and sets actor_user_id=NULL on user 1's notification
  harness.deleteUserCascadeAndSetNull(2);
  assert.equal(harness.state.notifications.length, 1);
  assert.equal(harness.state.notifications[0].id, n1.id);
  assert.equal(harness.state.notifications[0].actor_user_id, null);
});
