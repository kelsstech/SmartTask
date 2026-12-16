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
const { decryptOutboxPayload } = require('../../src/services/outboxService');
const { createSoloTask } = require('../../src/services/soloTaskService');
const { archiveTeam, createTeam } = require('../../src/services/teamService');
const { listTeamActivity } = require('../../src/services/teamActivityService');
const {
  acceptTeamInvitation,
  appointInitialTeamLeader,
  issueTeamInvitation,
} = require('../../src/services/teamInvitationService');
const {
  changeTeamMemberRole,
  leaveTeam,
  removeTeamMember,
} = require('../../src/services/teamMembershipService');
const { createProject } = require('../../src/services/projectService');
const { addProjectMember } = require('../../src/services/projectMembershipService');
const {
  createProjectTask,
  createTeamTask,
  updateCollaborativeTaskDetails,
} = require('../../src/services/collaborativeTaskService');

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

async function seedActivityUsers(trx, prefix) {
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
        email,
      },
    };
  }

  return {
    now,
    owner: await insertUser({ suffix: 'owner', displayName: 'Team Owner' }),
    leader: await insertUser({ suffix: 'leader', displayName: 'Team Leader' }),
    member: await insertUser({ suffix: 'member', displayName: 'Ordinary Member' }),
    peer: await insertUser({ suffix: 'peer', displayName: 'Project B Peer' }),
    removed: await insertUser({ suffix: 'removed', displayName: 'Removed User' }),
    left: await insertUser({ suffix: 'left', displayName: 'Left User' }),
    outsider: await insertUser({ suffix: 'outsider', displayName: 'Cross Team Outsider' }),
    sysAdmin: await insertUser({
      suffix: 'sysadm',
      displayName: 'System Admin',
      accountRole: 'system_admin',
    }),
  };
}

async function inviteAndAccept(trx, outboxSecurity, { ownerActor, teamId, inviteeUser }) {
  const invRes = await issueTeamInvitation(
    {
      actorUser: ownerActor,
      teamId,
      payload: { email: inviteeUser.email, proposedRole: 'team_member' },
    },
    { dbOverride: trx, securityConfig: outboxSecurity },
  );
  assert.equal(invRes.ok, true);

  const outboxRow = await trx('email_outbox')
    .where({ team_invitation_id: invRes.invitation.id })
    .first();
  const token = extractRawTokenFromOutboxRow(outboxRow, outboxSecurity);

  const acceptRes = await acceptTeamInvitation(
    { actorUser: inviteeUser.actor, payload: { token } },
    { dbOverride: trx },
  );
  assert.equal(acceptRes.ok, true);
  return acceptRes.membership;
}

test('Live MySQL (smarttask_test): listTeamActivity joins all 4 event tables, enforces role/project privacy, cursor pagination, filters, cross-team IDOR, and archive state', async () => {
  const prefix = buildRunPrefix('t1c6d_act');
  const outboxSecurity = createEphemeralOutboxSecurityConfig();

  await withRolledBackTestTransaction(db, async (trx) => {
    const [dbRows] = await trx.raw('SELECT DATABASE() AS databaseName');
    assert.equal(dbRows?.[0]?.databaseName, 'smarttask_test');

    const users = await seedActivityUsers(trx, prefix);

    // Seed Team A (main team) and Team B (cross-team isolation) + Solo Workspace
    const teamARes = await createTeam(
      { actorUser: users.owner.actor, payload: { name: `${prefix} Team Alpha` } },
      { dbOverride: trx },
    );
    assert.equal(teamARes.ok, true);
    const teamAId = teamARes.team.id;

    // Fresh empty-activity check on a separate minimal team
    const emptyTeamRes = await createTeam(
      { actorUser: users.owner.actor, payload: { name: `${prefix} Empty Check` } },
      { dbOverride: trx },
    );
    assert.equal(emptyTeamRes.ok, true);
    await trx('team_membership_events').where({ team_id: emptyTeamRes.team.id }).del();
    const emptyFeed = await listTeamActivity(
      { actorUser: users.owner.actor, teamId: emptyTeamRes.team.id, query: {} },
      { dbOverride: trx },
    );
    assert.equal(emptyFeed.ok, true);
    assert.deepEqual(emptyFeed.activities, []);
    assert.deepEqual(emptyFeed.pagination, { limit: 25, hasMore: false, nextCursor: null });

    const teamBRes = await createTeam(
      { actorUser: users.outsider.actor, payload: { name: `${prefix} Team Beta` } },
      { dbOverride: trx },
    );
    assert.equal(teamBRes.ok, true);
    const teamBId = teamBRes.team.id;

    await inviteAndAccept(trx, outboxSecurity, {
      ownerActor: users.outsider.actor,
      teamId: teamBId,
      inviteeUser: users.peer,
    });
    const appointTeamBLeaderRes = await appointInitialTeamLeader(
      {
        actorUser: users.outsider.actor,
        teamId: teamBId,
        payload: { userId: users.peer.userId },
      },
      { dbOverride: trx },
    );
    assert.equal(appointTeamBLeaderRes.ok, true);

    const projBTeamRes = await createProject(
      { actorUser: users.peer.actor, teamId: teamBId, payload: { name: `${prefix} Cross Team Proj` } },
      { dbOverride: trx },
    );
    assert.equal(projBTeamRes.ok, true);
    const crossTeamProjectId = projBTeamRes.project.id;

    const [soloWsIdRaw] = await trx('solo_workspaces').insert({
      owner_user_id: users.owner.userId,
      name: `${prefix} Personal Workspace`,
      timezone: 'UTC',
    });
    assert.ok(Number(soloWsIdRaw) > 0);
    const soloTaskRes = await createSoloTask(
      {
        userId: users.owner.userId,
        payload: { title: `${prefix} Solo Secret Task`, dueDate: '2026-12-30', priority: 'low' },
      },
      { dbOverride: trx },
    );
    assert.equal(soloTaskRes.ok, true);

    // Add members to Team A
    await inviteAndAccept(trx, outboxSecurity, {
      ownerActor: users.owner.actor,
      teamId: teamAId,
      inviteeUser: users.leader,
    });
    assert.equal(
      (
        await appointInitialTeamLeader(
          { actorUser: users.owner.actor, teamId: teamAId, payload: { userId: users.leader.userId } },
          { dbOverride: trx },
        )
      ).ok,
      true,
    );

    const memberMembership = await inviteAndAccept(trx, outboxSecurity, {
      ownerActor: users.owner.actor,
      teamId: teamAId,
      inviteeUser: users.member,
    });
    const peerMembership = await inviteAndAccept(trx, outboxSecurity, {
      ownerActor: users.owner.actor,
      teamId: teamAId,
      inviteeUser: users.peer,
    });
    await inviteAndAccept(trx, outboxSecurity, {
      ownerActor: users.owner.actor,
      teamId: teamAId,
      inviteeUser: users.removed,
    });
    await inviteAndAccept(trx, outboxSecurity, {
      ownerActor: users.owner.actor,
      teamId: teamAId,
      inviteeUser: users.left,
    });

    // Seed active Co-Leader delegation on peer, then promote->demote to produce co_leader_delegation_events + role_changed
    await trx('co_leader_delegations').insert({
      team_membership_id: peerMembership.id,
      category: 'workload_redistribution',
      status: 'active',
      granted_by: users.leader.userId,
      revoked_by: null,
      revoked_at: null,
      revoke_reason: null,
    });
    assert.equal(
      (
        await changeTeamMemberRole(
          {
            actorUser: users.leader.actor,
            teamId: teamAId,
            targetUserId: users.peer.userId,
            payload: { teamRole: 'team_leader', reason: 'Co-lead rotation' },
          },
          { dbOverride: trx },
        )
      ).ok,
      true,
    );
    assert.equal(
      (
        await changeTeamMemberRole(
          {
            actorUser: users.leader.actor,
            teamId: teamAId,
            targetUserId: users.peer.userId,
            payload: { teamRole: 'team_member', reason: 'Rotation complete' },
          },
          { dbOverride: trx },
        )
      ).ok,
      true,
    );

    // Create Project A (member assigned) and Project B (peer only, hidden from member)
    const projARes = await createProject(
      { actorUser: users.leader.actor, teamId: teamAId, payload: { name: `${prefix} Project Alpha` } },
      { dbOverride: trx },
    );
    assert.equal(projARes.ok, true);
    const projectAId = projARes.project.id;

    const projBRes = await createProject(
      { actorUser: users.leader.actor, teamId: teamAId, payload: { name: `${prefix} Confidential Beta` } },
      { dbOverride: trx },
    );
    assert.equal(projBRes.ok, true);
    const projectBId = projBRes.project.id;

    assert.equal(
      (
        await addProjectMember(
          {
            actorUser: users.leader.actor,
            projectId: projectAId,
            payload: { userId: users.member.userId, projectRole: 'project_member' },
          },
          { dbOverride: trx },
        )
      ).ok,
      true,
    );
    assert.equal(
      (
        await addProjectMember(
          {
            actorUser: users.leader.actor,
            projectId: projectBId,
            payload: { userId: users.peer.userId, projectRole: 'project_leader' },
          },
          { dbOverride: trx },
        )
      ).ok,
      true,
    );

    // Create collaborative tasks in Team A, Project A, and Project B (+ details update with description)
    assert.equal(
      (
        await createTeamTask(
          {
            actorUser: users.leader.actor,
            teamId: teamAId,
            payload: {
              title: `${prefix} Team Scope Task`,
              priority: 'medium',
              dueDate: '2026-12-30',
              assigneeUserId: users.member.userId,
            },
          },
          { dbOverride: trx },
        )
      ).ok,
      true,
    );
    assert.equal(
      (
        await createProjectTask(
          {
            actorUser: users.leader.actor,
            projectId: projectAId,
            payload: {
              title: `${prefix} Alpha Public Task`,
              priority: 'low',
              dueDate: '2026-12-30',
              assigneeUserId: users.member.userId,
            },
          },
          { dbOverride: trx },
        )
      ).ok,
      true,
    );
    const secretTaskRes = await createProjectTask(
      {
        actorUser: users.leader.actor,
        projectId: projectBId,
        payload: {
          title: `${prefix} Beta Secret Task`,
          description: 'PRIVATE_BETA_DESCRIPTION_TEXT',
          priority: 'high',
          dueDate: '2026-12-30',
          assigneeUserId: users.peer.userId,
        },
      },
      { dbOverride: trx },
    );
    assert.equal(secretTaskRes.ok, true);
    assert.equal(
      (
        await updateCollaborativeTaskDetails(
          {
            actorUser: users.leader.actor,
            taskId: secretTaskRes.task.id,
            payload: { description: 'UPDATED_PRIVATE_BETA_TEXT', priority: 'high' },
          },
          { dbOverride: trx },
        )
      ).ok,
      true,
    );

    // Remove `removed` and have `left` depart to populate `removed` and `left` events AND test access revocation
    assert.equal(
      (
        await removeTeamMember(
          {
            actorUser: users.leader.actor,
            teamId: teamAId,
            targetUserId: users.removed.userId,
            payload: { reason: 'Access ended' },
          },
          { dbOverride: trx },
        )
      ).ok,
      true,
    );
    assert.equal(
      (
        await leaveTeam(
          {
            actorUser: users.left.actor,
            teamId: teamAId,
            payload: { reason: 'Voluntary exit' },
          },
          { dbOverride: trx },
        )
      ).ok,
      true,
    );

    // 1. Owner and Leader see all 4 categories, zero cross-team/solo items, zero PII/secrets
    const ownerFeed = await listTeamActivity(
      { actorUser: users.owner.actor, teamId: teamAId, query: { limit: 100 } },
      { dbOverride: trx },
    );
    const leaderFeed = await listTeamActivity(
      { actorUser: users.leader.actor, teamId: teamAId, query: { limit: 100 } },
      { dbOverride: trx },
    );
    assert.equal(ownerFeed.ok, true);
    assert.equal(leaderFeed.ok, true);
    assert.deepEqual(
      ownerFeed.activities.map((a) => a.id),
      leaderFeed.activities.map((a) => a.id),
    );

    const categoriesPresent = new Set(ownerFeed.activities.map((a) => a.category));
    assert.equal(categoriesPresent.has('team_membership'), true);
    assert.equal(categoriesPresent.has('delegation'), true);
    assert.equal(categoriesPresent.has('project_membership'), true);
    assert.equal(categoriesPresent.has('task'), true);

    const ownerFeedText = JSON.stringify(ownerFeed);
    for (const forbidden of [
      '@example.test',
      'PRIVATE_BETA_DESCRIPTION_TEXT',
      'UPDATED_PRIVATE_BETA_TEXT',
      `${prefix} Solo Secret Task`,
      `${prefix} Cross Team Proj`,
      users.outsider.username,
    ]) {
      assert.equal(ownerFeedText.includes(forbidden), false, `Unexpected leaked data: ${forbidden}`);
    }

    // 2. Keyset pagination (limit=3) reconstructs exact full ordered list with no duplicates or gaps
    const pagedIds = [];
    let cursor = null;
    do {
      const page = await listTeamActivity(
        {
          actorUser: users.owner.actor,
          teamId: teamAId,
          query: { limit: 3, ...(cursor ? { cursor } : {}) },
        },
        { dbOverride: trx },
      );
      assert.equal(page.ok, true);
      assert.ok(page.activities.length <= 3);
      pagedIds.push(...page.activities.map((a) => a.id));
      cursor = page.pagination.nextCursor;
      assert.equal(page.pagination.hasMore, Boolean(cursor));
    } while (cursor);

    assert.deepEqual(
      pagedIds,
      ownerFeed.activities.map((a) => a.id),
    );

    // 3. Ordinary member sees team-wide + Project A only (ZERO Project B events/names/task titles)
    const memberFeed = await listTeamActivity(
      { actorUser: users.member.actor, teamId: teamAId, query: { limit: 100 } },
      { dbOverride: trx },
    );
    assert.equal(memberFeed.ok, true);
    assert.ok(memberFeed.activities.some((a) => a.scope.projectId === projectAId));
    assert.equal(
      memberFeed.activities.some((a) => a.scope.projectId === projectBId),
      false,
    );
    const memberFeedText = JSON.stringify(memberFeed);
    assert.equal(memberFeedText.includes('Confidential Beta'), false);
    assert.equal(memberFeedText.includes('Beta Secret Task'), false);
    assert.ok(memberMembership.id > 0);

    // Member rejected when filtering Project B; Leader allowed; Cross-team project -> 404
    const memberProjB = await listTeamActivity(
      { actorUser: users.member.actor, teamId: teamAId, query: { projectId: projectBId } },
      { dbOverride: trx },
    );
    assert.equal(memberProjB.status, 403);
    assert.equal(memberProjB.code, 'FORBIDDEN');

    const memberProjA = await listTeamActivity(
      { actorUser: users.member.actor, teamId: teamAId, query: { projectId: projectAId } },
      { dbOverride: trx },
    );
    assert.equal(memberProjA.ok, true);
    assert.ok(memberProjA.activities.length >= 2);
    assert.ok(memberProjA.activities.every((a) => a.scope.projectId === projectAId));

    const crossProj = await listTeamActivity(
      { actorUser: users.leader.actor, teamId: teamAId, query: { projectId: crossTeamProjectId } },
      { dbOverride: trx },
    );
    assert.equal(crossProj.status, 404);
    assert.equal(crossProj.code, 'PROJECT_NOT_FOUND');

    // 4. Category, actorUserId, and ISO timestamp filters against MySQL DATETIME(3)
    const delegationOnly = await listTeamActivity(
      { actorUser: users.owner.actor, teamId: teamAId, query: { category: 'delegation' } },
      { dbOverride: trx },
    );
    assert.equal(delegationOnly.ok, true);
    assert.equal(delegationOnly.activities.length, 1);
    assert.equal(delegationOnly.activities[0].eventType, 'revoked');

    const actorOnly = await listTeamActivity(
      { actorUser: users.owner.actor, teamId: teamAId, query: { actorUserId: users.left.userId } },
      { dbOverride: trx },
    );
    assert.equal(actorOnly.ok, true);
    assert.ok(actorOnly.activities.length >= 1);
    assert.ok(actorOnly.activities.every((a) => a.actor.userId === users.left.userId));

    const midTs = ownerFeed.activities[Math.floor(ownerFeed.activities.length / 2)].occurredAt;
    const windowRes = await listTeamActivity(
      {
        actorUser: users.owner.actor,
        teamId: teamAId,
        query: { from: midTs, to: ownerFeed.activities[0].occurredAt },
      },
      { dbOverride: trx },
    );
    assert.equal(windowRes.ok, true);
    assert.ok(windowRes.activities.length >= 1);
    assert.ok(
      windowRes.activities.every(
        (a) => a.occurredAt >= midTs && a.occurredAt <= ownerFeed.activities[0].occurredAt,
      ),
    );

    // 5. Removed, left, outsider, and system_admin are denied 403 FORBIDDEN
    for (const denied of [users.removed.actor, users.left.actor, users.outsider.actor, users.sysAdmin.actor]) {
      const deniedRes = await listTeamActivity(
        { actorUser: denied, teamId: teamAId, query: {} },
        { dbOverride: trx },
      );
      assert.equal(deniedRes.ok, false);
      assert.equal(deniedRes.status, 403);
      assert.equal(deniedRes.code, 'FORBIDDEN');
    }

    // 6. Archive Team A -> active member receives 409 TEAM_ARCHIVED; outsider still 403 FORBIDDEN
    assert.equal(
      (
        await archiveTeam(
          { actorUser: users.owner.actor, teamId: teamAId, payload: {} },
          { dbOverride: trx },
        )
      ).ok,
      true,
    );
    const archivedMemberRes = await listTeamActivity(
      { actorUser: users.member.actor, teamId: teamAId, query: {} },
      { dbOverride: trx },
    );
    assert.equal(archivedMemberRes.ok, false);
    assert.equal(archivedMemberRes.status, 409);
    assert.equal(archivedMemberRes.code, 'TEAM_ARCHIVED');

    const archivedOutsiderRes = await listTeamActivity(
      { actorUser: users.outsider.actor, teamId: teamAId, query: {} },
      { dbOverride: trx },
    );
    assert.equal(archivedOutsiderRes.ok, false);
    assert.equal(archivedOutsiderRes.status, 403);
    assert.equal(archivedOutsiderRes.code, 'FORBIDDEN');
  });
});

test('Live MySQL (smarttask_test): Outer transaction rollback leaves zero persisted team activity fixtures', async () => {
  const prefix = buildRunPrefix('t1c6d_outer_rb');

  const captured = await withRolledBackTestTransaction(db, async (trx) => {
    const users = await seedActivityUsers(trx, prefix);
    const teamRes = await createTeam(
      { actorUser: users.owner.actor, payload: { name: `${prefix} Rollback Feed Team` } },
      { dbOverride: trx },
    );
    assert.equal(teamRes.ok, true);

    const feedRes = await listTeamActivity(
      { actorUser: users.owner.actor, teamId: teamRes.team.id, query: {} },
      { dbOverride: trx },
    );
    assert.equal(feedRes.ok, true);
    assert.equal(feedRes.activities.length, 1);

    return {
      teamId: teamRes.team.id,
      ownerUsername: users.owner.username,
    };
  });

  assert.equal((await db('teams').where({ id: captured.teamId })).length, 0);
  assert.equal((await db('team_membership_events').where({ team_id: captured.teamId })).length, 0);
  assert.equal((await db('users').where({ username: captured.ownerUsername })).length, 0);
});
