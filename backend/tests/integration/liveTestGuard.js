const crypto = require('node:crypto');

const EXPECTED_LIVE_DATABASE = 'smarttask_test';
const ROLLBACK_SENTINEL = Symbol('SMARTTASK_LIVE_TEST_OUTER_ROLLBACK');

/**
 * Fails closed unless all explicit opt-in environment guards and resolved
 * configuration targets point exclusively to `smarttask_test`.
 */
function assertLiveTestEnvironmentGuards() {
  if (process.env.SMARTTASK_LIVE_DB_TEST !== '1') {
    throw new Error(
      'Guard failed: SMARTTASK_LIVE_DB_TEST must equal "1" to run live MySQL integration tests.',
    );
  }

  if (process.env.NODE_ENV !== 'test') {
    throw new Error(
      'Guard failed: process.env.NODE_ENV must equal "test" to run live MySQL integration tests.',
    );
  }

  // Require env and knexfile only after verifying opt-in flags.
  const { env } = require('../../src/config/env');
  const knexConfig = require('../../knexfile');

  if (env.nodeEnv !== 'test') {
    throw new Error(
      `Guard failed: resolved env.nodeEnv must be "test" (received "${env.nodeEnv}").`,
    );
  }

  if (env.db.name !== EXPECTED_LIVE_DATABASE) {
    throw new Error(
      `Guard failed: resolved env.db.name must be "${EXPECTED_LIVE_DATABASE}" (received "${env.db.name}").`,
    );
  }

  const testDbConfigName = knexConfig?.test?.connection?.database;
  if (testDbConfigName !== EXPECTED_LIVE_DATABASE) {
    throw new Error(
      `Guard failed: knexfile.test connection.database must be "${EXPECTED_LIVE_DATABASE}" (received "${String(testDbConfigName)}").`,
    );
  }

  return { env, knexConfig };
}

/**
 * Acquires the configured test Knex handle and verifies at the MySQL server
 * session level that the connected schema is strictly `smarttask_test`.
 */
async function verifyLiveTestDatabase() {
  assertLiveTestEnvironmentGuards();
  const { getDb, destroyDb } = require('../../src/database/knex');
  const db = getDb();

  const [rows] = await db.raw('SELECT DATABASE() AS databaseName');
  const databaseName = rows?.[0]?.databaseName || null;

  if (databaseName !== EXPECTED_LIVE_DATABASE) {
    await destroyDb();
    throw new Error(
      `Guard failed: connected MySQL DATABASE() is "${String(databaseName)}", expected "${EXPECTED_LIVE_DATABASE}". Aborting.`,
    );
  }

  return db;
}

/**
 * Executes `work(trx)` inside a top-level MySQL REPEATABLE READ transaction
 * and forces a full ROLLBACK in every outcome so no test fixtures or mutations
 * persist in `smarttask_test`.
 *
 * Inner calls to `withRepeatableReadTransaction(..., trx)` execute as MySQL
 * SAVEPOINTs inside this outer transaction (`knex/lib/execution/transaction.js`
 * uses SAVEPOINT when `client.transacting === true`).
 */
async function withRolledBackTestTransaction(db, work) {
  let capturedResult;
  let callbackCompleted = false;

  try {
    await db.transaction(
      async (trx) => {
        capturedResult = await work(trx);
        callbackCompleted = true;
        throw ROLLBACK_SENTINEL;
      },
      {
        isolationLevel: 'repeatable read',
      },
    );
  } catch (error) {
    if (error === ROLLBACK_SENTINEL && callbackCompleted) {
      return capturedResult;
    }
    throw error;
  }

  throw new Error('Expected outer test transaction to roll back via sentinel.');
}

function buildRunPrefix(tag = 'phase3a') {
  const randomSuffix = crypto.randomBytes(4).toString('hex');
  return `${tag}_${Date.now()}_${randomSuffix}`;
}

/**
 * Creates completely isolated test users, active/archived teams, and team
 * memberships inside the active rolled-back transaction `trx`.
 */
async function seedPhase3AFixtures(trx, prefix = buildRunPrefix()) {
  const now = new Date();

  async function insertUser({
    suffix,
    displayName,
    accountRole = 'standard_user',
    accountStatus = 'active',
  }) {
    const username = `${prefix}_${suffix}`.slice(0, 64);
    const email = `${username}@example.test`.slice(0, 255);

    const [id] = await trx('users').insert({
      email,
      username,
      display_name: displayName,
      password_hash: null,
      account_role: accountRole,
      account_status: accountStatus,
      email_verified: 1,
      email_verified_at: now,
      timezone: 'UTC',
      onboarding_completed_at: now,
    });

    return {
      userId: Number(id),
      username,
      actor: {
        id: Number(id),
        accountRole,
        accountStatus,
        emailVerified: true,
        timezone: 'UTC',
      },
    };
  }

  const owner = await insertUser({ suffix: 'owner', displayName: 'Test Owner' });
  const leader = await insertUser({ suffix: 'leader', displayName: 'Test Leader' });
  const alice = await insertUser({ suffix: 'alice', displayName: 'Alice Member' });
  const removedMember = await insertUser({
    suffix: 'removed',
    displayName: 'Removed Member',
  });
  const leftMember = await insertUser({ suffix: 'left', displayName: 'Left Member' });
  const sysAdmin = await insertUser({
    suffix: 'sysadmin',
    displayName: 'System Admin',
    accountRole: 'system_admin',
  });

  const activeTeamSlug = `${prefix.replace(/_/g, '-')}-active`.slice(0, 160);
  const archivedTeamSlug = `${prefix.replace(/_/g, '-')}-arch`.slice(0, 160);

  const [activeTeamIdRaw] = await trx('teams').insert({
    name: `Live Test Team ${prefix}`,
    slug: activeTeamSlug,
    owner_user_id: owner.userId,
    timezone: 'UTC',
    status: 'active',
    created_by: owner.userId,
    archived_at: null,
  });
  const activeTeamId = Number(activeTeamIdRaw);

  const [archivedTeamIdRaw] = await trx('teams').insert({
    name: `Archived Live Team ${prefix}`,
    slug: archivedTeamSlug,
    owner_user_id: owner.userId,
    timezone: 'UTC',
    status: 'archived',
    created_by: owner.userId,
    archived_at: now,
  });
  const archivedTeamId = Number(archivedTeamIdRaw);

  async function addTeamMembership({
    teamId,
    userId,
    teamRole = 'team_member',
    status = 'active',
  }) {
    const [id] = await trx('team_memberships').insert({
      team_id: teamId,
      user_id: userId,
      team_role: teamRole,
      status,
      added_by: leader.userId,
      removed_at: status === 'active' ? null : now,
      removed_by: status === 'active' ? null : leader.userId,
      removal_reason: status === 'active' ? null : `seed_${status}`,
    });
    return Number(id);
  }

  const ownerMembershipId = await addTeamMembership({
    teamId: activeTeamId,
    userId: owner.userId,
    teamRole: 'team_member',
    status: 'active',
  });
  const leaderMembershipId = await addTeamMembership({
    teamId: activeTeamId,
    userId: leader.userId,
    teamRole: 'team_leader',
    status: 'active',
  });
  const aliceMembershipId = await addTeamMembership({
    teamId: activeTeamId,
    userId: alice.userId,
    teamRole: 'team_member',
    status: 'active',
  });
  const removedTeamMembershipId = await addTeamMembership({
    teamId: activeTeamId,
    userId: removedMember.userId,
    teamRole: 'team_member',
    status: 'removed',
  });
  const leftTeamMembershipId = await addTeamMembership({
    teamId: activeTeamId,
    userId: leftMember.userId,
    teamRole: 'team_member',
    status: 'left',
  });
  await addTeamMembership({
    teamId: archivedTeamId,
    userId: leader.userId,
    teamRole: 'team_leader',
    status: 'active',
  });

  return {
    prefix,
    now,
    users: {
      owner,
      leader,
      alice,
      removedMember,
      leftMember,
      sysAdmin,
    },
    teams: {
      activeTeamId,
      activeTeamSlug,
      archivedTeamId,
      archivedTeamSlug,
    },
    teamMembershipIds: {
      ownerMembershipId,
      leaderMembershipId,
      aliceMembershipId,
      removedTeamMembershipId,
      leftTeamMembershipId,
    },
  };
}

module.exports = {
  EXPECTED_LIVE_DATABASE,
  assertLiveTestEnvironmentGuards,
  buildRunPrefix,
  seedPhase3AFixtures,
  verifyLiveTestDatabase,
  withRolledBackTestTransaction,
};
