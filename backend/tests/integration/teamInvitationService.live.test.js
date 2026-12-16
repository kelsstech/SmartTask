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
const { sha256Hex } = require('../../src/services/csrfService');
const { decryptOutboxPayload } = require('../../src/services/outboxService');
const { createTeam } = require('../../src/services/teamService');
const {
  acceptTeamInvitation,
  appointInitialTeamLeader,
  declineTeamInvitation,
  issueTeamInvitation,
  listMyPendingInvitations,
  listTeamInvitations,
  revokeTeamInvitation,
} = require('../../src/services/teamInvitationService');

let db = null;

test.before(async () => {
  db = await verifyLiveTestDatabase();
});

test.after(async () => {
  await destroyDb();
});

function createEphemeralOutboxSecurityConfig() {
  return {
    outboxEncryptionKeys: { 1: crypto.randomBytes(24).toString('hex') },
    outboxActiveKeyVersion: '1',
  };
}

function isMysqlDuplicateError(err) {
  return Boolean(err && (err.errno === 1062 || err.code === 'ER_DUP_ENTRY'));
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

/**
 * Extracts raw invitation token from the encrypted `email_outbox` row inside `trx`
 * without calling any external email transport.
 */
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
 * savepoints while inserts into `failingTableName` reject, proving atomic rollback.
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

async function seedInvitationFixtures(trx, prefix) {
  const now = new Date('2026-06-15T12:00:00.000Z');

  async function insertUser({
    suffix,
    displayName,
    emailVerified = 1,
    accountRole = 'standard_user',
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
      email_verified: emailVerified,
      email_verified_at: emailVerified ? now : null,
      timezone: 'UTC',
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
        email,
        displayName,
        accountRole,
        accountStatus: 'active',
        emailVerified: Boolean(emailVerified),
        timezone: 'UTC',
      },
    };
  }

  const owner = await insertUser({ suffix: 'owner', displayName: 'Team Owner' });
  const leader = await insertUser({ suffix: 'leader', displayName: 'Team Leader' });
  const member = await insertUser({ suffix: 'member', displayName: 'Plain Member' });
  const inviteeOne = await insertUser({ suffix: 'inv1', displayName: 'Invitee One' });
  const inviteeTwo = await insertUser({ suffix: 'inv2', displayName: 'Invitee Two' });
  const returningUser = await insertUser({
    suffix: 'rejoin',
    displayName: 'Returning Member',
  });
  const unverifiedUser = await insertUser({
    suffix: 'unver',
    displayName: 'Unverified User',
    emailVerified: 0,
  });
  const outsiderLeader = await insertUser({
    suffix: 'outlead',
    displayName: 'Other Team Leader',
  });

  // Create primary Team Alpha (owner starts as team_member, 0 active leaders)
  const teamAlphaRes = await createTeam(
    {
      actorUser: owner.actor,
      payload: { name: `${prefix} Team Alpha`, timezone: 'UTC' },
    },
    { dbOverride: trx },
  );
  assert.equal(teamAlphaRes.ok, true);
  const teamAlphaId = teamAlphaRes.team.id;

  // Seed leader and plain member as active team_members, then appoint leader via appointInitialTeamLeader
  await trx('team_memberships').insert([
    {
      team_id: teamAlphaId,
      user_id: leader.userId,
      team_role: 'team_member',
      status: 'active',
      added_by: owner.userId,
      removed_at: null,
      removed_by: null,
      removal_reason: null,
    },
    {
      team_id: teamAlphaId,
      user_id: member.userId,
      team_role: 'team_member',
      status: 'active',
      added_by: owner.userId,
      removed_at: null,
      removed_by: null,
      removal_reason: null,
    },
    // Prior removed membership so invitation acceptance records event_type = 'rejoined'
    {
      team_id: teamAlphaId,
      user_id: returningUser.userId,
      team_role: 'team_member',
      status: 'removed',
      added_by: owner.userId,
      removed_at: now,
      removed_by: owner.userId,
      removal_reason: 'prior_departure',
    },
  ]);

  // Create Team Beta with outsiderLeader promoted to active team_leader
  const teamBetaRes = await createTeam(
    {
      actorUser: outsiderLeader.actor,
      payload: { name: `${prefix} Team Beta`, timezone: 'UTC' },
    },
    { dbOverride: trx },
  );
  assert.equal(teamBetaRes.ok, true);
  const teamBetaId = teamBetaRes.team.id;

  await trx('team_memberships')
    .where({ team_id: teamBetaId, user_id: outsiderLeader.userId, status: 'active' })
    .update({ team_role: 'team_leader' });

  // Create zero-leader Team Gamma (owner only, 0 active leaders) to test owner_invites bootstrap flow
  const teamGammaRes = await createTeam(
    {
      actorUser: owner.actor,
      payload: { name: `${prefix} Team Gamma`, timezone: 'UTC' },
    },
    { dbOverride: trx },
  );
  assert.equal(teamGammaRes.ok, true);
  const teamGammaId = teamGammaRes.team.id;

  return {
    now,
    securityConfig: createEphemeralOutboxSecurityConfig(),
    users: {
      owner,
      leader,
      member,
      inviteeOne,
      inviteeTwo,
      returningUser,
      unverifiedUser,
      outsiderLeader,
    },
    teams: {
      teamAlphaId,
      teamAlphaName: teamAlphaRes.team.name,
      teamBetaId,
      teamGammaId,
    },
  };
}

test('Live MySQL (smarttask_test): Database identity is smarttask_test and existing Team Leader / Owner invitation gates apply', async () => {
  const prefix = buildRunPrefix('t1c6b2_auth');

  await withRolledBackTestTransaction(db, async (trx) => {
    const [dbRows] = await trx.raw('SELECT DATABASE() AS databaseName');
    assert.equal(dbRows?.[0]?.databaseName, 'smarttask_test');

    const fx = await seedInvitationFixtures(trx, prefix);

    // Under owner_invites, Team Owner in a zero-leader team can invite the first member
    const outsiderGammaDenied = await issueTeamInvitation(
      {
        actorUser: fx.users.outsiderLeader.actor,
        teamId: fx.teams.teamGammaId,
        payload: { email: fx.users.inviteeOne.email },
      },
      { dbOverride: trx, securityConfig: fx.securityConfig, now: fx.now },
    );
    assert.equal(outsiderGammaDenied.ok, false);
    assert.equal(outsiderGammaDenied.status, 403);
    assert.equal(outsiderGammaDenied.code, 'FORBIDDEN');

    const selfAppointDenied = await appointInitialTeamLeader(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teams.teamGammaId,
        payload: { userId: fx.users.owner.userId },
      },
      { dbOverride: trx },
    );
    assert.equal(selfAppointDenied.ok, false);
    assert.equal(selfAppointDenied.status, 409);
    assert.equal(selfAppointDenied.code, 'SELF_APPOINTMENT_FORBIDDEN');

    const nonMemberAppointDenied = await appointInitialTeamLeader(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teams.teamGammaId,
        payload: { userId: fx.users.inviteeOne.userId },
      },
      { dbOverride: trx },
    );
    assert.equal(nonMemberAppointDenied.ok, false);
    assert.equal(nonMemberAppointDenied.status, 404);
    assert.equal(nonMemberAppointDenied.code, 'TARGET_MEMBER_NOT_FOUND');

    const zeroLeaderOwnerInvite = await issueTeamInvitation(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teams.teamGammaId,
        payload: { email: fx.users.inviteeOne.email },
      },
      { dbOverride: trx, securityConfig: fx.securityConfig, now: fx.now },
    );
    assert.equal(zeroLeaderOwnerInvite.ok, true);
    assert.equal(zeroLeaderOwnerInvite.status, 201);
    assert.equal(zeroLeaderOwnerInvite.invitation.invitedBy, fx.users.owner.userId);
    assert.equal('token_hash' in zeroLeaderOwnerInvite.invitation, false);

    // Duplicate pending invitation issued by Team Owner remains blocked
    const dupOwnerInvite = await issueTeamInvitation(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teams.teamGammaId,
        payload: { email: fx.users.inviteeOne.email },
      },
      { dbOverride: trx, securityConfig: fx.securityConfig, now: fx.now },
    );
    assert.equal(dupOwnerInvite.ok, false);
    assert.equal(dupOwnerInvite.status, 409);
    assert.equal(dupOwnerInvite.code, 'PENDING_INVITATION_EXISTS');

    // First member accepts Owner's invitation and can then be appointed initial Team Leader
    const gammaOutboxRow = await trx('email_outbox')
      .where({ team_invitation_id: zeroLeaderOwnerInvite.invitation.id })
      .first();
    assert.ok(gammaOutboxRow);
    const gammaRawToken = extractRawTokenFromOutboxRow(
      gammaOutboxRow,
      fx.securityConfig,
    );
    const gammaAccepted = await acceptTeamInvitation(
      {
        actorUser: fx.users.inviteeOne.actor,
        payload: { token: gammaRawToken },
      },
      { dbOverride: trx, now: fx.now },
    );
    assert.equal(gammaAccepted.ok, true);
    assert.equal(gammaAccepted.membership.teamRole, 'team_member');

    const gammaAppointed = await appointInitialTeamLeader(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teams.teamGammaId,
        payload: { userId: fx.users.inviteeOne.userId },
      },
      { dbOverride: trx },
    );
    assert.equal(gammaAppointed.ok, true);
    assert.equal(gammaAppointed.membership.teamRole, 'team_leader');

    // Injected outbox failure during Team Owner invite rolls back cleanly
    const gammaRollbackErr = new Error('Injected owner invite outbox failure');
    const failingGammaDb = createTableInsertFailingDbOverride(
      trx,
      'email_outbox',
      gammaRollbackErr,
    );
    await assert.rejects(
      () =>
        issueTeamInvitation(
          {
            actorUser: fx.users.owner.actor,
            teamId: fx.teams.teamGammaId,
            payload: { email: fx.users.inviteeTwo.email },
          },
          { dbOverride: failingGammaDb, securityConfig: fx.securityConfig, now: fx.now },
        ),
      (err) => err === gammaRollbackErr,
    );
    assert.equal(
      (
        await trx('team_invitations').where({
          team_id: fx.teams.teamGammaId,
          invitee_email: fx.users.inviteeTwo.email,
        })
      ).length,
      0,
    );

    // On Team Alpha (where leader holds active team_member), Team Owner appoints leader
    const nonOwnerAppointDenied = await appointInitialTeamLeader(
      {
        actorUser: fx.users.member.actor,
        teamId: fx.teams.teamAlphaId,
        payload: { userId: fx.users.leader.userId },
      },
      { dbOverride: trx },
    );
    assert.equal(nonOwnerAppointDenied.ok, false);
    assert.equal(nonOwnerAppointDenied.status, 403);
    assert.equal(nonOwnerAppointDenied.code, 'TEAM_OWNER_REQUIRED');

    const appointed = await appointInitialTeamLeader(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teams.teamAlphaId,
        payload: { userId: fx.users.leader.userId },
      },
      { dbOverride: trx },
    );
    assert.equal(appointed.ok, true);
    assert.equal(appointed.status, 200);
    assert.equal(appointed.membership.teamRole, 'team_leader');

    // Duplicate initial appointment fails with 409 INITIAL_LEADER_ALREADY_EXISTS
    const repeatAppoint = await appointInitialTeamLeader(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teams.teamAlphaId,
        payload: { userId: fx.users.member.userId },
      },
      { dbOverride: trx },
    );
    assert.equal(repeatAppoint.ok, false);
    assert.equal(repeatAppoint.status, 409);
    assert.equal(repeatAppoint.code, 'INITIAL_LEADER_ALREADY_EXISTS');

    // Team Owner can still invite when an active Team Leader already exists
    const ownerWithLeaderInvite = await issueTeamInvitation(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teams.teamAlphaId,
        payload: { email: fx.users.inviteeTwo.email },
      },
      { dbOverride: trx, securityConfig: fx.securityConfig, now: fx.now },
    );
    assert.equal(ownerWithLeaderInvite.ok, true);
    assert.equal(ownerWithLeaderInvite.status, 201);

    // Non-leader member cannot issue or list team invitations
    const memberIssue = await issueTeamInvitation(
      {
        actorUser: fx.users.member.actor,
        teamId: fx.teams.teamAlphaId,
        payload: { email: fx.users.inviteeOne.email },
      },
      { dbOverride: trx, securityConfig: fx.securityConfig, now: fx.now },
    );
    assert.equal(memberIssue.ok, false);
    assert.equal(memberIssue.status, 403);
    assert.equal(memberIssue.code, 'TEAM_LEADER_REQUIRED');

    const memberList = await listTeamInvitations(
      { actorUser: fx.users.member.actor, teamId: fx.teams.teamAlphaId },
      { dbOverride: trx },
    );
    assert.equal(memberList.ok, false);
    assert.equal(memberList.status, 403);
    assert.equal(memberList.code, 'TEAM_LEADER_REQUIRED');
  });
});

test('Live MySQL (smarttask_test): Issuing invitations hashes tokens, encrypts outbox payloads, blocks duplicates, lists pending invites, and accepts with membership events', async () => {
  const prefix = buildRunPrefix('t1c6b2_accept');

  await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedInvitationFixtures(trx, prefix);
    await appointInitialTeamLeader(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teams.teamAlphaId,
        payload: { userId: fx.users.leader.userId },
      },
      { dbOverride: trx },
    );

    // Inviting an already active member returns 409 ALREADY_TEAM_MEMBER
    const alreadyMemberRes = await issueTeamInvitation(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.teamAlphaId,
        payload: { email: fx.users.member.email.toUpperCase() },
      },
      { dbOverride: trx, securityConfig: fx.securityConfig, now: fx.now },
    );
    assert.equal(alreadyMemberRes.ok, false);
    assert.equal(alreadyMemberRes.status, 409);
    assert.equal(alreadyMemberRes.code, 'ALREADY_TEAM_MEMBER');

    // Issue invitation for registered inviteeOne (mixed case email normalized)
    const issuedRes = await issueTeamInvitation(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.teamAlphaId,
        payload: {
          email: `  ${fx.users.inviteeOne.email.toUpperCase()}  `,
          proposedRole: 'team_member',
        },
      },
      { dbOverride: trx, securityConfig: fx.securityConfig, now: fx.now },
    );
    assert.equal(issuedRes.ok, true);
    assert.equal(issuedRes.status, 201);
    assert.equal(issuedRes.invitation.inviteeEmail, fx.users.inviteeOne.email);
    assert.equal(issuedRes.invitation.inviteeUserId, fx.users.inviteeOne.userId);
    assert.equal(issuedRes.invitation.proposedRole, 'team_member');
    assert.equal(issuedRes.invitation.status, 'pending');
    assert.equal('token_hash' in issuedRes.invitation, false);

    // Duplicate unexpired pending invitation returns 409 PENDING_INVITATION_EXISTS
    const dupPendingRes = await issueTeamInvitation(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.teamAlphaId,
        payload: { email: fx.users.inviteeOne.email },
      },
      { dbOverride: trx, securityConfig: fx.securityConfig, now: fx.now },
    );
    assert.equal(dupPendingRes.ok, false);
    assert.equal(dupPendingRes.status, 409);
    assert.equal(dupPendingRes.code, 'PENDING_INVITATION_EXISTS');

    // Verify team_invitations.token_hash matches SHA-256 of encrypted email_outbox URL token
    const dbInvitation = await trx('team_invitations')
      .where({ id: issuedRes.invitation.id })
      .first();
    assert.ok(dbInvitation);
    assert.equal(dbInvitation.token_hash.length, 64);

    const outboxRow = await trx('email_outbox')
      .where({ team_invitation_id: issuedRes.invitation.id })
      .first();
    assert.ok(outboxRow);
    assert.equal(outboxRow.email_type, 'team_invitation');
    assert.equal(outboxRow.status, 'pending');

    const rawTokenOne = extractRawTokenFromOutboxRow(outboxRow, fx.securityConfig);
    assert.ok(rawTokenOne);
    assert.equal(sha256Hex(rawTokenOne), dbInvitation.token_hash);

    // Notification inserted for registered verified user
    const receivedNotifs = await trx('notifications').where({
      recipient_user_id: fx.users.inviteeOne.userId,
      notification_type: 'team_invitation_received',
      entity_id: issuedRes.invitation.id,
    });
    assert.equal(receivedNotifs.length, 1);

    // Issue invitation for returningUser (prior removed membership) -> tests 'rejoined' event
    const issuedReturningRes = await issueTeamInvitation(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.teamAlphaId,
        payload: {
          email: fx.users.returningUser.email,
          proposedRole: 'team_leader',
        },
      },
      { dbOverride: trx, securityConfig: fx.securityConfig, now: fx.now },
    );
    assert.equal(issuedReturningRes.ok, true);
    const outboxReturning = await trx('email_outbox')
      .where({ team_invitation_id: issuedReturningRes.invitation.id })
      .first();
    const rawTokenReturning = extractRawTokenFromOutboxRow(
      outboxReturning,
      fx.securityConfig,
    );

    // Retrieve pending invitations for Team Alpha as Team Leader
    const teamList = await listTeamInvitations(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.teamAlphaId,
        status: 'pending',
      },
      { dbOverride: trx },
    );
    assert.equal(teamList.ok, true);
    assert.equal(teamList.invitations.length, 2);
    assert.equal('token_hash' in teamList.invitations[0], false);

    // Retrieve pending invitations for invited user (requires verified email)
    const unverifiedPending = await listMyPendingInvitations(
      { actorUser: fx.users.unverifiedUser.actor },
      { dbOverride: trx, now: fx.now },
    );
    assert.equal(unverifiedPending.ok, false);
    assert.equal(unverifiedPending.status, 403);
    assert.equal(unverifiedPending.code, 'EMAIL_VERIFICATION_REQUIRED');

    const myPending = await listMyPendingInvitations(
      {
        actorUser: {
          ...fx.users.inviteeOne.actor,
          email: fx.users.inviteeOne.email.toUpperCase(),
        },
      },
      { dbOverride: trx, now: fx.now },
    );
    assert.equal(myPending.ok, true);
    assert.deepEqual(
      myPending.invitations.map((i) => i.id),
      [issuedRes.invitation.id],
    );
    assert.equal(myPending.invitations[0].teamName, fx.teams.teamAlphaName);

    // Wrong-email and unknown-token acceptance fail with identical 404 oracle-safe response
    const wrongEmailRes = await acceptTeamInvitation(
      {
        actorUser: fx.users.inviteeTwo.actor,
        payload: { token: rawTokenOne },
      },
      { dbOverride: trx, now: fx.now },
    );
    const unknownTokenRes = await acceptTeamInvitation(
      {
        actorUser: fx.users.inviteeTwo.actor,
        payload: { token: 'Z'.repeat(43) },
      },
      { dbOverride: trx, now: fx.now },
    );
    assert.equal(wrongEmailRes.status, 404);
    assert.equal(wrongEmailRes.code, 'INVITATION_NOT_FOUND');
    assert.equal(unknownTokenRes.status, 404);
    assert.equal(unknownTokenRes.message, wrongEmailRes.message);

    // Accept invitation for new member -> creates active team_memberships & 'added' event
    const acceptedOne = await acceptTeamInvitation(
      {
        actorUser: fx.users.inviteeOne.actor,
        payload: { token: rawTokenOne },
      },
      { dbOverride: trx, now: fx.now },
    );
    assert.equal(acceptedOne.ok, true);
    assert.equal(acceptedOne.status, 200);
    assert.equal(acceptedOne.invitation.status, 'accepted');
    assert.equal(acceptedOne.membership.teamRole, 'team_member');
    assert.equal(acceptedOne.membership.status, 'active');
    assert.equal(acceptedOne.membershipEventType, 'added');

    const dbAddedEvent = await trx('team_membership_events')
      .where({
        team_membership_id: acceptedOne.membership.id,
        event_type: 'added',
      })
      .first();
    assert.ok(dbAddedEvent);
    assert.equal(dbAddedEvent.new_role, 'team_member');
    assert.equal(dbAddedEvent.reason, 'invitation_accepted');

    const acceptNotifs = await trx('notifications').where({
      recipient_user_id: fx.users.leader.userId,
      notification_type: 'team_invitation_accepted',
      entity_id: issuedRes.invitation.id,
    });
    assert.equal(acceptNotifs.length, 1);

    // Re-using an already accepted token fails with 409 INVITATION_NOT_PENDING
    const reuseAcceptedRes = await acceptTeamInvitation(
      {
        actorUser: fx.users.inviteeOne.actor,
        payload: { token: rawTokenOne },
      },
      { dbOverride: trx, now: fx.now },
    );
    assert.equal(reuseAcceptedRes.ok, false);
    assert.equal(reuseAcceptedRes.status, 409);
    assert.equal(reuseAcceptedRes.code, 'INVITATION_NOT_PENDING');

    // Accept invitation for returning user -> records 'rejoined' event with proposed team_leader role
    const acceptedReturning = await acceptTeamInvitation(
      {
        actorUser: fx.users.returningUser.actor,
        payload: { token: rawTokenReturning },
      },
      { dbOverride: trx, now: fx.now },
    );
    assert.equal(acceptedReturning.ok, true);
    assert.equal(acceptedReturning.membership.teamRole, 'team_leader');
    assert.equal(acceptedReturning.membershipEventType, 'rejoined');

    const dbRejoinEvent = await trx('team_membership_events')
      .where({
        team_membership_id: acceptedReturning.membership.id,
        event_type: 'rejoined',
      })
      .first();
    assert.ok(dbRejoinEvent);
    assert.equal(dbRejoinEvent.new_role, 'team_leader');
  });
});

test('Live MySQL (smarttask_test): Decline, revoke, expiration, re-invite after resolution, and archived team guards behave accurately', async () => {
  const prefix = buildRunPrefix('t1c6b2_decl_rev');

  await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedInvitationFixtures(trx, prefix);
    await appointInitialTeamLeader(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teams.teamAlphaId,
        payload: { userId: fx.users.leader.userId },
      },
      { dbOverride: trx },
    );

    // 1. Issue & decline valid invitation
    const declineIssueRes = await issueTeamInvitation(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.teamAlphaId,
        payload: { email: fx.users.inviteeOne.email },
      },
      { dbOverride: trx, securityConfig: fx.securityConfig, now: fx.now },
    );
    assert.equal(declineIssueRes.ok, true);
    const declineOutbox = await trx('email_outbox')
      .where({ team_invitation_id: declineIssueRes.invitation.id })
      .first();
    const declineToken = extractRawTokenFromOutboxRow(
      declineOutbox,
      fx.securityConfig,
    );

    const declinedRes = await declineTeamInvitation(
      {
        actorUser: fx.users.inviteeOne.actor,
        payload: { token: declineToken },
      },
      { dbOverride: trx, now: fx.now },
    );
    assert.equal(declinedRes.ok, true);
    assert.equal(declinedRes.status, 200);
    assert.equal(declinedRes.invitation.status, 'declined');
    assert.ok(declinedRes.invitation.respondedAt);

    // Declined invitation must not create membership and cannot be accepted or revoked later
    const declinedMemberRow = await trx('team_memberships')
      .where({
        team_id: fx.teams.teamAlphaId,
        user_id: fx.users.inviteeOne.userId,
      })
      .first();
    assert.equal(declinedMemberRow, undefined);

    const acceptDeclinedRes = await acceptTeamInvitation(
      {
        actorUser: fx.users.inviteeOne.actor,
        payload: { token: declineToken },
      },
      { dbOverride: trx, now: fx.now },
    );
    assert.equal(acceptDeclinedRes.status, 409);
    assert.equal(acceptDeclinedRes.code, 'INVITATION_NOT_PENDING');

    const revokeDeclinedRes = await revokeTeamInvitation(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.teamAlphaId,
        invitationId: declineIssueRes.invitation.id,
      },
      { dbOverride: trx },
    );
    assert.equal(revokeDeclinedRes.status, 409);
    assert.equal(revokeDeclinedRes.code, 'INVITATION_NOT_PENDING');

    // 2. Re-issuing for same email succeeds after decline, then test revocation & cross-team revoke isolation
    const revokeIssueRes = await issueTeamInvitation(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.teamAlphaId,
        payload: { email: fx.users.inviteeOne.email },
      },
      { dbOverride: trx, securityConfig: fx.securityConfig, now: fx.now },
    );
    assert.equal(revokeIssueRes.ok, true);
    const revokeOutbox = await trx('email_outbox')
      .where({ team_invitation_id: revokeIssueRes.invitation.id })
      .first();
    const revokeToken = extractRawTokenFromOutboxRow(
      revokeOutbox,
      fx.securityConfig,
    );

    const crossTeamRevoke = await revokeTeamInvitation(
      {
        actorUser: fx.users.outsiderLeader.actor,
        teamId: fx.teams.teamBetaId,
        invitationId: revokeIssueRes.invitation.id,
      },
      { dbOverride: trx },
    );
    assert.equal(crossTeamRevoke.ok, false);
    assert.equal(crossTeamRevoke.status, 404);
    assert.equal(crossTeamRevoke.code, 'INVITATION_NOT_FOUND');

    const revokedRes = await revokeTeamInvitation(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.teamAlphaId,
        invitationId: revokeIssueRes.invitation.id,
      },
      { dbOverride: trx },
    );
    assert.equal(revokedRes.ok, true);
    assert.equal(revokedRes.invitation.status, 'revoked');

    const revokeNotif = await trx('notifications').where({
      recipient_user_id: fx.users.inviteeOne.userId,
      notification_type: 'team_invitation_revoked',
      entity_id: revokeIssueRes.invitation.id,
    });
    assert.equal(revokeNotif.length, 1);

    // Accepting or declining a revoked token fails with 409 INVITATION_NOT_PENDING
    const acceptRevoked = await acceptTeamInvitation(
      {
        actorUser: fx.users.inviteeOne.actor,
        payload: { token: revokeToken },
      },
      { dbOverride: trx, now: fx.now },
    );
    assert.equal(acceptRevoked.status, 409);
    assert.equal(acceptRevoked.code, 'INVITATION_NOT_PENDING');

    // 3. Expired invitation returns 410 INVITATION_EXPIRED, transitions to 'expired', and allows fresh re-issue
    const expIssueRes = await issueTeamInvitation(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.teamAlphaId,
        payload: { email: fx.users.inviteeTwo.email },
      },
      {
        dbOverride: trx,
        securityConfig: fx.securityConfig,
        ttlHours: 1,
        now: fx.now,
      },
    );
    assert.equal(expIssueRes.ok, true);
    const expOutbox = await trx('email_outbox')
      .where({ team_invitation_id: expIssueRes.invitation.id })
      .first();
    const expToken = extractRawTokenFromOutboxRow(expOutbox, fx.securityConfig);

    const afterExpiry = new Date(fx.now.getTime() + 2 * 3600 * 1000);
    const expiredPendingList = await listMyPendingInvitations(
      { actorUser: fx.users.inviteeTwo.actor },
      { dbOverride: trx, now: afterExpiry },
    );
    assert.deepEqual(expiredPendingList.invitations, []);

    const expiredAccept = await acceptTeamInvitation(
      {
        actorUser: fx.users.inviteeTwo.actor,
        payload: { token: expToken },
      },
      { dbOverride: trx, now: afterExpiry },
    );
    assert.equal(expiredAccept.ok, false);
    assert.equal(expiredAccept.status, 410);
    assert.equal(expiredAccept.code, 'INVITATION_EXPIRED');

    const dbExpired = await trx('team_invitations')
      .where({ id: expIssueRes.invitation.id })
      .first();
    assert.equal(dbExpired.status, 'expired');

    // Re-issuing after expiry succeeds cleanly
    const reissueAfterExpiry = await issueTeamInvitation(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.teamAlphaId,
        payload: { email: fx.users.inviteeTwo.email },
      },
      { dbOverride: trx, securityConfig: fx.securityConfig, now: afterExpiry },
    );
    assert.equal(reissueAfterExpiry.ok, true);
    assert.equal(reissueAfterExpiry.status, 201);

    // Malformed token rejected before DB lookup
    const malformedRes = await acceptTeamInvitation(
      {
        actorUser: fx.users.inviteeTwo.actor,
        payload: { token: 'short' },
      },
      { dbOverride: trx, now: afterExpiry },
    );
    assert.equal(malformedRes.status, 400);
    assert.equal(malformedRes.code, 'INVALID_INVITATION_TOKEN');
  });
});

test('Live MySQL (smarttask_test): MySQL constraints (uq_team_invitations_active, uq_team_invitations_token, FKs), inner rollback, and outer cleanup hold', async () => {
  const prefix = buildRunPrefix('t1c6b2_db_rb');

  const captured = await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedInvitationFixtures(trx, prefix);
    await appointInitialTeamLeader(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teams.teamAlphaId,
        payload: { userId: fx.users.leader.userId },
      },
      { dbOverride: trx },
    );

    // 1. Inner savepoint rollback when email_outbox insert fails during issueTeamInvitation
    const outboxErr = new Error('Injected email_outbox insert failure');
    const failingIssueDb = createTableInsertFailingDbOverride(
      trx,
      'email_outbox',
      outboxErr,
    );
    await assert.rejects(
      () =>
        issueTeamInvitation(
          {
            actorUser: fx.users.leader.actor,
            teamId: fx.teams.teamAlphaId,
            payload: { email: fx.users.inviteeOne.email },
          },
          { dbOverride: failingIssueDb, securityConfig: fx.securityConfig, now: fx.now },
        ),
      (err) => err === outboxErr,
    );
    assert.equal(
      (
        await trx('team_invitations').where({
          team_id: fx.teams.teamAlphaId,
          invitee_email: fx.users.inviteeOne.email,
        })
      ).length,
      0,
    );

    // 2. Real issuance followed by DB constraint checks
    const issued = await issueTeamInvitation(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.teamAlphaId,
        payload: { email: fx.users.inviteeOne.email },
      },
      { dbOverride: trx, securityConfig: fx.securityConfig, now: fx.now },
    );
    assert.equal(issued.ok, true);

    const dbInv = await trx('team_invitations')
      .where({ id: issued.invitation.id })
      .first();

    // uq_team_invitations_active blocks duplicate pending invite even with uppercase email
    await assert.rejects(
      () =>
        trx.transaction((savepointTrx) =>
          savepointTrx('team_invitations').insert({
            team_id: fx.teams.teamAlphaId,
            invitee_email: fx.users.inviteeOne.email.toUpperCase(),
            invitee_user_id: fx.users.inviteeOne.userId,
            invited_by: fx.users.leader.userId,
            proposed_team_role: 'team_member',
            token_hash: sha256Hex('A'.repeat(43)),
            status: 'pending',
            expires_at: new Date(fx.now.getTime() + 3600 * 1000),
          }),
        ),
      isMysqlDuplicateError,
    );

    // uq_team_invitations_token blocks duplicate token_hash
    await assert.rejects(
      () =>
        trx.transaction((savepointTrx) =>
          savepointTrx('team_invitations').insert({
            team_id: fx.teams.teamAlphaId,
            invitee_email: fx.users.inviteeTwo.email,
            invitee_user_id: fx.users.inviteeTwo.userId,
            invited_by: fx.users.leader.userId,
            proposed_team_role: 'team_member',
            token_hash: dbInv.token_hash,
            status: 'pending',
            expires_at: new Date(fx.now.getTime() + 3600 * 1000),
          }),
        ),
      isMysqlDuplicateError,
    );

    // fk_team_invitations_team rejects non-existent team_id
    await assert.rejects(
      () =>
        trx.transaction((savepointTrx) =>
          savepointTrx('team_invitations').insert({
            team_id: 999999999,
            invitee_email: fx.users.inviteeTwo.email,
            invitee_user_id: fx.users.inviteeTwo.userId,
            invited_by: fx.users.leader.userId,
            proposed_team_role: 'team_member',
            token_hash: sha256Hex('B'.repeat(43)),
            status: 'pending',
            expires_at: new Date(fx.now.getTime() + 3600 * 1000),
          }),
        ),
      isMysqlForeignKeyError,
    );

    // 3. Inner savepoint rollback if team_membership_events fails during acceptTeamInvitation
    const outboxRow = await trx('email_outbox')
      .where({ team_invitation_id: issued.invitation.id })
      .first();
    const rawToken = extractRawTokenFromOutboxRow(outboxRow, fx.securityConfig);

    const eventErr = new Error('Injected team_membership_events failure');
    const failingAcceptDb = createTableInsertFailingDbOverride(
      trx,
      'team_membership_events',
      eventErr,
    );
    await assert.rejects(
      () =>
        acceptTeamInvitation(
          {
            actorUser: fx.users.inviteeOne.actor,
            payload: { token: rawToken },
          },
          { dbOverride: failingAcceptDb, now: fx.now },
        ),
      (err) => err === eventErr,
    );

    // Invitation must remain 'pending' and no active membership created
    const invAfterFail = await trx('team_invitations')
      .where({ id: issued.invitation.id })
      .first();
    assert.equal(invAfterFail.status, 'pending');
    assert.equal(
      (
        await trx('team_memberships').where({
          team_id: fx.teams.teamAlphaId,
          user_id: fx.users.inviteeOne.userId,
        })
      ).length,
      0,
    );

    // Snapshot isolation: uncommitted invitation is not visible outside trx
    assert.equal(
      (await db('team_invitations').where({ id: issued.invitation.id })).length,
      0,
    );

    return {
      invitationId: issued.invitation.id,
      teamAlphaId: fx.teams.teamAlphaId,
      ownerUsername: fx.users.owner.username,
    };
  });

  // Outer rollback verification: zero persisted fixtures remain in smarttask_test
  assert.equal(
    (await db('team_invitations').where({ id: captured.invitationId })).length,
    0,
  );
  assert.equal(
    (await db('email_outbox').where({ team_invitation_id: captured.invitationId }))
      .length,
    0,
  );
  assert.equal(
    (await db('team_memberships').where({ team_id: captured.teamAlphaId }))
      .length,
    0,
  );
  assert.equal(
    (await db('teams').where({ id: captured.teamAlphaId })).length,
    0,
  );
  assert.equal(
    (await db('users').where({ username: captured.ownerUsername })).length,
    0,
  );
});

test('Live MySQL (smarttask_test): owner_full allows Team Owner to list and revoke invitations across zero-leader and led teams while enforcing archived, member, and non-member isolation', async () => {
  const prefix = buildRunPrefix('t1c6c2a_own_inv');

  const captured = await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedInvitationFixtures(trx, prefix);

    // Promote leader in Team Alpha so Alpha has an active Team Leader while Gamma has 0 Team Leaders
    const appointedAlpha = await appointInitialTeamLeader(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teams.teamAlphaId,
        payload: { userId: fx.users.leader.userId },
      },
      { dbOverride: trx },
    );
    assert.equal(appointedAlpha.ok, true);

    // Seed archived Team Delta owned by owner with a pending invitation
    const archivedTeamSlug = `${prefix}-delta-arch`.toLowerCase().replace(/_/g, '-');
    const [teamDeltaIdRaw] = await trx('teams').insert({
      name: `${prefix} Team Delta Archived`,
      slug: archivedTeamSlug,
      owner_user_id: fx.users.owner.userId,
      timezone: 'UTC',
      status: 'archived',
      created_by: fx.users.owner.userId,
      archived_at: fx.now,
    });
    const teamDeltaId = Number(teamDeltaIdRaw);

    await trx('team_memberships').insert([
      {
        team_id: teamDeltaId,
        user_id: fx.users.owner.userId,
        team_role: 'team_member',
        status: 'active',
        added_by: fx.users.owner.userId,
      },
      {
        team_id: teamDeltaId,
        user_id: fx.users.member.userId,
        team_role: 'team_member',
        status: 'active',
        added_by: fx.users.owner.userId,
      },
    ]);

    const [archivedInvIdRaw] = await trx('team_invitations').insert({
      team_id: teamDeltaId,
      invitee_email: fx.users.inviteeTwo.email,
      invitee_user_id: fx.users.inviteeTwo.userId,
      invited_by: fx.users.owner.userId,
      proposed_team_role: 'team_member',
      token_hash: sha256Hex('X'.repeat(43)),
      status: 'pending',
      expires_at: new Date(fx.now.getTime() + 7200 * 1000),
    });
    const archivedInvId = Number(archivedInvIdRaw);

    // 1. Zero-leader Team Gamma: Owner issues, lists, and revokes invitation
    const gammaIssued = await issueTeamInvitation(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teams.teamGammaId,
        payload: { email: fx.users.inviteeOne.email },
      },
      { dbOverride: trx, securityConfig: fx.securityConfig, now: fx.now },
    );
    assert.equal(gammaIssued.ok, true);

    const gammaOutboxRow = await trx('email_outbox')
      .where({ team_invitation_id: gammaIssued.invitation.id })
      .first();
    const gammaRawToken = extractRawTokenFromOutboxRow(
      gammaOutboxRow,
      fx.securityConfig,
    );

    const ownerGammaList = await listTeamInvitations(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teams.teamGammaId,
        status: 'pending',
      },
      { dbOverride: trx },
    );
    assert.equal(ownerGammaList.ok, true);
    assert.deepEqual(
      ownerGammaList.invitations.map((i) => i.id),
      [gammaIssued.invitation.id],
    );
    assert.equal('token_hash' in ownerGammaList.invitations[0], false);
    assert.equal('token' in ownerGammaList.invitations[0], false);

    // Outsider cannot list or revoke Gamma
    assert.equal(
      (
        await listTeamInvitations(
          { actorUser: fx.users.outsiderLeader.actor, teamId: fx.teams.teamGammaId },
          { dbOverride: trx },
        )
      ).code,
      'FORBIDDEN',
    );
    assert.equal(
      (
        await revokeTeamInvitation(
          {
            actorUser: fx.users.outsiderLeader.actor,
            teamId: fx.teams.teamGammaId,
            invitationId: gammaIssued.invitation.id,
          },
          { dbOverride: trx },
        )
      ).code,
      'FORBIDDEN',
    );

    const outboxBeforeGammaRevoke = Number(
      (await trx('email_outbox').count('* as cnt').first()).cnt,
    );

    const ownerGammaRevoked = await revokeTeamInvitation(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teams.teamGammaId,
        invitationId: gammaIssued.invitation.id,
      },
      { dbOverride: trx },
    );
    assert.equal(ownerGammaRevoked.ok, true);
    assert.equal(ownerGammaRevoked.status, 200);
    assert.equal(ownerGammaRevoked.invitation.status, 'revoked');
    assert.ok(ownerGammaRevoked.invitation.respondedAt);
    assert.equal('token_hash' in ownerGammaRevoked.invitation, false);
    assert.equal('token' in ownerGammaRevoked.invitation, false);

    // Revoking must NOT enqueue/dispatch any email
    const outboxAfterGammaRevoke = Number(
      (await trx('email_outbox').count('* as cnt').first()).cnt,
    );
    assert.equal(outboxAfterGammaRevoke, outboxBeforeGammaRevoke);

    // Notification recorded and revoked token cannot be accepted
    assert.equal(
      (
        await trx('notifications').where({
          recipient_user_id: fx.users.inviteeOne.userId,
          notification_type: 'team_invitation_revoked',
          entity_id: gammaIssued.invitation.id,
        })
      ).length,
      1,
    );
    const acceptRevokedGamma = await acceptTeamInvitation(
      {
        actorUser: fx.users.inviteeOne.actor,
        payload: { token: gammaRawToken },
      },
      { dbOverride: trx, now: fx.now },
    );
    assert.equal(acceptRevokedGamma.status, 409);
    assert.equal(acceptRevokedGamma.code, 'INVITATION_NOT_PENDING');

    // 2. Led Team Alpha: Leader & Owner can both list & revoke; ordinary, removed, and outsider users denied
    const alphaLeaderIssued = await issueTeamInvitation(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.teamAlphaId,
        payload: { email: fx.users.inviteeOne.email },
      },
      { dbOverride: trx, securityConfig: fx.securityConfig, now: fx.now },
    );
    assert.equal(alphaLeaderIssued.ok, true);

    const alphaOwnerIssued = await issueTeamInvitation(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teams.teamAlphaId,
        payload: { email: fx.users.inviteeTwo.email },
      },
      { dbOverride: trx, securityConfig: fx.securityConfig, now: fx.now },
    );
    assert.equal(alphaOwnerIssued.ok, true);

    // Removed non-owner member (returningUser) & plain member remain denied
    assert.equal(
      (
        await listTeamInvitations(
          { actorUser: fx.users.returningUser.actor, teamId: fx.teams.teamAlphaId },
          { dbOverride: trx },
        )
      ).code,
      'FORBIDDEN',
    );
    assert.equal(
      (
        await revokeTeamInvitation(
          {
            actorUser: fx.users.returningUser.actor,
            teamId: fx.teams.teamAlphaId,
            invitationId: alphaLeaderIssued.invitation.id,
          },
          { dbOverride: trx },
        )
      ).code,
      'FORBIDDEN',
    );
    assert.equal(
      (
        await listTeamInvitations(
          { actorUser: fx.users.member.actor, teamId: fx.teams.teamAlphaId },
          { dbOverride: trx },
        )
      ).code,
      'TEAM_LEADER_REQUIRED',
    );
    assert.equal(
      (
        await revokeTeamInvitation(
          {
            actorUser: fx.users.member.actor,
            teamId: fx.teams.teamAlphaId,
            invitationId: alphaLeaderIssued.invitation.id,
          },
          { dbOverride: trx },
        )
      ).code,
      'TEAM_LEADER_REQUIRED',
    );

    // Owner lists Alpha and revokes Leader's invitation; Leader lists Alpha and revokes Owner's invitation
    const ownerAlphaList = await listTeamInvitations(
      { actorUser: fx.users.owner.actor, teamId: fx.teams.teamAlphaId },
      { dbOverride: trx },
    );
    assert.equal(ownerAlphaList.ok, true);
    assert.equal(ownerAlphaList.invitations.length, 2);

    const ownerRevokedAlpha = await revokeTeamInvitation(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teams.teamAlphaId,
        invitationId: alphaLeaderIssued.invitation.id,
      },
      { dbOverride: trx },
    );
    assert.equal(ownerRevokedAlpha.ok, true);
    assert.equal(ownerRevokedAlpha.invitation.status, 'revoked');

    const leaderRevokedAlpha = await revokeTeamInvitation(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.teamAlphaId,
        invitationId: alphaOwnerIssued.invitation.id,
      },
      { dbOverride: trx },
    );
    assert.equal(leaderRevokedAlpha.ok, true);
    assert.equal(leaderRevokedAlpha.invitation.status, 'revoked');

    // Cross-team invitation ID rejected for Team Owner
    assert.equal(
      (
        await revokeTeamInvitation(
          {
            actorUser: fx.users.owner.actor,
            teamId: fx.teams.teamGammaId,
            invitationId: alphaOwnerIssued.invitation.id,
          },
          { dbOverride: trx },
        )
      ).code,
      'INVITATION_NOT_FOUND',
    );

    // 3. Archived Team Delta enforces 409 TEAM_ARCHIVED for Team Owner and 403 for plain member/outsider
    assert.equal(
      (
        await listTeamInvitations(
          { actorUser: fx.users.owner.actor, teamId: teamDeltaId },
          { dbOverride: trx },
        )
      ).code,
      'TEAM_ARCHIVED',
    );
    assert.equal(
      (
        await revokeTeamInvitation(
          {
            actorUser: fx.users.owner.actor,
            teamId: teamDeltaId,
            invitationId: archivedInvId,
          },
          { dbOverride: trx },
        )
      ).code,
      'TEAM_ARCHIVED',
    );
    assert.equal(
      (
        await listTeamInvitations(
          { actorUser: fx.users.member.actor, teamId: teamDeltaId },
          { dbOverride: trx },
        )
      ).code,
      'TEAM_LEADER_REQUIRED',
    );

    return {
      gammaId: fx.teams.teamGammaId,
      deltaId: teamDeltaId,
      gammaInvId: gammaIssued.invitation.id,
      ownerUsername: fx.users.owner.username,
    };
  });

  // Outer rollback verification
  assert.equal(
    (await db('team_invitations').where({ id: captured.gammaInvId })).length,
    0,
  );
  assert.equal((await db('teams').where({ id: captured.gammaId })).length, 0);
  assert.equal((await db('teams').where({ id: captured.deltaId })).length, 0);
  assert.equal(
    (await db('users').where({ username: captured.ownerUsername })).length,
    0,
  );
});
