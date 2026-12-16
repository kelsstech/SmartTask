const test = require('node:test');
const assert = require('node:assert/strict');

const {
  assertLiveTestEnvironmentGuards,
  buildRunPrefix,
  seedPhase3AFixtures,
  verifyLiveTestDatabase,
  withRolledBackTestTransaction,
} = require('./liveTestGuard');

// Fail closed immediately if required live-test environment guards are missing.
assertLiveTestEnvironmentGuards();

const { destroyDb } = require('../../src/database/knex');
const {
  archiveProject,
  createProject,
  getProjectDetails,
  listTeamProjects,
  updateProject,
} = require('../../src/services/projectService');

let db = null;

test.before(async () => {
  db = await verifyLiveTestDatabase();
});

test.after(async () => {
  await destroyDb();
});

test('Live MySQL (smarttask_test): Project creation enforces active Team Leader only, separates Team Owner and System Admin, and creates zero Phase 3B memberships', async () => {
  const prefix = buildRunPrefix('p3a_create');

  await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedPhase3AFixtures(trx, prefix);

    const ownerDenied = await createProject(
      {
        actorUser: fx.users.owner.actor,
        teamId: fx.teams.activeTeamId,
        payload: { name: 'Owner Blocked Project' },
      },
      { dbOverride: trx },
    );
    assert.equal(ownerDenied.ok, false);
    assert.equal(ownerDenied.status, 403);
    assert.equal(ownerDenied.code, 'TEAM_LEADER_REQUIRED');

    const adminDenied = await createProject(
      {
        actorUser: fx.users.sysAdmin.actor,
        teamId: fx.teams.activeTeamId,
        payload: { name: 'SysAdmin Blocked Project' },
      },
      { dbOverride: trx },
    );
    assert.equal(adminDenied.ok, false);
    assert.equal(adminDenied.status, 403);
    assert.equal(adminDenied.code, 'FORBIDDEN');

    const archivedTeamDenied = await createProject(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.archivedTeamId,
        payload: { name: 'Archived Team Project' },
      },
      { dbOverride: trx },
    );
    assert.equal(archivedTeamDenied.ok, false);
    assert.equal(archivedTeamDenied.status, 409);
    assert.equal(archivedTeamDenied.code, 'TEAM_ARCHIVED');

    const created = await createProject(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: {
          name: `  ${prefix} Live Alpha  `,
          description: 'Created against smarttask_test',
          timezone: 'Asia/Manila',
        },
      },
      { dbOverride: trx },
    );
    assert.equal(created.ok, true);
    assert.equal(created.status, 201);
    assert.equal(created.project.teamId, fx.teams.activeTeamId);
    assert.equal(created.project.name, `${prefix} Live Alpha`);
    assert.equal(created.project.description, 'Created against smarttask_test');
    assert.equal(created.project.timezone, 'Asia/Manila');
    assert.equal(created.project.status, 'active');
    assert.equal(created.project.createdBy, fx.users.leader.userId);
    assert.equal(created.project.archivedAt, null);
    assert.equal(created.project.membership, null);

    const pmRows = await trx('project_memberships').where({
      project_id: created.project.id,
    });
    assert.equal(pmRows.length, 0);

    const pmeRows = await trx('project_membership_events').where({
      project_id: created.project.id,
    });
    assert.equal(pmeRows.length, 0);
  });
});

test('Live MySQL (smarttask_test): Project listing, detail reads, and definition updates enforce RBAC isolation and archived-resource conflicts', async () => {
  const prefix = buildRunPrefix('p3a_read_upd');

  await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedPhase3AFixtures(trx, prefix);

    const p1Res = await createProject(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: { name: `${prefix} Project One`, timezone: 'UTC' },
      },
      { dbOverride: trx },
    );
    assert.equal(p1Res.ok, true);
    const p1Id = p1Res.project.id;

    const p2Res = await createProject(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: { name: `${prefix} Project Two` },
      },
      { dbOverride: trx },
    );
    assert.equal(p2Res.ok, true);
    const p2Id = p2Res.project.id;

    // Seed active project_leader membership for Alice on P1, and removed membership on P2
    await trx('project_memberships').insert({
      project_id: p1Id,
      team_id: fx.teams.activeTeamId,
      team_membership_id: fx.teamMembershipIds.aliceMembershipId,
      user_id: fx.users.alice.userId,
      project_role: 'project_leader',
      status: 'active',
      added_by: fx.users.leader.userId,
      removed_at: null,
    });
    await trx('project_memberships').insert({
      project_id: p2Id,
      team_id: fx.teams.activeTeamId,
      team_membership_id: fx.teamMembershipIds.aliceMembershipId,
      user_id: fx.users.alice.userId,
      project_role: 'project_member',
      status: 'removed',
      added_by: fx.users.leader.userId,
      removed_at: fx.now,
      removed_by: fx.users.leader.userId,
      removal_reason: 'seed_removed',
    });

    // Stale active project_memberships tied to removed/left parent team members must still be denied
    await trx('project_memberships').insert({
      project_id: p1Id,
      team_id: fx.teams.activeTeamId,
      team_membership_id: fx.teamMembershipIds.removedTeamMembershipId,
      user_id: fx.users.removedMember.userId,
      project_role: 'project_member',
      status: 'active',
      added_by: fx.users.leader.userId,
      removed_at: null,
    });
    await trx('project_memberships').insert({
      project_id: p1Id,
      team_id: fx.teams.activeTeamId,
      team_membership_id: fx.teamMembershipIds.leftTeamMembershipId,
      user_id: fx.users.leftMember.userId,
      project_role: 'project_member',
      status: 'active',
      added_by: fx.users.leader.userId,
      removed_at: null,
    });

    // Team Leader sees both active projects; Alice sees only P1; Owner sees []
    const leaderList = await listTeamProjects(
      { actorUser: fx.users.leader.actor, teamId: fx.teams.activeTeamId },
      { dbOverride: trx },
    );
    assert.equal(leaderList.ok, true);
    assert.equal(leaderList.projects.length, 2);

    const aliceList = await listTeamProjects(
      { actorUser: fx.users.alice.actor, teamId: fx.teams.activeTeamId },
      { dbOverride: trx },
    );
    assert.equal(aliceList.ok, true);
    assert.deepEqual(
      aliceList.projects.map((p) => p.id),
      [p1Id],
    );
    assert.equal(aliceList.projects[0].membership.projectRole, 'project_leader');

    const ownerList = await listTeamProjects(
      { actorUser: fx.users.owner.actor, teamId: fx.teams.activeTeamId },
      { dbOverride: trx },
    );
    assert.equal(ownerList.ok, true);
    assert.deepEqual(ownerList.projects, []);

    // Detail access checks
    const leaderDetail = await getProjectDetails(
      { actorUser: fx.users.leader.actor, projectId: p2Id },
      { dbOverride: trx },
    );
    assert.equal(leaderDetail.ok, true);
    assert.equal(leaderDetail.project.id, p2Id);

    const aliceP1Detail = await getProjectDetails(
      { actorUser: fx.users.alice.actor, projectId: p1Id },
      { dbOverride: trx },
    );
    assert.equal(aliceP1Detail.ok, true);
    assert.equal(aliceP1Detail.project.membership.projectRole, 'project_leader');

    const aliceP2Denied = await getProjectDetails(
      { actorUser: fx.users.alice.actor, projectId: p2Id },
      { dbOverride: trx },
    );
    assert.equal(aliceP2Denied.status, 403);
    assert.equal(aliceP2Denied.code, 'FORBIDDEN');

    for (const deniedActor of [
      fx.users.owner.actor,
      fx.users.removedMember.actor,
      fx.users.leftMember.actor,
      fx.users.sysAdmin.actor,
    ]) {
      const denied = await getProjectDetails(
        { actorUser: deniedActor, projectId: p1Id },
        { dbOverride: trx },
      );
      assert.equal(denied.ok, false);
      assert.equal(denied.status, 403);
      assert.equal(denied.code, 'FORBIDDEN');
    }

    // Update: Project Leader Alice cannot update project definition; Team Leader can
    const aliceUpdateDenied = await updateProject(
      {
        actorUser: fx.users.alice.actor,
        projectId: p1Id,
        payload: { name: 'Unauthorized Rename' },
      },
      { dbOverride: trx },
    );
    assert.equal(aliceUpdateDenied.ok, false);
    assert.equal(aliceUpdateDenied.status, 403);
    assert.equal(aliceUpdateDenied.code, 'TEAM_LEADER_REQUIRED');

    const updated = await updateProject(
      {
        actorUser: fx.users.leader.actor,
        projectId: p1Id,
        payload: {
          name: `${prefix} Project One Updated`,
          description: null,
          timezone: null,
        },
      },
      { dbOverride: trx },
    );
    assert.equal(updated.ok, true);
    assert.equal(updated.status, 200);
    assert.equal(updated.project.name, `${prefix} Project One Updated`);
    assert.equal(updated.project.description, null);
    assert.equal(updated.project.timezone, null);
  });
});

test('Live MySQL (smarttask_test): Archive blocks when pending project task_requests exist and succeeds otherwise, preserving memberships', async () => {
  const prefix = buildRunPrefix('p3a_archive');

  await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedPhase3AFixtures(trx, prefix);

    const p1Res = await createProject(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: { name: `${prefix} Pending Blocked Project` },
      },
      { dbOverride: trx },
    );
    const p1Id = p1Res.project.id;

    const p2Res = await createProject(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: { name: `${prefix} Archivable Project` },
      },
      { dbOverride: trx },
    );
    const p2Id = p2Res.project.id;

    const [p2MembershipIdRaw] = await trx('project_memberships').insert({
      project_id: p2Id,
      team_id: fx.teams.activeTeamId,
      team_membership_id: fx.teamMembershipIds.aliceMembershipId,
      user_id: fx.users.alice.userId,
      project_role: 'project_leader',
      status: 'active',
      added_by: fx.users.leader.userId,
      removed_at: null,
    });
    const p2MembershipId = Number(p2MembershipIdRaw);

    // Pending project request on P1 blocks archival
    const [pendingReqIdRaw] = await trx('task_requests').insert({
      request_type: 'task_creation',
      scope_type: 'project',
      team_id: fx.teams.activeTeamId,
      project_id: p1Id,
      task_id: null,
      resulting_task_id: null,
      requester_id: fx.users.alice.userId,
      status: 'pending',
      payload_json: JSON.stringify({ title: 'Pending task request' }),
      requester_reason: 'Need new task for phase 3a archival test',
      resolved_at: null,
    });
    const pendingReqId = Number(pendingReqIdRaw);

    // Approved project request on P2 and pending team request do NOT block P2 archival
    await trx('task_requests').insert({
      request_type: 'task_creation',
      scope_type: 'project',
      team_id: fx.teams.activeTeamId,
      project_id: p2Id,
      task_id: null,
      resulting_task_id: null,
      requester_id: fx.users.alice.userId,
      status: 'approved',
      payload_json: JSON.stringify({ title: 'Approved request' }),
      requester_reason: 'Already resolved request',
      resolved_at: fx.now,
    });
    await trx('task_requests').insert({
      request_type: 'task_creation',
      scope_type: 'team',
      team_id: fx.teams.activeTeamId,
      project_id: null,
      task_id: null,
      resulting_task_id: null,
      requester_id: fx.users.alice.userId,
      status: 'pending',
      payload_json: JSON.stringify({ title: 'Team-level pending request' }),
      requester_reason: 'Team scoped request should not block project archive',
      resolved_at: null,
    });

    const blockedArchive = await archiveProject(
      { actorUser: fx.users.leader.actor, projectId: p1Id, payload: {} },
      { dbOverride: trx },
    );
    assert.equal(blockedArchive.ok, false);
    assert.equal(blockedArchive.status, 409);
    assert.equal(blockedArchive.code, 'PROJECT_HAS_PENDING_REQUESTS');

    const p1AfterBlock = await trx('projects').where({ id: p1Id }).first();
    assert.equal(p1AfterBlock.status, 'active');

    const pendingReqAfterBlock = await trx('task_requests')
      .where({ id: pendingReqId })
      .first();
    assert.equal(pendingReqAfterBlock.status, 'pending');

    // Clean archive on P2 succeeds and preserves existing project_memberships and 0 approval_decisions
    const archived = await archiveProject(
      { actorUser: fx.users.leader.actor, projectId: p2Id, payload: {} },
      { dbOverride: trx },
    );
    assert.equal(archived.ok, true);
    assert.equal(archived.status, 200);
    assert.equal(archived.project.status, 'archived');
    assert.ok(archived.project.archivedAt !== null);

    const p2MembershipAfterArchive = await trx('project_memberships')
      .where({ id: p2MembershipId })
      .first();
    assert.equal(p2MembershipAfterArchive.status, 'active');

    // Archived project rejects subsequent detail read, update, and re-archive with 409
    assert.equal(
      (
        await getProjectDetails(
          { actorUser: fx.users.leader.actor, projectId: p2Id },
          { dbOverride: trx },
        )
      ).status,
      409,
    );
    assert.equal(
      (
        await updateProject(
          {
            actorUser: fx.users.leader.actor,
            projectId: p2Id,
            payload: { name: 'After Archive' },
          },
          { dbOverride: trx },
        )
      ).status,
      409,
    );
    assert.equal(
      (
        await archiveProject(
          { actorUser: fx.users.leader.actor, projectId: p2Id, payload: {} },
          { dbOverride: trx },
        )
      ).status,
      409,
    );
  });
});

test('Live MySQL (smarttask_test): Transaction rollback leaves zero persisted fixtures or projects on inner failure and outer rollback', async () => {
  const prefix = buildRunPrefix('p3a_rollback');
  const rolledBackProjectName = `${prefix} Must Not Persist`;
  const innerFailedProjectName = `${prefix} Inner Savepoint Failure`;

  const captured = await withRolledBackTestTransaction(db, async (trx) => {
    const fx = await seedPhase3AFixtures(trx, prefix);

    // 1. Real outer-transaction write
    const created = await createProject(
      {
        actorUser: fx.users.leader.actor,
        teamId: fx.teams.activeTeamId,
        payload: { name: rolledBackProjectName },
      },
      { dbOverride: trx },
    );
    assert.equal(created.ok, true);

    // Uncommitted row inside outer trx must NOT be visible on a separate snapshot query outside trx
    const externalBeforeRollback = await db('projects').where({
      name: rolledBackProjectName,
    });
    assert.equal(externalBeforeRollback.length, 0);

    // 2. Inner savepoint / MySQL FK constraint rollback verification
    await assert.rejects(
      () =>
        trx.transaction(async (savepointTrx) => {
          await savepointTrx('projects').insert({
            team_id: fx.teams.activeTeamId,
            name: innerFailedProjectName,
            description: null,
            timezone: null,
            status: 'active',
            created_by: fx.users.leader.userId,
            archived_at: null,
          });
          // Violates fk_projects_team (MySQL ER_NO_REFERENCED_ROW_2) forcing savepoint rollback
          await savepointTrx('projects').insert({
            team_id: 999999999,
            name: `${prefix} Bad FK`,
            description: null,
            timezone: null,
            status: 'active',
            created_by: fx.users.leader.userId,
            archived_at: null,
          });
        }),
      (err) => err && (err.errno === 1452 || err.code === 'ER_NO_REFERENCED_ROW_2'),
    );

    const innerLeftover = await trx('projects').where({
      name: innerFailedProjectName,
    });
    assert.equal(innerLeftover.length, 0);

    return {
      projectId: created.project.id,
      teamId: fx.teams.activeTeamId,
      teamSlug: fx.teams.activeTeamSlug,
      leaderUsername: fx.users.leader.username,
    };
  });

  // After outer transaction rollback completes, zero rows remain in smarttask_test
  const persistedProjects = await db('projects').where({
    name: rolledBackProjectName,
  });
  assert.equal(persistedProjects.length, 0);

  const persistedTeams = await db('teams').where({
    slug: captured.teamSlug,
  });
  assert.equal(persistedTeams.length, 0);

  const persistedUsers = await db('users').where({
    username: captured.leaderUsername,
  });
  assert.equal(persistedUsers.length, 0);
});
