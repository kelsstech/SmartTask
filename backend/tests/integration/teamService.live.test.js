const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const {
  assertLiveTestEnvironmentGuards,
  buildRunPrefix,
  verifyLiveTestDatabase,
  withRolledBackTestTransaction,
} = require('./liveTestGuard');

// Fail closed immediately if required live-test environment guards are missing.
assertLiveTestEnvironmentGuards();

const { destroyDb } = require('../../src/database/knex');
const {
  archiveTeam,
  createTeam,
  getTeamDetails,
  listTeamMembers,
  listTeams,
  updateTeam,
} = require('../../src/services/teamService');
const {
  acceptTeamInvitation,
  appointInitialTeamLeader,
  issueTeamInvitation,
  listTeamInvitations,
} = require('../../src/services/teamInvitationService');
const { changeTeamMemberRole } = require('../../src/services/teamMembershipService');
const { createProject } = require('../../src/services/projectService');
const { createTeamTask } = require('../../src/services/collaborativeTaskService');
const { decryptOutboxPayload } = require('../../src/services/outboxService');

let db = null;

test.before(async () => {
  db = await verifyLiveTestDatabase();
});

test.after(async () => {
  await destroyDb();
});

function isMysqlDuplicateError(err) {
  return Boolean(err && (err.errno === 1062 || err.code === 'ER_DUP_ENTRY'));
}

function isMysqlCheckConstraintError(err) {
  return Boolean(
    err && (err.errno === 3819 || err.code === 'ER_CHECK_CONSTRAINT_VIOLATED'),
  );
}

function isMysqlForeignKeyError(err) {
  return Boolean(
    err &&
      (err.errno === 1452 ||
        err.errno === 1216 ||
        err.code === 'ER_NO_REFERENCED_ROW_2' ||
        err.code === 'ER_NO_REFERENCED_ROW'),
  );
}

function createEphemeralOutboxSecurityConfig() {
  return {
    outboxEncryptionKeys: { 1: crypto.randomBytes(24).toString('hex') },
    outboxActiveKeyVersion: '1',
  };
}

function extractRawTokenFromOutboxRow(outboxRow, securityConfig) {
  const decrypted = decryptOutboxPayload(
    {
      emailType: 'team_invitation',
      recipientEmail: outboxRow.recipient_email,
      storedPayload: outboxRow.encrypted_payload,
    },
    securityConfig,
  );
  return new URL(decrypted.invitationUrl).searchParams.get('token');
}

/**
 * Wraps `trx` so inner `withRepeatableReadTransaction` calls create MySQL
 * savepoints while inserts into `failingTableName` reject cleanly without
 * breaking preceding Knex `.select()` chains on the same table.
 */
function createTableInsertFailingDbOverride(trx, failingTableName, injectedError) {
  return {
    transaction(callback, config) {
      return trx.transaction(async (savepointTrx) => {
        const proxyTrx = Object.assign(
          (tableName) => {
            const queryBuilder = savepointTrx(tableName);
            if (tableName === failingTableName) {
              queryBuilder.insert = () => Promise.reject(injectedError);
            }
            return queryBuilder;
          },
          {
            raw: (...args) => savepointTrx.raw(...args),
            fn: savepointTrx.fn,
          },
        );
        return callback(proxyTrx);
      }, config);
    },
  };
}

/**
 * Wraps `trx` so inner `withRepeatableReadTransaction` calls create MySQL
 * savepoints while inserts into `team_membership_events` fail, verifying atomic
 * rollback of team and membership writes.
 */
function createMembershipEventFailingDbOverride(trx, injectedError) {
  return {
    transaction(callback, config) {
      return trx.transaction(async (savepointTrx) => {
        const proxyTrx = Object.assign(
          (tableName) => {
            if (tableName === 'team_membership_events') {
              return {
                insert() {
                  return Promise.reject(injectedError);
                },
              };
            }
            return savepointTrx(tableName);
          },
          {
            raw: (...args) => savepointTrx.raw(...args),
            fn: savepointTrx.fn,
          },
        );
        return callback(proxyTrx);
      }, config);
    },
  };
}

/**
 * Seeds completely isolated user accounts inside the rolled-back `trx`.
 * Never reads or alters existing accounts or personal records.
 */
async function seedIsolatedUsers(trx, prefix) {
  const now = new Date();

  async function insertUser({
    suffix,
    displayName,
    accountRole = 'standard_user',
    timezone = 'UTC',
  }) {
    const username = `${prefix}_${suffix}`.slice(0, 64);
    const email = `${username}@example.test`.slice(0, 255);

    const [id] = await trx('users').insert({
      email,
      username,
      display_name: displayName,
      password_hash: null,
      account_role: accountRole,
      account_status: 'active',
      email_verified: 1,
      email_verified_at: now,
      timezone,
      onboarding_completed_at: now,
    });

    const userId = Number(id);
    return {
      userId,
      username,
      email,
      displayName,
      actor: {
        id: userId,
        accountRole,
        accountStatus: 'active',
        emailVerified: true,
        timezone,
      },
    };
  }

  return {
    now,
    creator: await insertUser({
      suffix: 'creator',
      displayName: 'Team Creator',
      timezone: 'Asia/Manila',
    }),
    memberOne: await insertUser({
      suffix: 'member1',
      displayName: 'Active Member',
    }),
    removedMember: await insertUser({
      suffix: 'removed',
      displayName: 'Removed Member',
    }),
    leftMember: await insertUser({
      suffix: 'left',
      displayName: 'Left Member',
    }),
    outsider: await insertUser({
      suffix: 'outsider',
      displayName: 'Other Team User',
    }),
    sysAdmin: await insertUser({
      suffix: 'sysadmin',
      displayName: 'System Admin',
      accountRole: 'system_admin',
    }),
  };
}

test('Live MySQL (smarttask_test): Database identity is smarttask_test and createTeam assigns Team Owner and initial team_member with membership event', async () => {
  const prefix = buildRunPrefix('t1c6_create');

  await withRolledBackTestTransaction(db, async (trx) => {
    const [dbRows] = await trx.raw('SELECT DATABASE() AS databaseName');
    assert.equal(dbRows?.[0]?.databaseName, 'smarttask_test');

    const users = await seedIsolatedUsers(trx, prefix);

    const created = await createTeam(
      {
        actorUser: users.creator.actor,
        payload: {
          name: `  ${prefix} Engineering Core  `,
          // Spoofed ownership or role fields must be ignored
          ownerUserId: users.outsider.userId,
          teamRole: 'team_leader',
        },
      },
      { dbOverride: trx },
    );

    assert.equal(created.ok, true);
    assert.equal(created.status, 201);
    assert.equal(created.team.name, `${prefix} Engineering Core`);
    assert.equal(created.team.ownerUserId, users.creator.userId);
    assert.equal(created.team.createdBy, users.creator.userId);
    assert.equal(created.team.timezone, 'Asia/Manila');
    assert.equal(created.team.status, 'active');
    assert.equal(created.team.archivedAt, null);
    assert.ok(created.team.membership);
    assert.equal(created.team.membership.teamRole, 'team_member');
    assert.equal(created.team.membership.status, 'active');
    assert.equal(created.team.membership.isOwner, true);
    assert.equal(created.team.membership.isTeamLeader, false);

    // Verify persisted rows in MySQL
    const dbTeam = await trx('teams').where({ id: created.team.id }).first();
    assert.ok(dbTeam);
    assert.equal(Number(dbTeam.owner_user_id), users.creator.userId);
    assert.equal(Number(dbTeam.created_by), users.creator.userId);
    assert.equal(dbTeam.status, 'active');

    const dbMemberships = await trx('team_memberships').where({
      team_id: created.team.id,
    });
    assert.equal(dbMemberships.length, 1);
    assert.equal(Number(dbMemberships[0].user_id), users.creator.userId);
    assert.equal(dbMemberships[0].team_role, 'team_member');
    assert.equal(dbMemberships[0].status, 'active');

    const dbEvents = await trx('team_membership_events').where({
      team_id: created.team.id,
    });
    assert.equal(dbEvents.length, 1);
    assert.equal(Number(dbEvents[0].team_membership_id), Number(dbMemberships[0].id));
    assert.equal(dbEvents[0].event_type, 'added');
    assert.equal(dbEvents[0].previous_role, null);
    assert.equal(dbEvents[0].new_role, 'team_member');
    assert.equal(dbEvents[0].new_status, 'active');
    assert.equal(Number(dbEvents[0].actor_user_id), users.creator.userId);
    assert.equal(dbEvents[0].reason, 'team_created');
  });
});

test('Live MySQL (smarttask_test): Explicit slug collisions return 409 SLUG_TAKEN and omitted duplicate names allocate unique suffixed slugs', async () => {
  const prefix = buildRunPrefix('t1c6_slug');

  await withRolledBackTestTransaction(db, async (trx) => {
    const users = await seedIsolatedUsers(trx, prefix);
    const customSlug = `${prefix}-alpha-team`.toLowerCase().replace(/_/g, '-');

    const firstRes = await createTeam(
      {
        actorUser: users.creator.actor,
        payload: {
          name: `${prefix} Alpha Team`,
          slug: customSlug,
          timezone: 'UTC',
        },
      },
      { dbOverride: trx },
    );
    assert.equal(firstRes.ok, true);
    assert.equal(firstRes.team.slug, customSlug);

    // Explicit duplicate slug must fail with 409 SLUG_TAKEN
    const dupExplicitRes = await createTeam(
      {
        actorUser: users.outsider.actor,
        payload: {
          name: `${prefix} Different Name`,
          slug: customSlug,
        },
      },
      { dbOverride: trx },
    );
    assert.equal(dupExplicitRes.ok, false);
    assert.equal(dupExplicitRes.status, 409);
    assert.equal(dupExplicitRes.code, 'SLUG_TAKEN');

    // Auto-generated slug collision must allocate a unique 6-hex suffix
    const autoName = `${prefix} Auto Name`;
    const autoFirst = await createTeam(
      {
        actorUser: users.creator.actor,
        payload: { name: autoName },
      },
      { dbOverride: trx },
    );
    assert.equal(autoFirst.ok, true);

    const autoSecond = await createTeam(
      {
        actorUser: users.outsider.actor,
        payload: { name: autoName },
      },
      { dbOverride: trx },
    );
    assert.equal(autoSecond.ok, true);
    assert.notEqual(autoSecond.team.slug, autoFirst.team.slug);
    assert.match(autoSecond.team.slug, new RegExp(`^${autoFirst.team.slug}-[0-9a-f]{6}$`));
  });
});

test('Live MySQL (smarttask_test): Team listing, details, active member listing, cross-team isolation, inactive membership rejection, and archived handling', async () => {
  const prefix = buildRunPrefix('t1c6_access');

  await withRolledBackTestTransaction(db, async (trx) => {
    const users = await seedIsolatedUsers(trx, prefix);

    // Team A created by creator (initially owner + team_member)
    const teamARes = await createTeam(
      {
        actorUser: users.creator.actor,
        payload: { name: `${prefix} Team Alpha`, timezone: 'UTC' },
      },
      { dbOverride: trx },
    );
    assert.equal(teamARes.ok, true);
    const teamAId = teamARes.team.id;

    // Seed one active team_leader, one removed member, and one left member in Team A
    await trx('team_memberships').insert([
      {
        team_id: teamAId,
        user_id: users.memberOne.userId,
        team_role: 'team_leader',
        status: 'active',
        added_by: users.creator.userId,
        removed_at: null,
        removed_by: null,
        removal_reason: null,
      },
      {
        team_id: teamAId,
        user_id: users.removedMember.userId,
        team_role: 'team_member',
        status: 'removed',
        added_by: users.creator.userId,
        removed_at: users.now,
        removed_by: users.creator.userId,
        removal_reason: 'seed_removed',
      },
      {
        team_id: teamAId,
        user_id: users.leftMember.userId,
        team_role: 'team_member',
        status: 'left',
        added_by: users.creator.userId,
        removed_at: users.now,
        removed_by: users.leftMember.userId,
        removal_reason: 'seed_left',
      },
    ]);

    // Team B owned by outsider (completely separate private team)
    const teamBRes = await createTeam(
      {
        actorUser: users.outsider.actor,
        payload: { name: `${prefix} Team Beta`, timezone: 'UTC' },
      },
      { dbOverride: trx },
    );
    assert.equal(teamBRes.ok, true);
    const teamBId = teamBRes.team.id;

    // Archived Team C where creator holds an active membership row
    const teamCSlug = `${prefix}-archived-team`.toLowerCase().replace(/_/g, '-');
    const [teamCIdRaw] = await trx('teams').insert({
      name: `${prefix} Archived Team`,
      slug: teamCSlug,
      owner_user_id: users.creator.userId,
      timezone: 'UTC',
      status: 'archived',
      created_by: users.creator.userId,
      archived_at: users.now,
    });
    const teamCId = Number(teamCIdRaw);
    await trx('team_memberships').insert({
      team_id: teamCId,
      user_id: users.creator.userId,
      team_role: 'team_leader',
      status: 'active',
      added_by: users.creator.userId,
      removed_at: null,
      removed_by: null,
      removal_reason: null,
    });

    // 1. listTeams returns only active teams with active membership (never archived Team C or Team B)
    const creatorList = await listTeams(
      { actorUser: users.creator.actor },
      { dbOverride: trx },
    );
    assert.equal(creatorList.ok, true);
    assert.deepEqual(
      creatorList.teams.map((t) => t.id),
      [teamAId],
    );
    assert.equal(creatorList.teams[0].membership.isOwner, true);
    assert.equal(creatorList.teams[0].membership.isTeamLeader, false);

    const memberOneList = await listTeams(
      { actorUser: users.memberOne.actor },
      { dbOverride: trx },
    );
    assert.equal(memberOneList.ok, true);
    assert.deepEqual(
      memberOneList.teams.map((t) => t.id),
      [teamAId],
    );
    assert.equal(memberOneList.teams[0].membership.isOwner, false);
    assert.equal(memberOneList.teams[0].membership.isTeamLeader, true);

    // 2. Removed, left, and System Admin users see zero private teams in listTeams
    for (const nonMemberActor of [
      users.removedMember.actor,
      users.leftMember.actor,
      users.sysAdmin.actor,
    ]) {
      const res = await listTeams(
        { actorUser: nonMemberActor },
        { dbOverride: trx },
      );
      assert.equal(res.ok, true);
      assert.deepEqual(res.teams, []);
    }

    // 3. Cross-team outsider, removed/left members, and System Admin are denied getTeamDetails & listTeamMembers for Team A
    for (const deniedActor of [
      users.outsider.actor,
      users.removedMember.actor,
      users.leftMember.actor,
      users.sysAdmin.actor,
    ]) {
      const detailsDenied = await getTeamDetails(
        { actorUser: deniedActor, teamId: teamAId },
        { dbOverride: trx },
      );
      assert.equal(detailsDenied.ok, false);
      assert.equal(detailsDenied.status, 403);
      assert.equal(detailsDenied.code, 'FORBIDDEN');

      const membersDenied = await listTeamMembers(
        { actorUser: deniedActor, teamId: teamAId },
        { dbOverride: trx },
      );
      assert.equal(membersDenied.ok, false);
      assert.equal(membersDenied.status, 403);
      assert.equal(membersDenied.code, 'FORBIDDEN');
    }

    // Creator cannot access Team B either
    const crossTeamDenied = await getTeamDetails(
      { actorUser: users.creator.actor, teamId: teamBId },
      { dbOverride: trx },
    );
    assert.equal(crossTeamDenied.ok, false);
    assert.equal(crossTeamDenied.status, 403);

    // Nonexistent team returns 404 TEAM_NOT_FOUND
    const missingTeam = await getTeamDetails(
      { actorUser: users.creator.actor, teamId: 999999999 },
      { dbOverride: trx },
    );
    assert.equal(missingTeam.ok, false);
    assert.equal(missingTeam.status, 404);
    assert.equal(missingTeam.code, 'TEAM_NOT_FOUND');

    // Archived team returns 409 TEAM_ARCHIVED for active members and 403 FORBIDDEN for non-members
    const archivedDetails = await getTeamDetails(
      { actorUser: users.creator.actor, teamId: teamCId },
      { dbOverride: trx },
    );
    assert.equal(archivedDetails.ok, false);
    assert.equal(archivedDetails.status, 409);
    assert.equal(archivedDetails.code, 'TEAM_ARCHIVED');

    const archivedOutsider = await getTeamDetails(
      { actorUser: users.outsider.actor, teamId: teamCId },
      { dbOverride: trx },
    );
    assert.equal(archivedOutsider.ok, false);
    assert.equal(archivedOutsider.status, 403);

    // 4. Active member reads Team A details and active member list cleanly (safe fields only)
    const teamADetails = await getTeamDetails(
      { actorUser: users.memberOne.actor, teamId: teamAId },
      { dbOverride: trx },
    );
    assert.equal(teamADetails.ok, true);
    assert.equal(teamADetails.status, 200);
    assert.equal(teamADetails.team.id, teamAId);
    assert.equal(teamADetails.team.ownerUserId, users.creator.userId);
    assert.equal(teamADetails.team.membership.teamRole, 'team_leader');

    const teamAMembers = await listTeamMembers(
      { actorUser: users.creator.actor, teamId: teamAId },
      { dbOverride: trx },
    );
    assert.equal(teamAMembers.ok, true);
    assert.equal(teamAMembers.status, 200);
    assert.equal(teamAMembers.teamId, teamAId);
    assert.equal(teamAMembers.members.length, 2);

    const creatorRow = teamAMembers.members.find(
      (m) => m.userId === users.creator.userId,
    );
    const leaderRow = teamAMembers.members.find(
      (m) => m.userId === users.memberOne.userId,
    );
    assert.ok(creatorRow);
    assert.ok(leaderRow);
    assert.equal(creatorRow.isOwner, true);
    assert.equal(creatorRow.isTeamLeader, false);
    assert.equal(leaderRow.isOwner, false);
    assert.equal(leaderRow.isTeamLeader, true);
    assert.equal('email' in creatorRow, false);
    assert.equal('password_hash' in creatorRow, false);
  });
});

test('Live MySQL (smarttask_test): MySQL unique, check, foreign-key constraints and inner savepoint rollback enforce team integrity', async () => {
  const prefix = buildRunPrefix('t1c6_constraints');

  await withRolledBackTestTransaction(db, async (trx) => {
    const users = await seedIsolatedUsers(trx, prefix);

    // 1. Atomic rollback inside createTeam if team_membership_events insert fails
    const eventError = new Error('Injected team_membership_events failure');
    const failingDb = createMembershipEventFailingDbOverride(trx, eventError);
    const failedSlug = `${prefix}-rb-team`.toLowerCase().replace(/_/g, '-');

    await assert.rejects(
      () =>
        createTeam(
          {
            actorUser: users.creator.actor,
            payload: { name: `${prefix} Rollback Team`, slug: failedSlug },
          },
          { dbOverride: failingDb },
        ),
      (err) => err === eventError,
    );

    const leftoverTeam = await trx('teams').where({ slug: failedSlug });
    assert.equal(leftoverTeam.length, 0);

    // Seed a valid team via service for constraint tests
    const teamRes = await createTeam(
      {
        actorUser: users.creator.actor,
        payload: { name: `${prefix} Constraint Team` },
      },
      { dbOverride: trx },
    );
    assert.equal(teamRes.ok, true);
    const teamId = teamRes.team.id;

    // 2. uq_teams_slug prevents duplicate team slugs at DB level
    await assert.rejects(
      () =>
        trx.transaction((savepointTrx) =>
          savepointTrx('teams').insert({
            name: `${prefix} Duplicate Slug`,
            slug: teamRes.team.slug,
            owner_user_id: users.creator.userId,
            timezone: 'UTC',
            status: 'active',
            created_by: users.creator.userId,
            archived_at: null,
          }),
        ),
      isMysqlDuplicateError,
    );

    // 3. uq_tm_active_key prevents duplicate active memberships for same (team_id, user_id)
    await assert.rejects(
      () =>
        trx.transaction((savepointTrx) =>
          savepointTrx('team_memberships').insert({
            team_id: teamId,
            user_id: users.creator.userId,
            team_role: 'team_leader',
            status: 'active',
            added_by: users.creator.userId,
            removed_at: null,
          }),
        ),
      isMysqlDuplicateError,
    );

    // Inactive history rows ('removed') keep active_membership_key NULL so later rejoin insert succeeds
    await trx('team_memberships').insert({
      team_id: teamId,
      user_id: users.memberOne.userId,
      team_role: 'team_member',
      status: 'removed',
      added_by: users.creator.userId,
      removed_at: users.now,
      removed_by: users.creator.userId,
      removal_reason: 'prior_departure',
    });
    const [rejoinedId] = await trx('team_memberships').insert({
      team_id: teamId,
      user_id: users.memberOne.userId,
      team_role: 'team_member',
      status: 'active',
      added_by: users.creator.userId,
      removed_at: null,
    });
    assert.ok(Number(rejoinedId) > 0);

    // 4. chk_tm_status_removed_at rejects inconsistent status and removed_at combinations
    await assert.rejects(
      () =>
        trx.transaction((savepointTrx) =>
          savepointTrx('team_memberships').insert({
            team_id: teamId,
            user_id: users.outsider.userId,
            team_role: 'team_member',
            status: 'removed',
            added_by: users.creator.userId,
            removed_at: null,
          }),
        ),
      isMysqlCheckConstraintError,
    );

    await assert.rejects(
      () =>
        trx.transaction((savepointTrx) =>
          savepointTrx('team_memberships').insert({
            team_id: teamId,
            user_id: users.outsider.userId,
            team_role: 'team_member',
            status: 'active',
            added_by: users.creator.userId,
            removed_at: users.now,
          }),
        ),
      isMysqlCheckConstraintError,
    );

    // 5. Foreign-key integrity on teams and team_memberships
    await assert.rejects(
      () =>
        trx.transaction((savepointTrx) =>
          savepointTrx('teams').insert({
            name: `${prefix} Bad Owner FK`,
            slug: `${prefix}-bad-owner`.toLowerCase().replace(/_/g, '-'),
            owner_user_id: 999999999,
            timezone: 'UTC',
            status: 'active',
            created_by: users.creator.userId,
          }),
        ),
      isMysqlForeignKeyError,
    );

    await assert.rejects(
      () =>
        trx.transaction((savepointTrx) =>
          savepointTrx('team_memberships').insert({
            team_id: 999999999,
            user_id: users.outsider.userId,
            team_role: 'team_member',
            status: 'active',
            added_by: users.creator.userId,
            removed_at: null,
          }),
        ),
      isMysqlForeignKeyError,
    );
  });
});

test('Live MySQL (smarttask_test): updateTeam allows only Team Owner to update name and timezone, preserves slug, and enforces roles and validation', async () => {
  const prefix = buildRunPrefix('t1c6_update');
  const outboxSecurity = createEphemeralOutboxSecurityConfig();

  await withRolledBackTestTransaction(db, async (trx) => {
    const [dbRows] = await trx.raw('SELECT DATABASE() AS databaseName');
    assert.equal(dbRows?.[0]?.databaseName, 'smarttask_test');

    const users = await seedIsolatedUsers(trx, prefix);

    const createdRes = await createTeam(
      {
        actorUser: users.creator.actor,
        payload: { name: `${prefix} Alpha Team` },
      },
      { dbOverride: trx },
    );
    assert.equal(createdRes.ok, true);
    const teamId = createdRes.team.id;
    const originalSlug = createdRes.team.slug;

    // Seed active leader (memberOne), active regular member (outsider-turned-member? Keep outsider outside; insert regularMember)
    const [regIdRaw] = await trx('users').insert({
      email: `${prefix}_reg@example.test`.slice(0, 255),
      username: `${prefix}_reg`.slice(0, 64),
      display_name: 'Regular Member',
      password_hash: null,
      account_role: 'standard_user',
      account_status: 'active',
      email_verified: 1,
      email_verified_at: users.now,
      timezone: 'UTC',
      onboarding_completed_at: users.now,
    });
    const regularMember = {
      userId: Number(regIdRaw),
      email: `${prefix}_reg@example.test`.slice(0, 255),
      actor: {
        id: Number(regIdRaw),
        accountRole: 'standard_user',
        accountStatus: 'active',
        emailVerified: true,
        timezone: 'UTC',
        email: `${prefix}_reg@example.test`.slice(0, 255),
      },
    };

    // Invite + accept active leader candidate and active regular member
    const inviteLeaderRes = await issueTeamInvitation(
      {
        actorUser: users.creator.actor,
        teamId,
        payload: { email: users.memberOne.email, role: 'team_member' },
      },
      { dbOverride: trx, securityConfig: outboxSecurity },
    );
    assert.equal(inviteLeaderRes.ok, true);
    const leaderOutboxRow = await trx('email_outbox')
      .where({ team_invitation_id: inviteLeaderRes.invitation.id })
      .first();
    const leaderAccept = await acceptTeamInvitation(
      {
        actorUser: { ...users.memberOne.actor, email: users.memberOne.email },
        payload: { token: extractRawTokenFromOutboxRow(leaderOutboxRow, outboxSecurity) },
      },
      { dbOverride: trx },
    );
    assert.equal(leaderAccept.ok, true);

    const appointRes = await appointInitialTeamLeader(
      {
        actorUser: users.creator.actor,
        teamId,
        payload: { userId: users.memberOne.userId },
      },
      { dbOverride: trx },
    );
    assert.equal(appointRes.ok, true);

    const inviteMemberRes = await issueTeamInvitation(
      {
        actorUser: users.creator.actor,
        teamId,
        payload: { email: regularMember.email, role: 'team_member' },
      },
      { dbOverride: trx, securityConfig: outboxSecurity },
    );
    assert.equal(inviteMemberRes.ok, true);
    const regOutboxRow = await trx('email_outbox')
      .where({ team_invitation_id: inviteMemberRes.invitation.id })
      .first();
    const regAccept = await acceptTeamInvitation(
      {
        actorUser: regularMember.actor,
        payload: { token: extractRawTokenFromOutboxRow(regOutboxRow, outboxSecurity) },
      },
      { dbOverride: trx },
    );
    assert.equal(regAccept.ok, true);

    // Seed removed and left memberships for non-member denial verification
    await trx('team_memberships').insert([
      {
        team_id: teamId,
        user_id: users.removedMember.userId,
        team_role: 'team_leader',
        status: 'removed',
        added_by: users.creator.userId,
        removed_at: users.now,
      },
      {
        team_id: teamId,
        user_id: users.leftMember.userId,
        team_role: 'team_member',
        status: 'left',
        added_by: users.creator.userId,
        removed_at: users.now,
      },
    ]);

    // 1. Non-owner Team Leader & Member get 403 TEAM_OWNER_REQUIRED
    for (const deniedActor of [users.memberOne.actor, regularMember.actor]) {
      const denied = await updateTeam(
        {
          actorUser: deniedActor,
          teamId,
          payload: { name: `${prefix} Unauthorized Rename` },
        },
        { dbOverride: trx },
      );
      assert.equal(denied.ok, false);
      assert.equal(denied.status, 403);
      assert.equal(denied.code, 'TEAM_OWNER_REQUIRED');
    }

    // 2. Removed, left, outsider, and system_admin get 403 FORBIDDEN
    for (const outsiderActor of [
      users.removedMember.actor,
      users.leftMember.actor,
      users.outsider.actor,
      users.sysAdmin.actor,
    ]) {
      const denied = await updateTeam(
        {
          actorUser: outsiderActor,
          teamId,
          payload: { name: `${prefix} Outsider Rename` },
        },
        { dbOverride: trx },
      );
      assert.equal(denied.ok, false);
      assert.equal(denied.status, 403);
      assert.equal(denied.code, 'FORBIDDEN');
    }

    // 3. Whitelisted name + timezone update succeeds for Team Owner and keeps slug unchanged
    const updatedRes = await updateTeam(
      {
        actorUser: users.creator.actor,
        teamId,
        payload: {
          name: `   ${prefix} Renamed Team   `,
          timezone: 'America/New_York',
        },
      },
      { dbOverride: trx },
    );
    assert.equal(updatedRes.ok, true);
    assert.equal(updatedRes.status, 200);
    assert.equal(updatedRes.team.name, `${prefix} Renamed Team`);
    assert.equal(updatedRes.team.timezone, 'America/New_York');
    assert.equal(updatedRes.team.slug, originalSlug);

    const dbTeamRow = await trx('teams').where({ id: teamId }).first();
    assert.equal(dbTeamRow.name, `${prefix} Renamed Team`);
    assert.equal(dbTeamRow.timezone, 'America/New_York');
    assert.equal(dbTeamRow.slug, originalSlug);
    assert.equal(Number(dbTeamRow.owner_user_id), users.creator.userId);
    assert.equal(dbTeamRow.status, 'active');

    // 4. Reject immutable/unknown fields and invalid payloads (slug/owner/status/empty)
    for (const badPayload of [
      {},
      { slug: 'new-slug' },
      { ownerUserId: users.memberOne.userId },
      { owner_user_id: users.memberOne.userId },
      { status: 'archived' },
      { createdBy: users.memberOne.userId },
      { archivedAt: users.now.toISOString() },
      { name: 'X' },
      { timezone: 'Mars/Olympus_Mons' },
    ]) {
      const invalid = await updateTeam(
        {
          actorUser: users.creator.actor,
          teamId,
          payload: badPayload,
        },
        { dbOverride: trx },
      );
      assert.equal(invalid.ok, false);
      assert.equal(invalid.status, 422);
      assert.equal(invalid.code, 'VALIDATION_ERROR');
    }

    const rowAfterRejections = await trx('teams').where({ id: teamId }).first();
    assert.equal(rowAfterRejections.name, `${prefix} Renamed Team`);
    assert.equal(rowAfterRejections.slug, originalSlug);
    assert.equal(rowAfterRejections.status, 'active');
  });
});

test('Live MySQL (smarttask_test): archiveTeam enforces owner governance, blocks pending requests and ownership transfers, revokes pending invitations, notifies active members, preserves history, and blocks archived writes', async () => {
  const prefix = buildRunPrefix('t1c6_arch');
  const outboxSecurity = createEphemeralOutboxSecurityConfig();

  await withRolledBackTestTransaction(db, async (trx) => {
    const [dbRows] = await trx.raw('SELECT DATABASE() AS databaseName');
    assert.equal(dbRows?.[0]?.databaseName, 'smarttask_test');

    const users = await seedIsolatedUsers(trx, prefix);

    // Extra active regular member
    const [regIdRaw] = await trx('users').insert({
      email: `${prefix}_reg@example.test`.slice(0, 255),
      username: `${prefix}_reg`.slice(0, 64),
      display_name: 'Regular Member',
      password_hash: null,
      account_role: 'standard_user',
      account_status: 'active',
      email_verified: 1,
      email_verified_at: users.now,
      timezone: 'UTC',
      onboarding_completed_at: users.now,
    });
    const regularMember = {
      userId: Number(regIdRaw),
      email: `${prefix}_reg@example.test`.slice(0, 255),
      actor: {
        id: Number(regIdRaw),
        accountRole: 'standard_user',
        accountStatus: 'active',
        emailVerified: true,
        timezone: 'UTC',
        email: `${prefix}_reg@example.test`.slice(0, 255),
      },
    };

    // Create Main Team owned by creator
    const teamRes = await createTeam(
      {
        actorUser: users.creator.actor,
        payload: { name: `${prefix} Main Archive Team`, timezone: 'UTC' },
      },
      { dbOverride: trx },
    );
    assert.equal(teamRes.ok, true);
    const teamId = teamRes.team.id;

    // Add memberOne as team_leader and regularMember as team_member
    const inv1 = await issueTeamInvitation(
      {
        actorUser: users.creator.actor,
        teamId,
        payload: { email: users.memberOne.email, role: 'team_member' },
      },
      { dbOverride: trx, securityConfig: outboxSecurity },
    );
    assert.equal(inv1.ok, true);
    const out1 = await trx('email_outbox')
      .where({ team_invitation_id: inv1.invitation.id })
      .first();
    assert.equal(
      (
        await acceptTeamInvitation(
          {
            actorUser: { ...users.memberOne.actor, email: users.memberOne.email },
            payload: { token: extractRawTokenFromOutboxRow(out1, outboxSecurity) },
          },
          { dbOverride: trx },
        )
      ).ok,
      true,
    );
    assert.equal(
      (
        await appointInitialTeamLeader(
          {
            actorUser: users.creator.actor,
            teamId,
            payload: { userId: users.memberOne.userId },
          },
          { dbOverride: trx },
        )
      ).ok,
      true,
    );

    const inv2 = await issueTeamInvitation(
      {
        actorUser: users.creator.actor,
        teamId,
        payload: { email: regularMember.email, role: 'team_member' },
      },
      { dbOverride: trx, securityConfig: outboxSecurity },
    );
    assert.equal(inv2.ok, true);
    const out2 = await trx('email_outbox')
      .where({ team_invitation_id: inv2.invitation.id })
      .first();
    assert.equal(
      (
        await acceptTeamInvitation(
          {
            actorUser: regularMember.actor,
            payload: { token: extractRawTokenFromOutboxRow(out2, outboxSecurity) },
          },
          { dbOverride: trx },
        )
      ).ok,
      true,
    );

    // Historical removed/left memberships on Main Team (must be preserved, not notified)
    await trx('team_memberships').insert([
      {
        team_id: teamId,
        user_id: users.removedMember.userId,
        team_role: 'team_member',
        status: 'removed',
        added_by: users.creator.userId,
        removed_at: users.now,
      },
      {
        team_id: teamId,
        user_id: users.leftMember.userId,
        team_role: 'team_member',
        status: 'left',
        added_by: users.creator.userId,
        removed_at: users.now,
      },
    ]);

    // Seed project + collaborative task + assignment + audit log inside Main Team
    const projRes = await createProject(
      {
        actorUser: users.memberOne.actor,
        teamId,
        payload: { name: `${prefix} Historical Project` },
      },
      { dbOverride: trx },
    );
    assert.equal(projRes.ok, true);
    const projectId = projRes.project.id;

    const taskRes = await createTeamTask(
      {
        actorUser: users.memberOne.actor,
        teamId,
        payload: {
          title: `${prefix} Historical Task`,
          priority: 'high',
          dueDate: '2026-12-30',
          assigneeUserId: regularMember.userId,
        },
      },
      { dbOverride: trx },
    );
    assert.equal(taskRes.ok, true);
    const taskId = taskRes.task.id;

    // Issue two pending invitations that MUST be revoked atomically on archive
    const pendingInvA = await issueTeamInvitation(
      {
        actorUser: users.creator.actor,
        teamId,
        payload: { email: users.outsider.email, role: 'team_member' },
      },
      { dbOverride: trx, securityConfig: outboxSecurity },
    );
    assert.equal(pendingInvA.ok, true);

    const pendingInvB = await issueTeamInvitation(
      {
        actorUser: users.memberOne.actor,
        teamId,
        payload: { email: `${prefix}_unreg@example.test`, role: 'team_leader' },
      },
      { dbOverride: trx, securityConfig: outboxSecurity },
    );
    assert.equal(pendingInvB.ok, true);

    // Non-owner active Leader & Member -> 403 TEAM_OWNER_REQUIRED
    for (const deniedActor of [users.memberOne.actor, regularMember.actor]) {
      const denied = await archiveTeam(
        { actorUser: deniedActor, teamId, payload: {} },
        { dbOverride: trx },
      );
      assert.equal(denied.ok, false);
      assert.equal(denied.status, 403);
      assert.equal(denied.code, 'TEAM_OWNER_REQUIRED');
    }

    // Removed, left, outsider, system_admin -> 403 FORBIDDEN
    for (const outsiderActor of [
      users.removedMember.actor,
      users.leftMember.actor,
      users.outsider.actor,
      users.sysAdmin.actor,
    ]) {
      const denied = await archiveTeam(
        { actorUser: outsiderActor, teamId, payload: {} },
        { dbOverride: trx },
      );
      assert.equal(denied.ok, false);
      assert.equal(denied.status, 403);
      assert.equal(denied.code, 'FORBIDDEN');
    }

    // Blocker 1: pending task_request on Main Team -> 409 TEAM_HAS_PENDING_REQUESTS
    const [pendingReqIdRaw] = await trx('task_requests').insert({
      request_type: 'task_creation',
      scope_type: 'team',
      team_id: teamId,
      project_id: null,
      task_id: null,
      resulting_task_id: null,
      requester_id: regularMember.userId,
      status: 'pending',
      payload_json: JSON.stringify({ title: 'Pending request blocks archive' }),
      requester_reason: 'Need team archival blocker coverage',
      resolved_at: null,
    });
    const pendingReqId = Number(pendingReqIdRaw);

    const blockedByReq = await archiveTeam(
      { actorUser: users.creator.actor, teamId, payload: {} },
      { dbOverride: trx },
    );
    assert.equal(blockedByReq.ok, false);
    assert.equal(blockedByReq.status, 409);
    assert.equal(blockedByReq.code, 'TEAM_HAS_PENDING_REQUESTS');

    assert.equal((await trx('teams').where({ id: teamId }).first()).status, 'active');
    assert.equal(
      (await trx('team_invitations').where({ id: pendingInvA.invitation.id }).first())
        .status,
      'pending',
    );
    assert.equal(
      (
        await trx('notifications').where({
          notification_type: 'team_archived',
          entity_id: teamId,
        })
      ).length,
      0,
    );

    // Resolve the pending task_request on Main Team
    await trx('task_requests').where({ id: pendingReqId }).update({
      status: 'cancelled',
      resolved_at: users.now,
    });

    // Blocker 2: pending team_ownership_transfers row blocks archive on a separate active team
    const transferTeamRes = await createTeam(
      {
        actorUser: users.creator.actor,
        payload: { name: `${prefix} Transfer Blocked Team` },
      },
      { dbOverride: trx },
    );
    assert.equal(transferTeamRes.ok, true);
    const transferTeamId = transferTeamRes.team.id;

    await trx('team_ownership_transfers').insert({
      team_id: transferTeamId,
      from_owner_user_id: users.creator.userId,
      to_owner_user_id: users.memberOne.userId,
      initiated_by: users.creator.userId,
      status: 'pending',
      expires_at: new Date(users.now.getTime() + 24 * 60 * 60 * 1000),
    });

    const blockedByTransfer = await archiveTeam(
      { actorUser: users.creator.actor, teamId: transferTeamId, payload: {} },
      { dbOverride: trx },
    );
    assert.equal(blockedByTransfer.ok, false);
    assert.equal(blockedByTransfer.status, 409);
    assert.equal(blockedByTransfer.code, 'TEAM_HAS_PENDING_OWNERSHIP_TRANSFER');
    assert.equal(
      (await trx('teams').where({ id: transferTeamId }).first()).status,
      'active',
    );

    // Clean archive succeeds on Main Team
    const archivedRes = await archiveTeam(
      { actorUser: users.creator.actor, teamId, payload: {} },
      { dbOverride: trx },
    );
    assert.equal(archivedRes.ok, true);
    assert.equal(archivedRes.status, 200);
    assert.equal(archivedRes.team.status, 'archived');
    assert.ok(archivedRes.team.archivedAt !== null);
    assert.deepEqual(
      [...archivedRes.revokedInvitationIds].sort((a, b) => a - b),
      [pendingInvA.invitation.id, pendingInvB.invitation.id].sort((a, b) => a - b),
    );
    assert.deepEqual(
      [...archivedRes.notifiedMemberIds].sort((a, b) => a - b),
      [users.creator.userId, users.memberOne.userId, regularMember.userId].sort(
        (a, b) => a - b,
      ),
    );

    // Verify DB state after archive: team archived, pending invitations revoked, history preserved, notifications created
    const archivedDbTeam = await trx('teams').where({ id: teamId }).first();
    assert.equal(archivedDbTeam.status, 'archived');
    assert.ok(archivedDbTeam.archived_at !== null);

    const invRows = await trx('team_invitations')
      .whereIn('id', [pendingInvA.invitation.id, pendingInvB.invitation.id])
      .orderBy('id', 'asc');
    assert.equal(invRows.length, 2);
    for (const invRow of invRows) {
      assert.equal(invRow.status, 'revoked');
      assert.ok(invRow.responded_at !== null);
    }

    const membershipRows = await trx('team_memberships')
      .where({ team_id: teamId })
      .orderBy('id', 'asc');
    assert.equal(
      membershipRows.filter((r) => r.status === 'active').length,
      3,
    );
    assert.equal(
      membershipRows.filter((r) => r.status === 'removed').length,
      1,
    );
    assert.equal(
      membershipRows.filter((r) => r.status === 'left').length,
      1,
    );

    const preservedProject = await trx('projects').where({ id: projectId }).first();
    assert.equal(preservedProject.status, 'active');
    const preservedTask = await trx('tasks').where({ id: taskId }).first();
    assert.equal(preservedTask.title, `${prefix} Historical Task`);
    const preservedAssignments = await trx('task_assignments').where({
      task_id: taskId,
    });
    assert.equal(preservedAssignments.length, 1);
    const preservedAudits = await trx('task_audit_logs').where({
      task_id: taskId,
    });
    assert.equal(preservedAudits.length, 1);

    const archiveNotifications = await trx('notifications')
      .where({
        notification_type: 'team_archived',
        entity_type: 'team',
        entity_id: teamId,
      })
      .orderBy('recipient_user_id', 'asc');
    assert.equal(archiveNotifications.length, 3);
    assert.deepEqual(
      archiveNotifications.map((n) => Number(n.recipient_user_id)),
      [users.creator.userId, users.memberOne.userId, regularMember.userId].sort(
        (a, b) => a - b,
      ),
    );

    // Repeat archive returns 409 TEAM_ARCHIVED
    const repeatArchive = await archiveTeam(
      { actorUser: users.creator.actor, teamId, payload: {} },
      { dbOverride: trx },
    );
    assert.equal(repeatArchive.ok, false);
    assert.equal(repeatArchive.status, 409);
    assert.equal(repeatArchive.code, 'TEAM_ARCHIVED');

    // Post-archive update returns 409 for Owner and 403 TEAM_OWNER_REQUIRED for non-owner Leader
    const ownerUpdateAfter = await updateTeam(
      {
        actorUser: users.creator.actor,
        teamId,
        payload: { name: `${prefix} Post Archive Rename` },
      },
      { dbOverride: trx },
    );
    assert.equal(ownerUpdateAfter.ok, false);
    assert.equal(ownerUpdateAfter.status, 409);
    assert.equal(ownerUpdateAfter.code, 'TEAM_ARCHIVED');

    const leaderUpdateAfter = await updateTeam(
      {
        actorUser: users.memberOne.actor,
        teamId,
        payload: { name: `${prefix} Post Archive Leader` },
      },
      { dbOverride: trx },
    );
    assert.equal(leaderUpdateAfter.ok, false);
    assert.equal(leaderUpdateAfter.status, 403);
    assert.equal(leaderUpdateAfter.code, 'TEAM_OWNER_REQUIRED');

    // Downstream services also fail closed with 409 TEAM_ARCHIVED
    function assertDownstreamArchived(operationName, res) {
      const diag = `${operationName} returned ok=${res?.ok} status=${res?.status} code=${res?.code} message=${res?.message}`;
      assert.equal(res?.ok, false, diag);
      assert.equal(res?.status, 409, diag);
      assert.equal(res?.code, 'TEAM_ARCHIVED', diag);
    }

    const issueInvAfterArchive = await issueTeamInvitation(
      {
        actorUser: users.creator.actor,
        teamId,
        payload: { email: `${prefix}_late@example.test`, role: 'team_member' },
      },
      { dbOverride: trx, securityConfig: outboxSecurity },
    );
    assertDownstreamArchived('issueTeamInvitation', issueInvAfterArchive);

    const listInvAfterArchive = await listTeamInvitations(
      { actorUser: users.creator.actor, teamId },
      { dbOverride: trx },
    );
    assertDownstreamArchived('listTeamInvitations', listInvAfterArchive);

    const changeRoleAfterArchive = await changeTeamMemberRole(
      {
        actorUser: users.memberOne.actor,
        teamId,
        targetUserId: regularMember.userId,
        payload: { teamRole: 'team_leader', reason: 'Post archive check' },
      },
      { dbOverride: trx },
    );
    assertDownstreamArchived('changeTeamMemberRole', changeRoleAfterArchive);

    const createProjectAfterArchive = await createProject(
      {
        actorUser: users.memberOne.actor,
        teamId,
        payload: { name: `${prefix} Blocked Project` },
      },
      { dbOverride: trx },
    );
    assertDownstreamArchived('createProject', createProjectAfterArchive);

    const createTeamTaskAfterArchive = await createTeamTask(
      {
        actorUser: users.memberOne.actor,
        teamId,
        payload: {
          title: `${prefix} Blocked Task`,
          priority: 'low',
          dueDate: '2026-12-30',
          assigneeUserId: regularMember.userId,
        },
      },
      { dbOverride: trx },
    );
    assertDownstreamArchived('createTeamTask', createTeamTaskAfterArchive);
  });
});

test('Live MySQL (smarttask_test): archiveTeam rolls back savepoint atomically when notification insertion fails', async () => {
  const prefix = buildRunPrefix('t1c6_arch_rb');
  const outboxSecurity = createEphemeralOutboxSecurityConfig();

  await withRolledBackTestTransaction(db, async (trx) => {
    const users = await seedIsolatedUsers(trx, prefix);

    const teamRes = await createTeam(
      {
        actorUser: users.creator.actor,
        payload: { name: `${prefix} Savepoint Rollback Team` },
      },
      { dbOverride: trx },
    );
    assert.equal(teamRes.ok, true);
    const teamId = teamRes.team.id;

    const invRes = await issueTeamInvitation(
      {
        actorUser: users.creator.actor,
        teamId,
        payload: { email: users.outsider.email, role: 'team_member' },
      },
      { dbOverride: trx, securityConfig: outboxSecurity },
    );
    assert.equal(invRes.ok, true);

    const failingDb = createTableInsertFailingDbOverride(
      trx,
      'notifications',
      new Error('Simulated notification failure during archive'),
    );

    await assert.rejects(
      () =>
        archiveTeam(
          { actorUser: users.creator.actor, teamId, payload: {} },
          { dbOverride: failingDb },
        ),
      /Simulated notification failure during archive/,
    );

    // Savepoint rollback must leave team active, pending invitation intact, and 0 archive notifications
    const dbTeamAfterFailure = await trx('teams').where({ id: teamId }).first();
    assert.equal(dbTeamAfterFailure.status, 'active');
    assert.equal(dbTeamAfterFailure.archived_at, null);

    const invAfterFailure = await trx('team_invitations')
      .where({ id: invRes.invitation.id })
      .first();
    assert.equal(invAfterFailure.status, 'pending');
    assert.equal(invAfterFailure.responded_at, null);

    const notifAfterFailure = await trx('notifications').where({
      notification_type: 'team_archived',
      entity_id: teamId,
    });
    assert.equal(notifAfterFailure.length, 0);
  });
});

test('Live MySQL (smarttask_test): Outer transaction rollback leaves zero persisted teams, memberships, events, invitations, notifications, or users', async () => {
  const prefix = buildRunPrefix('t1c6_outer_rb');
  const outboxSecurity = createEphemeralOutboxSecurityConfig();

  const captured = await withRolledBackTestTransaction(db, async (trx) => {
    const users = await seedIsolatedUsers(trx, prefix);

    const createdRes = await createTeam(
      {
        actorUser: users.creator.actor,
        payload: { name: `${prefix} Outer Rollback Team` },
      },
      { dbOverride: trx },
    );
    assert.equal(createdRes.ok, true);

    const teamId = createdRes.team.id;

    const updatedRes = await updateTeam(
      {
        actorUser: users.creator.actor,
        teamId,
        payload: { name: `${prefix} Updated Before Archive` },
      },
      { dbOverride: trx },
    );
    assert.equal(updatedRes.ok, true);

    const invRes = await issueTeamInvitation(
      {
        actorUser: users.creator.actor,
        teamId,
        payload: { email: users.outsider.email, role: 'team_member' },
      },
      { dbOverride: trx, securityConfig: outboxSecurity },
    );
    assert.equal(invRes.ok, true);

    const archivedRes = await archiveTeam(
      {
        actorUser: users.creator.actor,
        teamId,
        payload: {},
      },
      { dbOverride: trx },
    );
    assert.equal(archivedRes.ok, true);

    // Uncommitted rows inside trx must NOT be visible on external snapshot queries on db
    const externalTeamsBeforeRollback = await db('teams').where({ id: teamId });
    assert.equal(externalTeamsBeforeRollback.length, 0);

    return {
      teamId,
      slug: createdRes.team.slug,
      invitationId: invRes.invitation.id,
      creatorUsername: users.creator.username,
    };
  });

  // After outer rollback finishes, zero rows remain in smarttask_test
  assert.equal((await db('teams').where({ id: captured.teamId })).length, 0);
  assert.equal((await db('teams').where({ slug: captured.slug })).length, 0);
  assert.equal(
    (await db('team_memberships').where({ team_id: captured.teamId })).length,
    0,
  );
  assert.equal(
    (await db('team_membership_events').where({ team_id: captured.teamId }))
      .length,
    0,
  );
  assert.equal(
    (await db('team_invitations').where({ id: captured.invitationId })).length,
    0,
  );
  assert.equal(
    (
      await db('notifications').where({
        entity_type: 'team',
        entity_id: captured.teamId,
      })
    ).length,
    0,
  );
  assert.equal(
    (await db('users').where({ username: captured.creatorUsername })).length,
    0,
  );
});
