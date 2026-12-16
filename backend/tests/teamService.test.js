const test = require('node:test');
const assert = require('node:assert/strict');

const {
  CANONICAL_LOCK_ORDER,
} = require('../src/services/authorizationService');
const {
  archiveTeam,
  createTeam,
  getTeamDetails,
  listTeamMembers,
  listTeams,
  updateTeam,
} = require('../src/services/teamService');

function createFakeTeamDb({
  users = [],
  teams = [],
  teamMemberships = [],
  teamMembershipEvents = [],
  taskRequests = [],
  teamOwnershipTransfers = [],
  teamInvitations = [],
  notifications = [],
  failOnInsertTable = null,
  failOnUpdateTable = null,
} = {}) {
  const state = {
    users: users.map((u) => ({ ...u })),
    teams: teams.map((t) => ({ ...t })),
    team_memberships: teamMemberships.map((m) => ({ ...m })),
    team_membership_events: teamMembershipEvents.map((e) => ({ ...e })),
    task_requests: taskRequests.map((r) => ({ ...r })),
    team_ownership_transfers: teamOwnershipTransfers.map((tr) => ({ ...tr })),
    team_invitations: teamInvitations.map((inv) => ({ ...inv })),
    notifications: notifications.map((n) => ({ ...n })),
    nextIds: {
      teams: teams.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      team_memberships:
        teamMemberships.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      team_membership_events:
        teamMembershipEvents.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      notifications:
        notifications.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
    },
  };
  const forUpdateLog = [];

  function cloneState(src) {
    return {
      users: src.users.map((r) => ({ ...r })),
      teams: src.teams.map((r) => ({ ...r })),
      team_memberships: src.team_memberships.map((r) => ({ ...r })),
      team_membership_events: src.team_membership_events.map((r) => ({ ...r })),
      task_requests: src.task_requests.map((r) => ({ ...r })),
      team_ownership_transfers: src.team_ownership_transfers.map((r) => ({ ...r })),
      team_invitations: src.team_invitations.map((r) => ({ ...r })),
      notifications: src.notifications.map((r) => ({ ...r })),
      nextIds: { ...src.nextIds },
    };
  }

  function buildDbHandle(targetState) {
    function makeQuery(tableSpec) {
      const trimmedSpec = String(tableSpec).trim();
      const [baseTable] = trimmedSpec.split(/\s+as\s+/i);
      const alias = /\s+as\s+([^\s]+)$/i.exec(trimmedSpec)?.[1] || baseTable;
      const joins = [];
      const predicates = [];

      function runRows() {
        let rows = (targetState[baseTable] || []).map((r) => {
          const copy = { ...r };
          for (const [k, v] of Object.entries(r)) {
            copy[`${alias}.${k}`] = v;
          }
          return copy;
        });

        for (const j of joins) {
          const joinRows = targetState[j.tbl] || [];
          const readVal = (lRow, rRow, colExpr) => {
            if (colExpr.startsWith(`${j.alias}.`)) {
              return rRow[colExpr.slice(j.alias.length + 1)];
            }
            return lRow[colExpr] ?? lRow[colExpr.split('.').pop()];
          };
          const mergedRows = [];
          for (const l of rows) {
            const matches = joinRows.filter(
              (r) => readVal(l, r, j.leftCol) === readVal(l, r, j.rightCol),
            );
            for (const m of matches) {
              const merged = { ...l };
              for (const [k, v] of Object.entries(m)) {
                merged[`${j.alias}.${k}`] = v;
                if (!(k in merged)) {
                  merged[k] = v;
                }
              }
              if (baseTable === 'team_memberships' && j.tbl === 'teams') {
                merged.membership_id = l.id;
                merged.membership_status = l.status;
                merged.id = m.id;
                merged.status = m.status;
              }
              mergedRows.push(merged);
            }
          }
          rows = mergedRows;
        }

        return rows.filter((row) =>
          predicates.every((p) => {
            if (p.type === 'eqObj') {
              return Object.entries(p.obj).every(([k, v]) => row[k] === v);
            }
            if (p.type === 'in') {
              return p.vals.includes(row[p.col]);
            }
            return true;
          }),
        );
      }

      const q = {
        select() {
          return q;
        },
        innerJoin(spec, leftCol, rightCol) {
          const parts = String(spec).trim();
          const [tbl] = parts.split(/\s+as\s+/i);
          const jAlias = /\s+as\s+([^\s]+)$/i.exec(parts)?.[1] || tbl;
          joins.push({ tbl, alias: jAlias, leftCol, rightCol });
          return q;
        },
        where(obj) {
          if (obj && typeof obj === 'object') {
            predicates.push({ type: 'eqObj', obj });
          }
          return q;
        },
        whereIn(col, vals) {
          predicates.push({ type: 'in', col, vals });
          return q;
        },
        orderBy() {
          return q;
        },
        forUpdate() {
          forUpdateLog.push(baseTable);
          return q;
        },
        async first() {
          return runRows()[0];
        },
        async insert(payload) {
          if (failOnInsertTable === baseTable) {
            throw new Error(`Simulated insert failure on ${baseTable}`);
          }
          const now = new Date('2026-12-14T00:00:00.000Z');
          if (baseTable === 'teams') {
            if (targetState.teams.some((t) => t.slug === payload.slug)) {
              const dupErr = new Error('ER_DUP_ENTRY: uq_teams_slug');
              dupErr.code = 'ER_DUP_ENTRY';
              dupErr.errno = 1062;
              throw dupErr;
            }
            const id = targetState.nextIds.teams++;
            targetState.teams.push({
              ...payload,
              id,
              created_at: now,
              updated_at: now,
            });
            return [id];
          }
          if (baseTable === 'team_memberships') {
            const id = targetState.nextIds.team_memberships++;
            targetState.team_memberships.push({
              ...payload,
              id,
              joined_at: now,
              updated_at: now,
            });
            return [id];
          }
          if (baseTable === 'team_membership_events') {
            const id = targetState.nextIds.team_membership_events++;
            targetState.team_membership_events.push({
              ...payload,
              id,
              created_at: now,
            });
            return [id];
          }
          if (baseTable === 'notifications') {
            const id = targetState.nextIds.notifications++;
            targetState.notifications.push({
              ...payload,
              id,
              created_at: now,
            });
            return [id];
          }
          return [1];
        },
        async update(patch) {
          if (failOnUpdateTable === baseTable) {
            throw new Error(`Simulated update failure on ${baseTable}`);
          }
          const now = new Date('2026-12-14T00:05:00.000Z');
          const matches = runRows();
          for (const m of matches) {
            const target = (targetState[baseTable] || []).find((r) => r.id === m.id);
            if (!target) continue;
            for (const [k, v] of Object.entries(patch)) {
              target[k] = v && v.__now ? now : v;
            }
          }
          return matches.length;
        },
        then(resolve) {
          resolve(runRows());
        },
      };

      return q;
    }

    const db = (spec) => makeQuery(spec);
    db.fn = { now: () => ({ __now: true }) };
    db.transaction = async (work) => {
      // Simulate real MySQL transaction isolation + full rollback on error or negative result
      const staged = cloneState(state);
      const trx = buildDbHandle(staged);
      trx.fn = db.fn;
      trx.raw = async () => [[{ threadId: 901 }]];
      const result = await work(trx);
      // Commit staged state only if callback completed without throwing
      state.users = staged.users;
      state.teams = staged.teams;
      state.team_memberships = staged.team_memberships;
      state.team_membership_events = staged.team_membership_events;
      state.task_requests = staged.task_requests;
      state.team_ownership_transfers = staged.team_ownership_transfers;
      state.team_invitations = staged.team_invitations;
      state.notifications = staged.notifications;
      state.nextIds = staged.nextIds;
      return result;
    };
    return db;
  }

  const rootDb = buildDbHandle(state);
  rootDb.state = state;
  rootDb.forUpdateLog = forUpdateLog;
  return rootDb;
}

test('Team creation establishes creator as Team Owner and active team_member (not Team Leader) with audit event and canonical lock order', async () => {
  const db = createFakeTeamDb({
    users: [{ id: 10, username: 'alice', display_name: 'Alice Dev', timezone: 'Asia/Manila' }],
  });

  const result = await createTeam(
    {
      actorUser: {
        id: 10,
        accountRole: 'standard_user',
        accountStatus: 'active',
        timezone: 'Asia/Manila',
      },
      payload: {
        name: '  Engineering Core  ',
        // Attempted role/owner spoofing must be ignored
        ownerUserId: 999,
        teamRole: 'team_leader',
      },
    },
    { dbOverride: db },
  );

  assert.equal(result.ok, true);
  assert.equal(result.status, 201);
  assert.equal(result.team.name, 'Engineering Core');
  assert.equal(result.team.slug, 'engineering-core');
  assert.equal(result.team.ownerUserId, 10);
  assert.equal(result.team.createdBy, 10);
  assert.equal(result.team.timezone, 'Asia/Manila');
  assert.equal(result.team.membership.teamRole, 'team_member');
  assert.equal(result.team.membership.isOwner, true);
  assert.equal(result.team.membership.isTeamLeader, false);

  // Verify persisted membership & audit event
  assert.equal(db.state.teams.length, 1);
  assert.equal(db.state.team_memberships.length, 1);
  assert.equal(db.state.team_memberships[0].team_role, 'team_member');
  assert.equal(db.state.team_membership_events.length, 1);
  assert.equal(db.state.team_membership_events[0].event_type, 'added');
  assert.equal(db.state.team_membership_events[0].new_role, 'team_member');

  // Verify canonical lock order on readback inside mutation
  assert.deepEqual(db.forUpdateLog, ['teams', 'team_memberships']);
});

test('Team creation rolls back completely if membership event insert fails and rejects duplicate explicit slugs', async () => {
  const failingDb = createFakeTeamDb({
    users: [{ id: 10, username: 'alice', display_name: 'Alice Dev' }],
    failOnInsertTable: 'team_membership_events',
  });

  await assert.rejects(
    () =>
      createTeam(
        {
          actorUser: { id: 10, accountRole: 'standard_user', accountStatus: 'active' },
          payload: { name: 'Rollback Team' },
        },
        { dbOverride: failingDb },
      ),
    /Simulated insert failure on team_membership_events/,
  );

  // Entire transaction rolled back: zero teams or memberships persisted
  assert.equal(failingDb.state.teams.length, 0);
  assert.equal(failingDb.state.team_memberships.length, 0);
  assert.equal(failingDb.state.team_membership_events.length, 0);

  // Explicit duplicate slug -> 409 SLUG_TAKEN; auto-generated collision allocates unique suffix
  const slugDb = createFakeTeamDb({
    teams: [
      {
        id: 1,
        name: 'Alpha Team',
        slug: 'alpha-team',
        owner_user_id: 1,
        timezone: 'UTC',
        status: 'active',
        created_by: 1,
      },
    ],
  });

  const explicitDup = await createTeam(
    {
      actorUser: { id: 2, accountRole: 'standard_user' },
      payload: { name: 'Another Alpha', slug: 'alpha-team' },
    },
    { dbOverride: slugDb },
  );
  assert.equal(explicitDup.ok, false);
  assert.equal(explicitDup.status, 409);
  assert.equal(explicitDup.code, 'SLUG_TAKEN');

  const autoSlugRes = await createTeam(
    {
      actorUser: { id: 2, accountRole: 'standard_user' },
      payload: { name: 'Alpha Team' },
    },
    { dbOverride: slugDb },
  );
  assert.equal(autoSlugRes.ok, true);
  assert.match(autoSlugRes.team.slug, /^alpha-team-[0-9a-f]{6}$/);
});

test('Team list, details, and members enforce active membership, exclude removed/left users, block System Admin bypass, and keep Owner/Leader distinct without row locks', async () => {
  const db = createFakeTeamDb({
    users: [
      { id: 1, username: 'owner_u', display_name: 'Owner Member', email: 'owner@example.com', password_hash: 'secret' },
      { id: 2, username: 'leader_u', display_name: 'Team Lead', email: 'lead@example.com', password_hash: 'secret' },
      { id: 3, username: 'removed_u', display_name: 'Removed User', email: 'rem@example.com', password_hash: 'secret' },
      { id: 4, username: 'outsider', display_name: 'Outsider', email: 'out@example.com', password_hash: 'secret' },
      { id: 9, username: 'sysadmin', display_name: 'Sys Admin', email: 'admin@example.com', password_hash: 'secret' },
    ],
    teams: [
      { id: 10, name: 'Team One', slug: 'team-one', owner_user_id: 1, timezone: 'UTC', status: 'active', created_by: 1 },
      { id: 20, name: 'Team Two', slug: 'team-two', owner_user_id: 4, timezone: 'UTC', status: 'active', created_by: 4 },
    ],
    teamMemberships: [
      { id: 100, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active', joined_at: '2026-12-01T00:00:00.000Z' },
      { id: 101, team_id: 10, user_id: 2, team_role: 'team_leader', status: 'active', joined_at: '2026-12-02T00:00:00.000Z' },
      { id: 102, team_id: 10, user_id: 3, team_role: 'team_member', status: 'removed', joined_at: '2026-12-02T00:00:00.000Z' },
      { id: 103, team_id: 20, user_id: 4, team_role: 'team_leader', status: 'active', joined_at: '2026-12-02T00:00:00.000Z' },
    ],
  });

  // 1. User 1 lists only Team One
  const user1List = await listTeams({ actorUser: { id: 1 } }, { dbOverride: db });
  assert.equal(user1List.ok, true);
  assert.deepEqual(user1List.teams.map((t) => t.id), [10]);
  assert.equal(user1List.teams[0].membership.isOwner, true);
  assert.equal(user1List.teams[0].membership.isTeamLeader, false);

  // 2. Removed user sees 0 teams and gets 403 on details and members
  const removedList = await listTeams({ actorUser: { id: 3 } }, { dbOverride: db });
  assert.equal(removedList.ok, true);
  assert.deepEqual(removedList.teams, []);

  assert.equal(
    (await getTeamDetails({ actorUser: { id: 3 }, teamId: 10 }, { dbOverride: db })).status,
    403,
  );
  assert.equal(
    (await listTeamMembers({ actorUser: { id: 3 }, teamId: 10 }, { dbOverride: db })).status,
    403,
  );

  // 3. Cross-team outsider (user 4 in team 20) cannot read team 10
  assert.equal(
    (await getTeamDetails({ actorUser: { id: 4 }, teamId: 10 }, { dbOverride: db })).status,
    403,
  );

  // 4. System Admin without membership gets 0 private teams and 403 on team details/members
  const sysAdmin = { id: 9, accountRole: 'system_admin', accountStatus: 'active' };
  const adminList = await listTeams({ actorUser: sysAdmin }, { dbOverride: db });
  assert.equal(adminList.ok, true);
  assert.deepEqual(adminList.teams, []);
  assert.equal(
    (await getTeamDetails({ actorUser: sysAdmin, teamId: 10 }, { dbOverride: db })).status,
    403,
  );
  assert.equal(
    (await listTeamMembers({ actorUser: sysAdmin, teamId: 10 }, { dbOverride: db })).status,
    403,
  );

  // 5. Team members list returns only active members with distinct Owner vs Team Leader flags and no email/password_hash
  const membersRes = await listTeamMembers({ actorUser: { id: 2 }, teamId: 10 }, { dbOverride: db });
  assert.equal(membersRes.ok, true);
  assert.equal(membersRes.members.length, 2);
  const ownerRow = membersRes.members.find((m) => m.userId === 1);
  const leaderRow = membersRes.members.find((m) => m.userId === 2);
  assert.equal(ownerRow.isOwner, true);
  assert.equal(ownerRow.isTeamLeader, false);
  assert.equal(leaderRow.isOwner, false);
  assert.equal(leaderRow.isTeamLeader, true);
  assert.equal('password_hash' in ownerRow, false);
  assert.equal('email' in ownerRow, false);

  // 6. Read endpoints never acquired row locks
  assert.equal(db.forUpdateLog.length, 0);
});

test('updateTeam restricts settings changes to Team Owner, enforces strict whitelist (name, timezone only), blocks archived/unauthorized actors, and rolls back on failure', async () => {
  const db = createFakeTeamDb({
    teams: [
      { id: 10, name: 'Core Team', slug: 'core-team', owner_user_id: 1, timezone: 'UTC', status: 'active', created_by: 1, archived_at: null },
      { id: 20, name: 'Other Team', slug: 'other-team', owner_user_id: 4, timezone: 'UTC', status: 'active', created_by: 4, archived_at: null },
      { id: 30, name: 'Archived Team', slug: 'archived-team', owner_user_id: 1, timezone: 'UTC', status: 'archived', created_by: 1, archived_at: new Date('2026-12-01T00:00:00.000Z') },
    ],
    teamMemberships: [
      { id: 100, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active' },
      { id: 101, team_id: 10, user_id: 2, team_role: 'team_leader', status: 'active' },
      { id: 102, team_id: 10, user_id: 3, team_role: 'team_member', status: 'active' },
      { id: 103, team_id: 10, user_id: 5, team_role: 'team_leader', status: 'removed' },
      { id: 104, team_id: 10, user_id: 6, team_role: 'team_member', status: 'left' },
      { id: 200, team_id: 20, user_id: 4, team_role: 'team_leader', status: 'active' },
      { id: 300, team_id: 30, user_id: 1, team_role: 'team_member', status: 'active' },
    ],
  });

  const actorOwner = { id: 1, accountRole: 'standard_user', accountStatus: 'active' };
  const actorLeader = { id: 2, accountRole: 'standard_user', accountStatus: 'active' };
  const actorMember = { id: 3, accountRole: 'standard_user', accountStatus: 'active' };
  const actorOtherOwner = { id: 4, accountRole: 'standard_user', accountStatus: 'active' };
  const actorRemoved = { id: 5, accountRole: 'standard_user', accountStatus: 'active' };
  const actorLeft = { id: 6, accountRole: 'standard_user', accountStatus: 'active' };
  const actorSysAdmin = { id: 9, accountRole: 'system_admin', accountStatus: 'active' };

  // Validation rejections
  for (const invalidPayload of [
    {},
    { name: 'A' },
    { name: 'X'.repeat(151) },
    { timezone: 'Mars/Olympus_Mons' },
    { timezone: '' },
    { timezone: null },
    { slug: 'new-slug' },
    { owner_user_id: 2 },
    { ownerUserId: 2 },
    { status: 'archived' },
    { created_by: 2 },
    { archived_at: '2026-12-01T00:00:00.000Z' },
    { unknownField: 'abc' },
  ]) {
    const res = await updateTeam(
      { actorUser: actorOwner, teamId: 10, payload: invalidPayload },
      { dbOverride: db },
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 422);
    assert.equal(res.code, 'VALIDATION_ERROR');
  }

  // Non-owner Team Leader & ordinary Member -> 403 TEAM_OWNER_REQUIRED
  for (const deniedActor of [actorLeader, actorMember]) {
    const res = await updateTeam(
      { actorUser: deniedActor, teamId: 10, payload: { name: 'Denied Rename' } },
      { dbOverride: db },
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 403);
    assert.equal(res.code, 'TEAM_OWNER_REQUIRED');
  }

  // Cross-team, removed, left, and system_admin -> 403 FORBIDDEN
  for (const outsider of [actorOtherOwner, actorRemoved, actorLeft, actorSysAdmin]) {
    const res = await updateTeam(
      { actorUser: outsider, teamId: 10, payload: { name: 'Outsider Rename' } },
      { dbOverride: db },
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 403);
    assert.equal(res.code, 'FORBIDDEN');
  }

  // Archived team -> 409 TEAM_ARCHIVED
  const archRes = await updateTeam(
    { actorUser: actorOwner, teamId: 30, payload: { name: 'Cannot Rename Archived' } },
    { dbOverride: db },
  );
  assert.equal(archRes.ok, false);
  assert.equal(archRes.status, 409);
  assert.equal(archRes.code, 'TEAM_ARCHIVED');

  // Owner updates name only, timezone only, then both fields
  const nameOnly = await updateTeam(
    { actorUser: actorOwner, teamId: 10, payload: { name: '  Platform Core  ' } },
    { dbOverride: db },
  );
  assert.equal(nameOnly.ok, true);
  assert.equal(nameOnly.status, 200);
  assert.equal(nameOnly.team.name, 'Platform Core');
  assert.equal(nameOnly.team.timezone, 'UTC');
  assert.equal(nameOnly.team.slug, 'core-team');

  const tzOnly = await updateTeam(
    { actorUser: actorOwner, teamId: 10, payload: { timezone: 'Asia/Manila' } },
    { dbOverride: db },
  );
  assert.equal(tzOnly.ok, true);
  assert.equal(tzOnly.team.name, 'Platform Core');
  assert.equal(tzOnly.team.timezone, 'Asia/Manila');

  const bothRes = await updateTeam(
    {
      actorUser: actorOwner,
      teamId: 10,
      payload: { name: 'Platform Squad', timezone: 'America/New_York' },
    },
    { dbOverride: db },
  );
  assert.equal(bothRes.ok, true);
  assert.equal(bothRes.team.name, 'Platform Squad');
  assert.equal(bothRes.team.timezone, 'America/New_York');
  assert.equal(bothRes.team.slug, 'core-team');
  assert.equal(bothRes.team.ownerUserId, 1);

  // Injected update failure rolls back cleanly
  const failDb = createFakeTeamDb({
    teams: [{ id: 10, name: 'Before Fail', slug: 'before-fail', owner_user_id: 1, timezone: 'UTC', status: 'active', created_by: 1 }],
    teamMemberships: [{ id: 100, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active' }],
    failOnUpdateTable: 'teams',
  });
  await assert.rejects(
    () => updateTeam({ actorUser: actorOwner, teamId: 10, payload: { name: 'After Fail' } }, { dbOverride: failDb }),
    /Simulated update failure on teams/,
  );
  assert.equal(failDb.state.teams[0].name, 'Before Fail');
});

test('archiveTeam enforces Owner-only governance, blocks pending requests/transfers, revokes pending invitations, notifies active members, preserves history, and rolls back on notification failure', async () => {
  const actorOwner = { id: 1, accountRole: 'standard_user', accountStatus: 'active' };
  const actorLeader = { id: 2, accountRole: 'standard_user', accountStatus: 'active' };
  const actorMember = { id: 3, accountRole: 'standard_user', accountStatus: 'active' };
  const actorRemoved = { id: 4, accountRole: 'standard_user', accountStatus: 'active' };
  const actorSysAdmin = { id: 9, accountRole: 'system_admin', accountStatus: 'active' };

  // 1. Pending task_requests blocks archive with 409 TEAM_HAS_PENDING_REQUESTS
  const reqBlockedDb = createFakeTeamDb({
    teams: [{ id: 10, name: 'Team Req', slug: 'team-req', owner_user_id: 1, timezone: 'UTC', status: 'active', created_by: 1, archived_at: null }],
    teamMemberships: [
      { id: 100, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active' },
      { id: 101, team_id: 10, user_id: 2, team_role: 'team_leader', status: 'active' },
      { id: 102, team_id: 10, user_id: 3, team_role: 'team_member', status: 'active' },
      { id: 103, team_id: 10, user_id: 4, team_role: 'team_member', status: 'removed' },
    ],
    taskRequests: [{ id: 501, team_id: 10, status: 'pending' }],
    teamInvitations: [{ id: 701, team_id: 10, status: 'pending', responded_at: null }],
  });

  // Non-owner Leader/Member -> 403 TEAM_OWNER_REQUIRED; Removed/SysAdmin -> 403 FORBIDDEN; unexpected body -> 422
  assert.equal(
    (await archiveTeam({ actorUser: actorLeader, teamId: 10 }, { dbOverride: reqBlockedDb })).code,
    'TEAM_OWNER_REQUIRED',
  );
  assert.equal(
    (await archiveTeam({ actorUser: actorMember, teamId: 10 }, { dbOverride: reqBlockedDb })).code,
    'TEAM_OWNER_REQUIRED',
  );
  assert.equal(
    (await archiveTeam({ actorUser: actorRemoved, teamId: 10 }, { dbOverride: reqBlockedDb })).code,
    'FORBIDDEN',
  );
  assert.equal(
    (await archiveTeam({ actorUser: actorSysAdmin, teamId: 10 }, { dbOverride: reqBlockedDb })).code,
    'FORBIDDEN',
  );
  assert.equal(
    (await archiveTeam({ actorUser: actorOwner, teamId: 10, payload: { extra: true } }, { dbOverride: reqBlockedDb })).status,
    422,
  );

  const blockedReqRes = await archiveTeam(
    { actorUser: actorOwner, teamId: 10 },
    { dbOverride: reqBlockedDb },
  );
  assert.equal(blockedReqRes.status, 409);
  assert.equal(blockedReqRes.code, 'TEAM_HAS_PENDING_REQUESTS');
  assert.equal(reqBlockedDb.state.teams[0].status, 'active');
  assert.equal(reqBlockedDb.state.team_invitations[0].status, 'pending');

  // 2. Pending team_ownership_transfers blocks archive with 409 TEAM_HAS_PENDING_OWNERSHIP_TRANSFER
  reqBlockedDb.state.task_requests[0].status = 'approved';
  reqBlockedDb.state.team_ownership_transfers.push({ id: 801, team_id: 10, status: 'pending' });
  const blockedTransferRes = await archiveTeam(
    { actorUser: actorOwner, teamId: 10, payload: {} },
    { dbOverride: reqBlockedDb },
  );
  assert.equal(blockedTransferRes.status, 409);
  assert.equal(blockedTransferRes.code, 'TEAM_HAS_PENDING_OWNERSHIP_TRANSFER');
  assert.equal(reqBlockedDb.state.teams[0].status, 'active');
  assert.equal(reqBlockedDb.state.team_invitations[0].status, 'pending');

  // 3. Clean archive succeeds, revokes pending invitations, notifies active members, follows canonical lock order
  reqBlockedDb.state.team_ownership_transfers[0].status = 'declined';
  reqBlockedDb.state.team_invitations.push({ id: 702, team_id: 10, status: 'accepted', responded_at: new Date('2026-12-01T00:00:00.000Z') });
  reqBlockedDb.forUpdateLog.length = 0;

  const archivedRes = await archiveTeam(
    { actorUser: actorOwner, teamId: 10, payload: {} },
    { dbOverride: reqBlockedDb },
  );
  assert.equal(archivedRes.ok, true);
  assert.equal(archivedRes.status, 200);
  assert.equal(archivedRes.team.status, 'archived');
  assert.ok(archivedRes.team.archivedAt);
  assert.deepEqual(archivedRes.revokedInvitationIds, [701]);
  assert.deepEqual(archivedRes.notifiedMemberIds, [1, 2, 3]);
  assert.equal(reqBlockedDb.state.team_invitations[0].status, 'revoked');
  assert.ok(reqBlockedDb.state.team_invitations[0].responded_at);
  assert.equal(reqBlockedDb.state.team_invitations[1].status, 'accepted');
  // Historical active/removed memberships remain intact
  assert.equal(reqBlockedDb.state.team_memberships.filter((m) => m.status === 'active').length, 3);
  assert.equal(reqBlockedDb.state.notifications.length, 3);
  assert.ok(reqBlockedDb.state.notifications.every((n) => n.notification_type === 'team_archived'));

  // Assert canonical lock order strictly monotonic
  const orderMap = new Map(CANONICAL_LOCK_ORDER.map((t, idx) => [t, idx]));
  let maxIdx = -1;
  for (const tbl of reqBlockedDb.forUpdateLog) {
    const idx = orderMap.get(tbl);
    assert.notEqual(idx, undefined);
    assert.ok(idx >= maxIdx, `Lock order violated at ${tbl}: ${reqBlockedDb.forUpdateLog.join(' -> ')}`);
    maxIdx = idx;
  }

  // Repeat archive -> 409 TEAM_ARCHIVED; subsequent reads & updates -> 409 TEAM_ARCHIVED; listTeams -> empty
  assert.equal(
    (await archiveTeam({ actorUser: actorOwner, teamId: 10 }, { dbOverride: reqBlockedDb })).code,
    'TEAM_ARCHIVED',
  );
  assert.equal(
    (await getTeamDetails({ actorUser: actorOwner, teamId: 10 }, { dbOverride: reqBlockedDb })).code,
    'TEAM_ARCHIVED',
  );
  assert.equal(
    (await listTeams({ actorUser: actorOwner }, { dbOverride: reqBlockedDb })).teams.length,
    0,
  );

  // 4. Notification insert failure rolls back archive & invitation revocation atomically
  const rollbackDb = createFakeTeamDb({
    teams: [{ id: 10, name: 'Rollback Team', slug: 'rb-team', owner_user_id: 1, timezone: 'UTC', status: 'active', created_by: 1, archived_at: null }],
    teamMemberships: [{ id: 100, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active' }],
    teamInvitations: [{ id: 701, team_id: 10, status: 'pending', responded_at: null }],
    failOnInsertTable: 'notifications',
  });
  await assert.rejects(
    () => archiveTeam({ actorUser: actorOwner, teamId: 10 }, { dbOverride: rollbackDb }),
    /Simulated insert failure on notifications/,
  );
  assert.equal(rollbackDb.state.teams[0].status, 'active');
  assert.equal(rollbackDb.state.teams[0].archived_at, null);
  assert.equal(rollbackDb.state.team_invitations[0].status, 'pending');
  assert.equal(rollbackDb.state.notifications.length, 0);
});
