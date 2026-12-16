const test = require('node:test');
const assert = require('node:assert/strict');

const { CANONICAL_LOCK_ORDER } = require('../src/services/authorizationService');
const {
  grantCoLeaderDelegation,
  listTeamDelegations,
  revokeCoLeaderDelegation,
} = require('../src/services/coLeaderDelegationService');
const { createNotification } = require('../src/services/notificationService');

function cloneRow(row) {
  const copy = { ...row };
  for (const [k, v] of Object.entries(copy)) {
    if (v instanceof Date) {
      copy[k] = new Date(v.getTime());
    }
  }
  return copy;
}

function createFakeDelegationDb({
  users = [],
  teams = [],
  teamMemberships = [],
  coLeaderDelegations = [],
  coLeaderDelegationEvents = [],
  notifications = [],
  failOnInsertTable = null,
  simulateLockSerialization = false,
  bypassDuplicatePreCheckOnce = false,
} = {}) {
  const state = {
    users: users.map(cloneRow),
    teams: teams.map(cloneRow),
    team_memberships: teamMemberships.map(cloneRow),
    co_leader_delegations: coLeaderDelegations.map(cloneRow),
    co_leader_delegation_events: coLeaderDelegationEvents.map(cloneRow),
    notifications: notifications.map(cloneRow),
    nextIds: {
      co_leader_delegations:
        coLeaderDelegations.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      co_leader_delegation_events:
        coLeaderDelegationEvents.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) +
        1,
      notifications:
        notifications.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
    },
  };

  const txForUpdateLogs = [];
  let txQueue = Promise.resolve();
  let skipPreCheckRemaining = bypassDuplicatePreCheckOnce ? 1 : 0;

  function cloneState(src) {
    const out = { nextIds: { ...src.nextIds } };
    for (const key of Object.keys(src)) {
      if (key !== 'nextIds') out[key] = src[key].map(cloneRow);
    }
    return out;
  }

  function commitState(nextState) {
    for (const key of Object.keys(nextState)) {
      state[key] =
        key === 'nextIds'
          ? { ...nextState.nextIds }
          : nextState[key].map(cloneRow);
    }
  }

  function buildHandle(targetState, activeForUpdateLog = null) {
    function makeQuery(tableSpec) {
      const baseTable = String(tableSpec).trim().split(/\s+as\s+/i)[0];
      const predicates = [];
      const orders = [];
      let selectedCols = null;

      function matches(row) {
        return predicates.every((p) => {
          if (p.type === 'eqObj') {
            return Object.entries(p.obj).every(([k, v]) => row[k] === v);
          }
          if (p.type === 'eq') {
            return row[p.col] === p.val;
          }
          if (p.type === 'in') {
            return p.values.includes(row[p.col]);
          }
          return true;
        });
      }

      function runRows() {
        const filtered = (targetState[baseTable] || [])
          .filter(matches)
          .map((r) => ({ ...r }));

        if (orders.length > 0) {
          filtered.sort((a, b) => {
            for (const ord of orders) {
              const av = a[ord.col];
              const bv = b[ord.col];
              if (av === bv) continue;
              return ord.dir === 'desc' ? (av < bv ? 1 : -1) : av < bv ? -1 : 1;
            }
            return 0;
          });
        }

        if (!selectedCols || selectedCols.length === 0 || selectedCols.includes('*')) {
          return filtered;
        }
        return filtered.map((r) => {
          const out = {};
          for (const c of selectedCols) {
            out[c] = r[c];
          }
          return out;
        });
      }

      const q = {
        select(...cols) {
          selectedCols = cols.flat();
          return q;
        },
        where(arg1, arg2) {
          if (typeof arg1 === 'object' && arg1 !== null) {
            predicates.push({ type: 'eqObj', obj: arg1 });
          } else if (arguments.length >= 2) {
            predicates.push({ type: 'eq', col: arg1, val: arg2 });
          }
          return q;
        },
        whereIn(col, values) {
          predicates.push({ type: 'in', col, values });
          return q;
        },
        orderBy(col, dir = 'asc') {
          orders.push({ col, dir: String(dir).toLowerCase() });
          return q;
        },
        forUpdate() {
          if (activeForUpdateLog) {
            activeForUpdateLog.push(baseTable);
          }
          return q;
        },
        async first() {
          if (
            baseTable === 'co_leader_delegations' &&
            skipPreCheckRemaining > 0 &&
            predicates.some(
              (p) => p.type === 'eqObj' && p.obj.status === 'active',
            )
          ) {
            skipPreCheckRemaining -= 1;
            return undefined;
          }
          return runRows()[0];
        },
        async insert(payload) {
          if (failOnInsertTable && baseTable === failOnInsertTable) {
            const err = new Error(`Simulated insert failure on ${baseTable}`);
            err.code = 'SIMULATED_DB_FAILURE';
            throw err;
          }
          const now = new Date();
          const row = {};
          for (const [k, v] of Object.entries(payload)) {
            row[k] = v && v.__now ? now : v;
          }
          if (!('id' in row)) {
            const nextId = targetState.nextIds[baseTable] || 1;
            targetState.nextIds[baseTable] = nextId + 1;
            row.id = nextId;
          }
          if (baseTable === 'co_leader_delegations') {
            row.granted_at = row.granted_at || now;
            if (row.status === 'active') {
              const dup = targetState.co_leader_delegations.find(
                (d) =>
                  Number(d.team_membership_id) === Number(row.team_membership_id) &&
                  d.category === row.category &&
                  d.status === 'active',
              );
              if (dup) {
                const err = new Error(
                  "Duplicate entry for key 'uq_co_leader_active_delegation'",
                );
                err.code = 'ER_DUP_ENTRY';
                err.errno = 1062;
                err.sqlMessage = err.message;
                throw err;
              }
            }
          } else if (baseTable === 'co_leader_delegation_events') {
            row.created_at = row.created_at || now;
          } else if (baseTable === 'notifications') {
            row.created_at = row.created_at || now;
            const dup = targetState.notifications.find(
              (n) =>
                Number(n.recipient_user_id) === Number(row.recipient_user_id) &&
                n.idempotency_key === row.idempotency_key,
            );
            if (dup) {
              const err = new Error(
                "Duplicate entry for key 'uq_notifications_recipient_idempotency'",
              );
              err.code = 'ER_DUP_ENTRY';
              err.errno = 1062;
              err.sqlMessage = err.message;
              throw err;
            }
          }

          targetState[baseTable].push(row);
          return [row.id];
        },
        async update(patch) {
          const now = new Date();
          const matchedRows = runRows();
          for (const r of matchedRows) {
            const target = targetState[baseTable].find((x) => x.id === r.id);
            if (!target) continue;
            for (const [k, v] of Object.entries(patch)) {
              target[k] = v && v.__now ? now : v;
            }
          }
          return matchedRows.length;
        },
        then(resolve, reject) {
          try {
            resolve(runRows());
          } catch (err) {
            if (reject) reject(err);
          }
        },
      };

      return q;
    }

    return Object.assign((tbl) => makeQuery(tbl), {
      fn: { now: () => ({ __now: true }) },
      async raw() {
        return [[]];
      },
      async transaction(callback) {
        const execTx = async () => {
          const txState = cloneState(targetState);
          const txForUpdate = [];
          const trx = buildHandle(txState, txForUpdate);
          const result = await callback(trx);
          commitState(txState);
          txForUpdateLogs.push(txForUpdate);
          return result;
        };

        if (!simulateLockSerialization) {
          return execTx();
        }
        const next = txQueue.then(execTx, execTx);
        txQueue = next.catch(() => {});
        return next;
      },
    });
  }

  const handle = buildHandle(state);
  handle._state = state;
  handle._txForUpdateLogs = txForUpdateLogs;
  return handle;
}

function buildSeedFixtures() {
  return {
    users: [
      { id: 1, username: 'owner', display_name: 'Team Owner', account_status: 'active' },
      { id: 2, username: 'leader', display_name: 'Team Leader', account_status: 'active' },
      { id: 3, username: 'alice', display_name: 'Alice Member', account_status: 'active' },
      { id: 4, username: 'bob', display_name: 'Bob Member', account_status: 'active' },
      { id: 5, username: 'removed_u', display_name: 'Removed User', account_status: 'active' },
      { id: 6, username: 'left_u', display_name: 'Left User', account_status: 'active' },
      { id: 7, username: 'beta_leader', display_name: 'Beta Leader', account_status: 'active' },
      { id: 9, username: 'sysadmin', display_name: 'System Admin', account_status: 'active' },
    ],
    teams: [
      { id: 10, name: 'Team Alpha', slug: 'team-alpha', owner_user_id: 1, timezone: 'UTC', status: 'active' },
      { id: 20, name: 'Team Beta', slug: 'team-beta', owner_user_id: 7, timezone: 'UTC', status: 'active' },
      { id: 30, name: 'Archived Team', slug: 'archived-team', owner_user_id: 2, timezone: 'UTC', status: 'archived' },
    ],
    teamMemberships: [
      { id: 21, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active' },
      { id: 22, team_id: 10, user_id: 2, team_role: 'team_leader', status: 'active' },
      { id: 23, team_id: 10, user_id: 3, team_role: 'team_member', status: 'active' },
      { id: 24, team_id: 10, user_id: 4, team_role: 'team_member', status: 'active' },
      { id: 25, team_id: 10, user_id: 5, team_role: 'team_member', status: 'removed' },
      { id: 26, team_id: 10, user_id: 6, team_role: 'team_member', status: 'left' },
      { id: 27, team_id: 20, user_id: 7, team_role: 'team_leader', status: 'active' },
      { id: 28, team_id: 20, user_id: 4, team_role: 'team_member', status: 'active' },
      { id: 29, team_id: 30, user_id: 2, team_role: 'team_leader', status: 'active' },
      { id: 30, team_id: 30, user_id: 3, team_role: 'team_member', status: 'active' },
    ],
  };
}

function actor(id, accountRole = 'standard_user') {
  return {
    id,
    accountRole,
    accountStatus: 'active',
    emailVerified: true,
    timezone: 'UTC',
  };
}

test('Successful grant, listing visibility, revocation, revoked history, and re-grant after revocation', async () => {
  const db = createFakeDelegationDb(buildSeedFixtures());

  // 1. Grant workload_redistribution to Alice (user 3)
  const granted = await grantCoLeaderDelegation(
    {
      actorUser: actor(2),
      teamId: 10,
      targetUserId: 3,
      payload: {
        category: 'workload_redistribution',
        reason: 'Coordinate Q4 workload redistribution',
      },
    },
    { dbOverride: db },
  );
  assert.equal(granted.ok, true);
  assert.equal(granted.status, 201);
  assert.equal(granted.delegation.userId, 3);
  assert.equal(granted.delegation.category, 'workload_redistribution');
  assert.equal(granted.delegation.status, 'active');
  assert.equal(granted.delegation.events.length, 1);
  assert.equal(granted.delegation.events[0].eventType, 'granted');
  assert.equal(db._state.notifications.length, 1);
  assert.equal(
    db._state.notifications[0].notification_type,
    'co_leader_delegation_granted',
  );

  // 2. Listing by Team Leader returns active delegation
  const leaderList = await listTeamDelegations(
    { actorUser: actor(2), teamId: 10, query: {} },
    { dbOverride: db },
  );
  assert.equal(leaderList.ok, true);
  assert.equal(leaderList.delegations.length, 1);

  // 3. Listing by Alice returns own active status; Bob (no delegation) gets []; Bob cannot filter Alice's userId or includeRevoked
  const aliceOwnList = await listTeamDelegations(
    { actorUser: actor(3), teamId: 10, query: {} },
    { dbOverride: db },
  );
  assert.equal(aliceOwnList.ok, true);
  assert.equal(aliceOwnList.delegations.length, 1);

  const bobOwnList = await listTeamDelegations(
    { actorUser: actor(4), teamId: 10, query: {} },
    { dbOverride: db },
  );
  assert.equal(bobOwnList.ok, true);
  assert.equal(bobOwnList.delegations.length, 0);

  const bobPeekAlice = await listTeamDelegations(
    { actorUser: actor(4), teamId: 10, query: { userId: '3' } },
    { dbOverride: db },
  );
  assert.equal(bobPeekAlice.ok, false);
  assert.equal(bobPeekAlice.status, 403);

  const aliceHistoryDenied = await listTeamDelegations(
    { actorUser: actor(3), teamId: 10, query: { includeRevoked: 'true' } },
    { dbOverride: db },
  );
  assert.equal(aliceHistoryDenied.ok, false);
  assert.equal(aliceHistoryDenied.status, 403);
  assert.equal(aliceHistoryDenied.code, 'TEAM_LEADER_REQUIRED');

  // 4. Duplicate active grant rejected with 409 DELEGATION_ALREADY_ACTIVE
  const dupGrant = await grantCoLeaderDelegation(
    {
      actorUser: actor(2),
      teamId: 10,
      targetUserId: 3,
      payload: {},
    },
    { dbOverride: db },
  );
  assert.equal(dupGrant.ok, false);
  assert.equal(dupGrant.status, 409);
  assert.equal(dupGrant.code, 'DELEGATION_ALREADY_ACTIVE');

  // 5. Revoke delegation -> records revoked_by, revoked_at, revoke_reason, event & notification
  const revoked = await revokeCoLeaderDelegation(
    {
      actorUser: actor(2),
      teamId: 10,
      targetUserId: 3,
      payload: { reason: 'Sprint rotation completed' },
    },
    { dbOverride: db },
  );
  assert.equal(revoked.ok, true);
  assert.equal(revoked.status, 200);
  assert.equal(revoked.delegation.status, 'revoked');
  assert.equal(revoked.delegation.revokedBy, 2);
  assert.ok(revoked.delegation.revokedAt !== null);
  assert.equal(revoked.delegation.revokeReason, 'Sprint rotation completed');
  assert.deepEqual(
    revoked.delegation.events.map((e) => e.eventType),
    ['granted', 'revoked'],
  );

  // Double revoke returns 409 DELEGATION_ALREADY_REVOKED
  const doubleRevoke = await revokeCoLeaderDelegation(
    { actorUser: actor(2), teamId: 10, targetUserId: 3, payload: {} },
    { dbOverride: db },
  );
  assert.equal(doubleRevoke.ok, false);
  assert.equal(doubleRevoke.status, 409);
  assert.equal(doubleRevoke.code, 'DELEGATION_ALREADY_REVOKED');

  // Active-only listing hides revoked; includeRevoked=true reveals revoked history for Team Leader
  assert.equal(
    (await listTeamDelegations({ actorUser: actor(2), teamId: 10 }, { dbOverride: db }))
      .delegations.length,
    0,
  );
  const withRevoked = await listTeamDelegations(
    { actorUser: actor(2), teamId: 10, query: { includeRevoked: 'true' } },
    { dbOverride: db },
  );
  assert.equal(withRevoked.delegations.length, 1);
  assert.equal(withRevoked.delegations[0].status, 'revoked');

  // 6. Re-grant after revocation creates a fresh episode while preserving episode 1
  const regranted = await grantCoLeaderDelegation(
    {
      actorUser: actor(2),
      teamId: 10,
      targetUserId: 3,
      payload: { reason: 'Re-enabled for Q1' },
    },
    { dbOverride: db },
  );
  assert.equal(regranted.ok, true);
  assert.equal(regranted.status, 201);
  assert.notEqual(regranted.delegation.id, granted.delegation.id);
  assert.equal(db._state.co_leader_delegations.length, 2);
});

test('Validation & strict authorization: category limit, Team Owner, System Admin, removed/left, Leader target, archived team, cross-team', async () => {
  const db = createFakeDelegationDb({
    ...buildSeedFixtures(),
    coLeaderDelegations: [
      {
        id: 70,
        team_membership_id: 28, // Bob in Team 20
        category: 'workload_redistribution',
        status: 'active',
        granted_by: 7,
        granted_at: new Date(),
      },
    ],
  });

  // Invalid category rejected with 422 DELEGATION_CATEGORY_NOT_ALLOWED
  for (const badCat of ['task_creation', 'deadline_priority_change', 'task_deletion', 'anything']) {
    const res = await grantCoLeaderDelegation(
      {
        actorUser: actor(2),
        teamId: 10,
        targetUserId: 3,
        payload: { category: badCat },
      },
      { dbOverride: db },
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 422);
    assert.equal(res.code, 'DELEGATION_CATEGORY_NOT_ALLOWED');
  }

  // Team Owner without team_leader denied (403 TEAM_LEADER_REQUIRED)
  const ownerGrant = await grantCoLeaderDelegation(
    { actorUser: actor(1), teamId: 10, targetUserId: 3, payload: {} },
    { dbOverride: db },
  );
  assert.equal(ownerGrant.ok, false);
  assert.equal(ownerGrant.status, 403);
  assert.equal(ownerGrant.code, 'TEAM_LEADER_REQUIRED');

  // System Admin without membership denied (403 FORBIDDEN)
  assert.equal(
    (
      await grantCoLeaderDelegation(
        { actorUser: actor(9, 'system_admin'), teamId: 10, targetUserId: 3, payload: {} },
        { dbOverride: db },
      )
    ).code,
    'FORBIDDEN',
  );
  assert.equal(
    (
      await listTeamDelegations(
        { actorUser: actor(9, 'system_admin'), teamId: 10, query: {} },
        { dbOverride: db },
      )
    ).code,
    'FORBIDDEN',
  );

  // Removed and left members cannot list, grant, or revoke
  for (const departedId of [5, 6]) {
    assert.equal(
      (
        await listTeamDelegations(
          { actorUser: actor(departedId), teamId: 10, query: {} },
          { dbOverride: db },
        )
      ).status,
      403,
    );
  }

  // Inactive/missing target member rejected with 404 TARGET_MEMBER_NOT_FOUND
  assert.equal(
    (
      await grantCoLeaderDelegation(
        { actorUser: actor(2), teamId: 10, targetUserId: 5, payload: {} },
        { dbOverride: db },
      )
    ).code,
    'TARGET_MEMBER_NOT_FOUND',
  );
  assert.equal(
    (
      await grantCoLeaderDelegation(
        { actorUser: actor(2), teamId: 10, targetUserId: 999, payload: {} },
        { dbOverride: db },
      )
    ).code,
    'TARGET_MEMBER_NOT_FOUND',
  );

  // Target already Team Leader rejected with 409 TARGET_ALREADY_TEAM_LEADER
  assert.equal(
    (
      await grantCoLeaderDelegation(
        { actorUser: actor(2), teamId: 10, targetUserId: 2, payload: {} },
        { dbOverride: db },
      )
    ).code,
    'TARGET_ALREADY_TEAM_LEADER',
  );

  // Archived team rejects mutations (409 TEAM_ARCHIVED) after Team Leader check, and rejects non-leader with 403 first
  assert.equal(
    (
      await grantCoLeaderDelegation(
        { actorUser: actor(3), teamId: 30, targetUserId: 3, payload: {} },
        { dbOverride: db },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await grantCoLeaderDelegation(
        { actorUser: actor(2), teamId: 30, targetUserId: 3, payload: {} },
        { dbOverride: db },
      )
    ).code,
    'TEAM_ARCHIVED',
  );

  // Cross-team isolation: Team 10 listing does NOT include Team 20 Bob's delegation (id 70);
  // revoking Bob in Team 10 fails with 404 DELEGATION_NOT_FOUND rather than touching Team 20's row 70.
  const t10List = await listTeamDelegations(
    { actorUser: actor(2), teamId: 10, query: { includeRevoked: 'true' } },
    { dbOverride: db },
  );
  assert.equal(t10List.delegations.length, 0);

  const revokeBobInT10 = await revokeCoLeaderDelegation(
    { actorUser: actor(2), teamId: 10, targetUserId: 4, payload: {} },
    { dbOverride: db },
  );
  assert.equal(revokeBobInT10.ok, false);
  assert.equal(revokeBobInT10.code, 'DELEGATION_NOT_FOUND');
  assert.equal(db._state.co_leader_delegations[0].status, 'active');
});

test('Canonical lock order, duplicate-key race handling, notification idempotency, and atomic rollback', async () => {
  // 1. Concurrent grant serialization + canonical lock order
  const concDb = createFakeDelegationDb({
    ...buildSeedFixtures(),
    simulateLockSerialization: true,
  });

  const [g1, g2] = await Promise.all([
    grantCoLeaderDelegation(
      { actorUser: actor(2), teamId: 10, targetUserId: 3, payload: {} },
      { dbOverride: concDb },
    ),
    grantCoLeaderDelegation(
      { actorUser: actor(2), teamId: 10, targetUserId: 3, payload: {} },
      { dbOverride: concDb },
    ),
  ]);
  const wins = [g1, g2].filter((r) => r.ok);
  const loses = [g1, g2].filter((r) => !r.ok);
  assert.equal(wins.length, 1);
  assert.equal(loses.length, 1);
  assert.equal(loses[0].status, 409);
  assert.equal(loses[0].code, 'DELEGATION_ALREADY_ACTIVE');

  // Verify CANONICAL_LOCK_ORDER (teams -> team_memberships -> co_leader_delegations)
  assert.deepEqual(concDb._txForUpdateLogs[0], [
    'teams',
    'team_memberships',
    'co_leader_delegations',
  ]);
  for (let i = 1; i < concDb._txForUpdateLogs[0].length; i += 1) {
    assert.ok(
      CANONICAL_LOCK_ORDER.indexOf(concDb._txForUpdateLogs[0][i]) >=
        CANONICAL_LOCK_ORDER.indexOf(concDb._txForUpdateLogs[0][i - 1]),
    );
  }

  // Notification idempotency deduplication
  const dedup = await createNotification(concDb, {
    recipientUserId: 3,
    actorUserId: 2,
    notificationType: 'co_leader_delegation_granted',
    entityType: 'co_leader_delegation',
    entityId: wins[0].delegation.id,
    idempotencyKey: `co_leader_delegation_granted:${wins[0].delegation.id}:3`,
    title: 'Dup',
    body: 'Should deduplicate',
  });
  assert.equal(dedup.ok, true);
  assert.equal(dedup.deduplicated, true);
  assert.equal(concDb._state.notifications.length, 1);

  // 2. Duplicate-key constraint catch fallback (ER_DUP_ENTRY on uq_co_leader_active_delegation)
  const raceDb = createFakeDelegationDb({
    ...buildSeedFixtures(),
    coLeaderDelegations: [
      {
        id: 1,
        team_membership_id: 23,
        category: 'workload_redistribution',
        status: 'active',
        granted_by: 2,
      },
    ],
    bypassDuplicatePreCheckOnce: true,
  });
  const raceHandled = await grantCoLeaderDelegation(
    { actorUser: actor(2), teamId: 10, targetUserId: 3, payload: {} },
    { dbOverride: raceDb },
  );
  assert.equal(raceHandled.ok, false);
  assert.equal(raceHandled.status, 409);
  assert.equal(raceHandled.code, 'DELEGATION_ALREADY_ACTIVE');

  // 3. Rollback on mid-transaction failure
  const failingDb = createFakeDelegationDb({
    ...buildSeedFixtures(),
    failOnInsertTable: 'co_leader_delegation_events',
  });
  await assert.rejects(
    () =>
      grantCoLeaderDelegation(
        { actorUser: actor(2), teamId: 10, targetUserId: 3, payload: {} },
        { dbOverride: failingDb },
      ),
    (err) => err.code === 'SIMULATED_DB_FAILURE',
  );
  assert.equal(failingDb._state.co_leader_delegations.length, 0);
  assert.equal(failingDb._state.notifications.length, 0);
});
