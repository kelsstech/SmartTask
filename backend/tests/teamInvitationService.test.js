const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { createNotification } = require('../src/services/notificationService');
const {
  buildOutboxEmailContent,
  decryptOutboxPayload,
  encryptOutboxPayload,
} = require('../src/services/outboxService');
const { sha256Hex } = require('../src/services/csrfService');
const {
  acceptTeamInvitation,
  appointInitialTeamLeader,
  declineTeamInvitation,
  issueTeamInvitation,
  listMyPendingInvitations,
  listTeamInvitations,
  revokeTeamInvitation,
} = require('../src/services/teamInvitationService');
const {
  validateAppointInitialLeaderPayload,
  validateCreateInvitationPayload,
  validateInvitationStatusFilter,
  validateInvitationTokenPayload,
} = require('../src/validators/teamValidators');

function createTestSecurityConfig() {
  return {
    outboxEncryptionKeys: { 1: crypto.randomBytes(24).toString('hex') },
    outboxActiveKeyVersion: '1',
  };
}

function createFakePhase2Db({
  users = [],
  teams = [],
  teamMemberships = [],
  teamMembershipEvents = [],
  teamInvitations = [],
  emailOutbox = [],
  notifications = [],
  failOnInsertTable = null,
} = {}) {
  const state = {
    users: users.map((u) => ({ ...u })),
    teams: teams.map((t) => ({ ...t })),
    team_memberships: teamMemberships.map((m) => ({ ...m })),
    team_membership_events: teamMembershipEvents.map((e) => ({ ...e })),
    team_invitations: teamInvitations.map((i) => ({ ...i })),
    email_outbox: emailOutbox.map((o) => ({ ...o })),
    notifications: notifications.map((n) => ({ ...n })),
    nextIds: {
      team_memberships:
        teamMemberships.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      team_membership_events:
        teamMembershipEvents.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      team_invitations:
        teamInvitations.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      email_outbox:
        emailOutbox.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
      notifications:
        notifications.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1,
    },
  };

  let txQueue = Promise.resolve();
  const forUpdateLog = [];

  function cloneState(src) {
    return {
      users: src.users.map((r) => ({ ...r })),
      teams: src.teams.map((r) => ({ ...r })),
      team_memberships: src.team_memberships.map((r) => ({ ...r })),
      team_membership_events: src.team_membership_events.map((r) => ({ ...r })),
      team_invitations: src.team_invitations.map((r) => ({ ...r })),
      email_outbox: src.email_outbox.map((r) => ({ ...r })),
      notifications: src.notifications.map((r) => ({ ...r })),
      nextIds: { ...src.nextIds },
    };
  }

  function buildHandle(targetState) {
    function makeQuery(tableSpec) {
      const trimmed = String(tableSpec).trim();
      const [baseTable] = trimmed.split(/\s+as\s+/i);
      const alias = /\s+as\s+([^\s]+)$/i.exec(trimmed)?.[1] || baseTable;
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
              if (baseTable === 'team_invitations' && j.tbl === 'teams') {
                merged.id = l.id;
                merged.status = l.status;
                merged.created_at = l.created_at;
                merged.team_name = m.name;
                merged.team_slug = m.slug;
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
            return true;
          }),
        );
      }

      const q = {
        select() {
          return q;
        },
        innerJoin(spec, leftCol, rightCol) {
          const jSpec = String(spec).trim();
          const [tbl] = jSpec.split(/\s+as\s+/i);
          const jAlias = /\s+as\s+([^\s]+)$/i.exec(jSpec)?.[1] || tbl;
          joins.push({ tbl, alias: jAlias, leftCol, rightCol });
          return q;
        },
        where(obj) {
          if (obj && typeof obj === 'object') {
            predicates.push({ type: 'eqObj', obj });
          }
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
          if (failOnInsertTable && failOnInsertTable === baseTable) {
            throw new Error(`Simulated insert failure on ${baseTable}`);
          }
          const now = new Date('2026-12-14T00:00:00.000Z');
          if (baseTable === 'team_memberships') {
            const activeDup = targetState.team_memberships.some(
              (m) =>
                m.status === 'active' &&
                payload.status === 'active' &&
                Number(m.team_id) === Number(payload.team_id) &&
                Number(m.user_id) === Number(payload.user_id),
            );
            if (activeDup) {
              const err = new Error('ER_DUP_ENTRY: uq_tm_active_key');
              err.code = 'ER_DUP_ENTRY';
              err.errno = 1062;
              throw err;
            }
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
            targetState.team_membership_events.push({ ...payload, id, created_at: now });
            return [id];
          }
          if (baseTable === 'team_invitations') {
            const pendingDup = targetState.team_invitations.some(
              (inv) =>
                inv.status === 'pending' &&
                payload.status === 'pending' &&
                Number(inv.team_id) === Number(payload.team_id) &&
                inv.invitee_email.toLowerCase() === payload.invitee_email.toLowerCase(),
            );
            if (pendingDup) {
              const err = new Error('ER_DUP_ENTRY: uq_team_invitations_active');
              err.code = 'ER_DUP_ENTRY';
              err.errno = 1062;
              throw err;
            }
            const id = targetState.nextIds.team_invitations++;
            targetState.team_invitations.push({ ...payload, id, created_at: now });
            return [id];
          }
          if (baseTable === 'email_outbox') {
            const id = targetState.nextIds.email_outbox++;
            targetState.email_outbox.push({ ...payload, id, created_at: now });
            return [id];
          }
          if (baseTable === 'notifications') {
            const dup = targetState.notifications.some(
              (n) =>
                Number(n.recipient_user_id) === Number(payload.recipient_user_id) &&
                n.idempotency_key === payload.idempotency_key,
            );
            if (dup) {
              const err = new Error('ER_DUP_ENTRY: uq_notifications_recipient_idempotency');
              err.code = 'ER_DUP_ENTRY';
              err.errno = 1062;
              throw err;
            }
            const id = targetState.nextIds.notifications++;
            targetState.notifications.push({ ...payload, id, created_at: now });
            return [id];
          }
          return [1];
        },
        async update(patch) {
          const now = new Date('2026-12-14T00:05:00.000Z');
          const matches = runRows();
          for (const match of matches) {
            const target = targetState[baseTable].find((r) => r.id === match.id);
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
      // Serialize concurrent transactions just like InnoDB row locks
      const run = txQueue.then(async () => {
        const staged = cloneState(state);
        const trx = buildHandle(staged);
        trx.fn = db.fn;
        trx.raw = async () => [[{ threadId: 808 }]];
        const result = await work(trx);
        state.users = staged.users;
        state.teams = staged.teams;
        state.team_memberships = staged.team_memberships;
        state.team_membership_events = staged.team_membership_events;
        state.team_invitations = staged.team_invitations;
        state.email_outbox = staged.email_outbox;
        state.notifications = staged.notifications;
        state.nextIds = staged.nextIds;
        return result;
      });
      txQueue = run.catch(() => {});
      return run;
    };
    return db;
  }

  const root = buildHandle(state);
  root.state = state;
  root.forUpdateLog = forUpdateLog;
  return root;
}

test('Phase 2 validators enforce strict inputs for initial leader appointment, invitations, status filter, and tokens', () => {
  assert.deepEqual(validateAppointInitialLeaderPayload({ userId: 5 }), {
    ok: true,
    value: { userId: 5 },
  });
  assert.equal(validateAppointInitialLeaderPayload({ userId: 0 }).ok, false);
  assert.equal(validateAppointInitialLeaderPayload(null).status, 400);

  assert.deepEqual(
    validateCreateInvitationPayload({ email: '  Alice@Example.COM  ' }),
    { ok: true, value: { email: 'alice@example.com', proposedRole: 'team_member' } },
  );
  assert.equal(
    validateCreateInvitationPayload({ email: 'a@b.com', proposedRole: 'team_leader' }).value.proposedRole,
    'team_leader',
  );
  assert.equal(
    validateCreateInvitationPayload({ email: 'a@b.com', proposedRole: 'owner' }).ok,
    false,
  );
  assert.equal(validateCreateInvitationPayload({ email: 'bad-email' }).ok, false);

  assert.equal(validateInvitationStatusFilter(undefined).value, null);
  assert.equal(validateInvitationStatusFilter('PENDING').value, 'pending');
  assert.equal(validateInvitationStatusFilter('invalid_status').ok, false);

  assert.equal(validateInvitationTokenPayload({ token: 'short' }).ok, false);
  assert.equal(validateInvitationTokenPayload({ token: 'A'.repeat(43) }).ok, true);
});

test('Initial Team Leader appointment enforces Team Owner only, zero-leader rule, active member target, no self-appointment, and serialized concurrency', async () => {
  const db = createFakePhase2Db({
    teams: [{ id: 10, name: 'Core Team', slug: 'core-team', owner_user_id: 1, status: 'active' }],
    teamMemberships: [
      { id: 100, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active' },
      { id: 101, team_id: 10, user_id: 2, team_role: 'team_member', status: 'active' },
      { id: 102, team_id: 10, user_id: 3, team_role: 'team_member', status: 'active' },
      { id: 103, team_id: 10, user_id: 4, team_role: 'team_member', status: 'removed' },
    ],
  });

  // Non-owner rejected (403)
  const nonOwner = await appointInitialTeamLeader(
    { actorUser: { id: 2 }, teamId: 10, payload: { userId: 3 } },
    { dbOverride: db },
  );
  assert.equal(nonOwner.status, 403);
  assert.equal(nonOwner.code, 'TEAM_OWNER_REQUIRED');

  // Owner cannot appoint self (409)
  const selfAppoint = await appointInitialTeamLeader(
    { actorUser: { id: 1 }, teamId: 10, payload: { userId: 1 } },
    { dbOverride: db },
  );
  assert.equal(selfAppoint.status, 409);
  assert.equal(selfAppoint.code, 'SELF_APPOINTMENT_FORBIDDEN');

  // Target must be active member (removed user -> 404)
  const removedTarget = await appointInitialTeamLeader(
    { actorUser: { id: 1 }, teamId: 10, payload: { userId: 4 } },
    { dbOverride: db },
  );
  assert.equal(removedTarget.status, 404);

  // Concurrent appointment attempts: only one succeeds, second fails 409 INITIAL_LEADER_ALREADY_EXISTS
  const [resA, resB] = await Promise.all([
    appointInitialTeamLeader(
      { actorUser: { id: 1 }, teamId: 10, payload: { userId: 2 } },
      { dbOverride: db },
    ),
    appointInitialTeamLeader(
      { actorUser: { id: 1 }, teamId: 10, payload: { userId: 3 } },
      { dbOverride: db },
    ),
  ]);

  assert.equal(resA.ok, true);
  assert.equal(resA.membership.teamRole, 'team_leader');
  assert.equal(resB.ok, false);
  assert.equal(resB.status, 409);
  assert.equal(resB.code, 'INITIAL_LEADER_ALREADY_EXISTS');

  // Role-changed membership event and notification created
  assert.equal(db.state.team_membership_events.length, 1);
  assert.equal(db.state.team_membership_events[0].event_type, 'role_changed');
  assert.equal(db.state.team_membership_events[0].previous_role, 'team_member');
  assert.equal(db.state.team_membership_events[0].new_role, 'team_leader');
  assert.equal(db.state.notifications.length, 1);
  assert.equal(db.state.notifications[0].recipient_user_id, 2);
});

test('Invitation issuance hashes token, encrypts outbox payload, blocks duplicate pending & active members, and enforces lock-free Team Leader listing & revocation', async () => {
  const securityConfig = createTestSecurityConfig();
  const db = createFakePhase2Db({
    users: [
      { id: 1, email: 'leader@example.com', display_name: 'Leader', account_status: 'active', email_verified: 1 },
      { id: 2, email: 'member@example.com', display_name: 'Active Member', account_status: 'active', email_verified: 1 },
      { id: 3, email: 'registered@example.com', display_name: 'Reg User', account_status: 'active', email_verified: 1 },
    ],
    teams: [
      { id: 10, name: 'Team Alpha <QA>', slug: 'team-alpha', owner_user_id: 1, status: 'active' },
      { id: 20, name: 'Team Beta', slug: 'team-beta', owner_user_id: 9, status: 'active' },
    ],
    teamMemberships: [
      { id: 1, team_id: 10, user_id: 1, team_role: 'team_leader', status: 'active' },
      { id: 2, team_id: 10, user_id: 2, team_role: 'team_member', status: 'active' },
      { id: 3, team_id: 20, user_id: 9, team_role: 'team_leader', status: 'active' },
    ],
  });

  // Non-leader member cannot issue invitation (403)
  const memberIssue = await issueTeamInvitation(
    { actorUser: { id: 2 }, teamId: 10, payload: { email: 'new@example.com' } },
    { dbOverride: db, securityConfig },
  );
  assert.equal(memberIssue.status, 403);

  // Already active member -> 409 ALREADY_TEAM_MEMBER
  const activeDup = await issueTeamInvitation(
    { actorUser: { id: 1 }, teamId: 10, payload: { email: 'MEMBER@example.com' } },
    { dbOverride: db, securityConfig },
  );
  assert.equal(activeDup.status, 409);
  assert.equal(activeDup.code, 'ALREADY_TEAM_MEMBER');

  // Leader invites registered user with mixed-case email
  const issued = await issueTeamInvitation(
    {
      actorUser: { id: 1, displayName: 'Leader <One>' },
      teamId: 10,
      payload: { email: '  Registered@Example.COM ', proposedRole: 'team_leader' },
    },
    { dbOverride: db, securityConfig },
  );
  assert.equal(issued.ok, true);
  assert.equal(issued.status, 201);
  assert.equal(issued.invitation.inviteeEmail, 'registered@example.com');
  assert.equal(issued.invitation.inviteeUserId, 3);
  assert.equal('token_hash' in issued.invitation, false);
  assert.equal('token' in issued.invitation, false);

  // Verify stored token_hash matches SHA-256 of decrypted outbox URL token
  assert.equal(db.state.email_outbox.length, 1);
  assert.equal(db.state.email_outbox[0].email_type, 'team_invitation');
  const decrypted = decryptOutboxPayload(
    {
      emailType: 'team_invitation',
      recipientEmail: 'registered@example.com',
      storedPayload: db.state.email_outbox[0].encrypted_payload,
    },
    securityConfig,
  );
  const urlToken = new URL(decrypted.invitationUrl).searchParams.get('token');
  assert.equal(db.state.team_invitations[0].token_hash, sha256Hex(urlToken));

  // Duplicate pending invitation -> 409 PENDING_INVITATION_EXISTS
  const dupPending = await issueTeamInvitation(
    { actorUser: { id: 1 }, teamId: 10, payload: { email: 'registered@example.com' } },
    { dbOverride: db, securityConfig },
  );
  assert.equal(dupPending.status, 409);
  assert.equal(dupPending.code, 'PENDING_INVITATION_EXISTS');

  // Cross-team IDOR listing & revocation blocked
  const crossTeamList = await listTeamInvitations(
    { actorUser: { id: 9 }, teamId: 10 },
    { dbOverride: db },
  );
  assert.equal(crossTeamList.status, 403);

  const crossTeamRevoke = await revokeTeamInvitation(
    { actorUser: { id: 9 }, teamId: 20, invitationId: issued.invitation.id },
    { dbOverride: db },
  );
  assert.equal(crossTeamRevoke.status, 404);

  // Leader lock-free list + revoke succeeds without exposing token_hash
  db.forUpdateLog.length = 0;
  const listRes = await listTeamInvitations(
    { actorUser: { id: 1 }, teamId: 10, status: 'pending' },
    { dbOverride: db },
  );
  assert.equal(listRes.ok, true);
  assert.equal(listRes.invitations.length, 1);
  assert.equal('token_hash' in listRes.invitations[0], false);
  assert.equal(db.forUpdateLog.length, 0);

  const revoked = await revokeTeamInvitation(
    { actorUser: { id: 1 }, teamId: 10, invitationId: issued.invitation.id },
    { dbOverride: db },
  );
  assert.equal(revoked.ok, true);
  assert.equal(revoked.invitation.status, 'revoked');
});

test('Pending listing, accept, decline, expiration, wrong-email oracle protection, concurrency, and rejoin events behave per spec', async () => {
  const tokenAccept = 'T'.repeat(43);
  const tokenExpired = 'E'.repeat(43);
  const tokenDecline = 'D'.repeat(43);
  const now = new Date('2026-12-14T12:00:00.000Z');

  const db = createFakePhase2Db({
    teams: [{ id: 10, name: 'Alpha', slug: 'alpha', owner_user_id: 1, status: 'active' }],
    teamMemberships: [
      // Historical removed membership for user 2 so acceptance records 'rejoined'
      { id: 1, team_id: 10, user_id: 2, team_role: 'team_member', status: 'removed' },
    ],
    teamInvitations: [
      {
        id: 100,
        team_id: 10,
        invitee_email: 'invitee@example.com',
        invitee_user_id: null,
        invited_by: 1,
        proposed_team_role: 'team_leader',
        token_hash: sha256Hex(tokenAccept),
        status: 'pending',
        expires_at: '2026-12-20T00:00:00.000Z',
        responded_at: null,
        created_at: '2026-12-14T00:00:00.000Z',
      },
      {
        id: 101,
        team_id: 10,
        invitee_email: 'invitee@example.com',
        invitee_user_id: 2,
        invited_by: 1,
        proposed_team_role: 'team_member',
        token_hash: sha256Hex(tokenExpired),
        status: 'pending',
        expires_at: '2026-12-14T01:00:00.000Z', // already past `now`
        responded_at: null,
        created_at: '2026-12-10T00:00:00.000Z',
      },
      {
        id: 102,
        team_id: 10,
        invitee_email: 'other@example.com',
        invitee_user_id: 3,
        invited_by: 1,
        proposed_team_role: 'team_member',
        token_hash: sha256Hex(tokenDecline),
        status: 'pending',
        expires_at: '2026-12-20T00:00:00.000Z',
        responded_at: null,
        created_at: '2026-12-14T00:00:00.000Z',
      },
    ],
  });

  // Unverified user blocked from pending list
  const unverifiedList = await listMyPendingInvitations(
    { actorUser: { id: 2, email: 'invitee@example.com', emailVerified: false } },
    { dbOverride: db, now },
  );
  assert.equal(unverifiedList.status, 403);

  // Pending list returns only unexpired pending invitations for user's verified email
  const pendingRes = await listMyPendingInvitations(
    { actorUser: { id: 2, email: 'Invitee@Example.com', emailVerified: true } },
    { dbOverride: db, now },
  );
  assert.equal(pendingRes.ok, true);
  assert.deepEqual(pendingRes.invitations.map((i) => i.id), [100]);

  // Wrong verified email receives generic 404 (identical to nonexistent token, no token disclosure)
  const wrongEmailAccept = await acceptTeamInvitation(
    {
      actorUser: { id: 9, email: 'attacker@example.com', emailVerified: true },
      payload: { token: tokenAccept },
    },
    { dbOverride: db, now },
  );
  const bogusTokenAccept = await acceptTeamInvitation(
    {
      actorUser: { id: 9, email: 'attacker@example.com', emailVerified: true },
      payload: { token: 'Z'.repeat(43) },
    },
    { dbOverride: db, now },
  );
  assert.equal(wrongEmailAccept.status, 404);
  assert.equal(bogusTokenAccept.status, 404);
  assert.equal(wrongEmailAccept.message, bogusTokenAccept.message);

  // Expired token transitions invitation to expired and returns 410 INVITATION_EXPIRED
  const expiredRes = await acceptTeamInvitation(
    {
      actorUser: { id: 2, email: 'invitee@example.com', emailVerified: true },
      payload: { token: tokenExpired },
    },
    { dbOverride: db, now },
  );
  assert.equal(expiredRes.status, 410);
  assert.equal(expiredRes.code, 'INVITATION_EXPIRED');
  assert.equal(db.state.team_invitations.find((i) => i.id === 101).status, 'expired');

  // Concurrent acceptance: exactly 1 succeeds (setting invitee_user_id & 'rejoined'), 1 fails 409
  const [acc1, acc2] = await Promise.all([
    acceptTeamInvitation(
      {
        actorUser: { id: 2, email: 'invitee@example.com', emailVerified: true },
        payload: { token: tokenAccept },
      },
      { dbOverride: db, now },
    ),
    acceptTeamInvitation(
      {
        actorUser: { id: 2, email: 'invitee@example.com', emailVerified: true },
        payload: { token: tokenAccept },
      },
      { dbOverride: db, now },
    ),
  ]);
  assert.equal(acc1.ok, true);
  assert.equal(acc1.membership.teamRole, 'team_leader');
  assert.equal(acc1.membershipEventType, 'rejoined');
  assert.equal(acc1.invitation.inviteeUserId, 2);
  assert.equal(acc2.ok, false);
  assert.equal(acc2.status, 409);

  // Decline flow updates invitation and records idempotent notification
  const declineRes = await declineTeamInvitation(
    {
      actorUser: { id: 3, email: 'other@example.com', emailVerified: true },
      payload: { token: tokenDecline },
    },
    { dbOverride: db, now },
  );
  assert.equal(declineRes.ok, true);
  assert.equal(declineRes.invitation.status, 'declined');
});

test('Notification helper deduplicates retries and outbox HTML rendering escapes HTML while preserving email_verify', async () => {
  const db = createFakePhase2Db();

  const first = await createNotification(db, {
    recipientUserId: 5,
    actorUserId: 1,
    notificationType: 'team_invitation_accepted',
    entityType: 'team_invitation',
    entityId: 77,
    idempotencyKey: 'team_invite_accepted:77',
    title: 'Accepted',
    body: 'Invitation accepted.',
  });
  const second = await createNotification(db, {
    recipientUserId: 5,
    actorUserId: 1,
    notificationType: 'team_invitation_accepted',
    entityType: 'team_invitation',
    entityId: 77,
    idempotencyKey: 'team_invite_accepted:77',
    title: 'Accepted',
    body: 'Invitation accepted.',
  });
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.deduplicated, true);
  assert.equal(db.state.notifications.length, 1);

  // team_invitation HTML escaping
  const inviteMail = buildOutboxEmailContent({
    emailType: 'team_invitation',
    recipientEmail: 'invitee@example.com',
    payload: {
      teamName: '<script>alert(1)</script> & Co',
      inviterName: 'Bob "Lead" <x>',
      proposedRole: 'team_leader',
      invitationUrl: 'http://localhost:5173/team-invitations/respond?token=abc&ref=1',
      expiresInHours: 168,
    },
  });
  assert.equal(inviteMail.html.includes('<script>'), false);
  assert.match(inviteMail.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; Co/);
  assert.match(inviteMail.html, /Bob &quot;Lead&quot; &lt;x&gt;/);
  assert.match(inviteMail.text, /Team Leader/);

  // Existing email_verify template preserved identically
  const verifyMail = buildOutboxEmailContent({
    emailType: 'email_verify',
    recipientEmail: 'user@example.com',
    payload: {
      displayName: 'Test <User>',
      verificationUrl: 'http://localhost:5173/verify-email?token=xyz',
      expiresInHours: 24,
    },
  });
  assert.equal(verifyMail.subject, 'Verify your SmartTask email address');
  assert.match(verifyMail.html, /Hi Test &lt;User&gt;,/);
  assert.match(verifyMail.text, /Confirm your email address/);
});

test('owner_invites allows Team Owner to invite first member with zero Team Leaders and after a leader exists, while denying ordinary members and non-owners and rolling back on failure', async () => {
  const securityConfig = createTestSecurityConfig();
  const db = createFakePhase2Db({
    users: [
      { id: 1, email: 'owner@example.com', display_name: 'Owner One', account_status: 'active', email_verified: 1 },
      { id: 2, email: 'member@example.com', display_name: 'Plain Member', account_status: 'active', email_verified: 1 },
      { id: 3, email: 'first@example.com', display_name: 'First Hire', account_status: 'active', email_verified: 1 },
      { id: 4, email: 'second@example.com', display_name: 'Second Hire', account_status: 'active', email_verified: 1 },
      { id: 9, email: 'outsider@example.com', display_name: 'Outsider', account_status: 'active', email_verified: 1 },
    ],
    teams: [
      { id: 10, name: 'Zero Leader Team', slug: 'zero-leader-team', owner_user_id: 1, status: 'active' },
      { id: 20, name: 'Archived Team', slug: 'archived-team', owner_user_id: 1, status: 'archived' },
    ],
    teamMemberships: [
      { id: 100, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active' },
      { id: 101, team_id: 10, user_id: 2, team_role: 'team_member', status: 'active' },
      { id: 102, team_id: 20, user_id: 1, team_role: 'team_member', status: 'active' },
    ],
  });

  // 1. Ordinary Team Member (non-owner) is still denied (403 TEAM_LEADER_REQUIRED)
  const memberDenied = await issueTeamInvitation(
    {
      actorUser: { id: 2, displayName: 'Plain Member' },
      teamId: 10,
      payload: { email: 'first@example.com' },
    },
    { dbOverride: db, securityConfig },
  );
  assert.equal(memberDenied.ok, false);
  assert.equal(memberDenied.status, 403);
  assert.equal(memberDenied.code, 'TEAM_LEADER_REQUIRED');

  // 2. Non-member / non-owner outsider is denied (403 FORBIDDEN)
  const outsiderDenied = await issueTeamInvitation(
    {
      actorUser: { id: 9, displayName: 'Outsider' },
      teamId: 10,
      payload: { email: 'first@example.com' },
    },
    { dbOverride: db, securityConfig },
  );
  assert.equal(outsiderDenied.ok, false);
  assert.equal(outsiderDenied.status, 403);
  assert.equal(outsiderDenied.code, 'FORBIDDEN');

  // 3. Archived team denies even Team Owner (409 TEAM_ARCHIVED)
  const archivedDenied = await issueTeamInvitation(
    {
      actorUser: { id: 1, displayName: 'Owner One' },
      teamId: 20,
      payload: { email: 'first@example.com' },
    },
    { dbOverride: db, securityConfig },
  );
  assert.equal(archivedDenied.ok, false);
  assert.equal(archivedDenied.status, 409);
  assert.equal(archivedDenied.code, 'TEAM_ARCHIVED');

  // 4. Team Owner invites first member when 0 active Team Leaders exist
  const firstInvite = await issueTeamInvitation(
    {
      actorUser: { id: 1, displayName: 'Owner One', accountStatus: 'active', emailVerified: true },
      teamId: 10,
      payload: { email: 'First@Example.com', proposedRole: 'team_member' },
    },
    { dbOverride: db, securityConfig },
  );
  assert.equal(firstInvite.ok, true);
  assert.equal(firstInvite.status, 201);
  assert.equal(firstInvite.invitation.inviteeEmail, 'first@example.com');
  assert.equal(firstInvite.invitation.invitedBy, 1);
  assert.equal('token_hash' in firstInvite.invitation, false);

  // Verify token hashing & encrypted outbox payload integrity
  assert.equal(db.state.team_invitations.length, 1);
  assert.equal(db.state.email_outbox.length, 1);
  const decrypted = decryptOutboxPayload(
    {
      emailType: 'team_invitation',
      recipientEmail: 'first@example.com',
      storedPayload: db.state.email_outbox[0].encrypted_payload,
    },
    securityConfig,
  );
  const urlToken = new URL(decrypted.invitationUrl).searchParams.get('token');
  assert.equal(db.state.team_invitations[0].token_hash, sha256Hex(urlToken));

  // 5. Duplicate pending invitation remains blocked (409 PENDING_INVITATION_EXISTS)
  const dupPending = await issueTeamInvitation(
    {
      actorUser: { id: 1, displayName: 'Owner One' },
      teamId: 10,
      payload: { email: 'first@example.com' },
    },
    { dbOverride: db, securityConfig },
  );
  assert.equal(dupPending.ok, false);
  assert.equal(dupPending.status, 409);
  assert.equal(dupPending.code, 'PENDING_INVITATION_EXISTS');

  // 6. Appoint member 2 as active Team Leader, then verify BOTH Team Owner and Team Leader can invite
  const appointRes = await appointInitialTeamLeader(
    {
      actorUser: { id: 1 },
      teamId: 10,
      payload: { userId: 2 },
    },
    { dbOverride: db },
  );
  assert.equal(appointRes.ok, true);

  const ownerWithLeaderInvite = await issueTeamInvitation(
    {
      actorUser: { id: 1, displayName: 'Owner One' },
      teamId: 10,
      payload: { email: 'second@example.com' },
    },
    { dbOverride: db, securityConfig },
  );
  assert.equal(ownerWithLeaderInvite.ok, true);
  assert.equal(ownerWithLeaderInvite.status, 201);

  const leaderInvite = await issueTeamInvitation(
    {
      actorUser: { id: 2, displayName: 'Team Leader' },
      teamId: 10,
      payload: { email: 'third@example.com' },
    },
    { dbOverride: db, securityConfig },
  );
  assert.equal(leaderInvite.ok, true);
  assert.equal(leaderInvite.status, 201);

  // 7. Injected outbox failure rolls back team_invitations cleanly
  const failingDb = createFakePhase2Db({
    users: [{ id: 1, email: 'owner@example.com', display_name: 'Owner One', account_status: 'active', email_verified: 1 }],
    teams: [{ id: 10, name: 'Zero Leader Team', slug: 'zero-leader-team', owner_user_id: 1, status: 'active' }],
    teamMemberships: [{ id: 100, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active' }],
    failOnInsertTable: 'email_outbox',
  });

  await assert.rejects(
    () =>
      issueTeamInvitation(
        {
          actorUser: { id: 1, displayName: 'Owner One' },
          teamId: 10,
          payload: { email: 'rollback@example.com' },
        },
        { dbOverride: failingDb, securityConfig },
      ),
    /Simulated insert failure on email_outbox/,
  );
  assert.equal(failingDb.state.team_invitations.length, 0);
  assert.equal(failingDb.state.email_outbox.length, 0);
});

test('owner_full allows Team Owner to list and revoke invitations (with zero or existing Team Leaders) while denying members, removed/left non-owners, and non-members without leaking tokens or sending emails', async () => {
  const securityConfig = createTestSecurityConfig();
  const db = createFakePhase2Db({
    users: [
      { id: 1, email: 'owner@example.com', display_name: 'Owner One', account_status: 'active', email_verified: 1 },
      { id: 2, email: 'member@example.com', display_name: 'Plain Member', account_status: 'active', email_verified: 1 },
      { id: 3, email: 'leader@example.com', display_name: 'Team Leader', account_status: 'active', email_verified: 1 },
      { id: 4, email: 'removed@example.com', display_name: 'Removed User', account_status: 'active', email_verified: 1 },
      { id: 5, email: 'left@example.com', display_name: 'Left User', account_status: 'active', email_verified: 1 },
      { id: 6, email: 'invitee@example.com', display_name: 'Invitee', account_status: 'active', email_verified: 1 },
      { id: 9, email: 'outsider@example.com', display_name: 'Outsider', account_status: 'active', email_verified: 1 },
    ],
    teams: [
      { id: 10, name: 'Zero Leader Team', slug: 'zero-leader', owner_user_id: 1, status: 'active' },
      { id: 20, name: 'Led Team', slug: 'led-team', owner_user_id: 1, status: 'active' },
      { id: 30, name: 'Archived Team', slug: 'archived-team', owner_user_id: 1, status: 'archived' },
    ],
    teamMemberships: [
      { id: 100, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active' },
      { id: 101, team_id: 10, user_id: 2, team_role: 'team_member', status: 'active' },
      { id: 102, team_id: 10, user_id: 4, team_role: 'team_leader', status: 'removed' },
      { id: 103, team_id: 10, user_id: 5, team_role: 'team_leader', status: 'left' },
      { id: 200, team_id: 20, user_id: 1, team_role: 'team_member', status: 'active' },
      { id: 201, team_id: 20, user_id: 3, team_role: 'team_leader', status: 'active' },
      { id: 300, team_id: 30, user_id: 1, team_role: 'team_member', status: 'active' },
      { id: 301, team_id: 30, user_id: 2, team_role: 'team_member', status: 'active' },
    ],
    teamInvitations: [
      {
        id: 500,
        team_id: 20,
        invitee_email: 'led-invite@example.com',
        invitee_user_id: null,
        invited_by: 3,
        proposed_team_role: 'team_member',
        token_hash: sha256Hex('L'.repeat(43)),
        status: 'pending',
        expires_at: new Date('2026-12-30T00:00:00.000Z'),
        responded_at: null,
        created_at: new Date('2026-12-14T00:00:00.000Z'),
      },
      {
        id: 600,
        team_id: 30,
        invitee_email: 'arch-invite@example.com',
        invitee_user_id: null,
        invited_by: 1,
        proposed_team_role: 'team_member',
        token_hash: sha256Hex('A'.repeat(43)),
        status: 'pending',
        expires_at: new Date('2026-12-30T00:00:00.000Z'),
        responded_at: null,
        created_at: new Date('2026-12-14T00:00:00.000Z'),
      },
    ],
  });

  // Owner issues invitation in zero-leader team 10
  const issuedZero = await issueTeamInvitation(
    {
      actorUser: { id: 1, displayName: 'Owner One' },
      teamId: 10,
      payload: { email: 'invitee@example.com', proposedRole: 'team_member' },
    },
    { dbOverride: db, securityConfig },
  );
  assert.equal(issuedZero.ok, true);
  const outboxCountAfterIssue = db.state.email_outbox.length;
  assert.equal(outboxCountAfterIssue, 1);

  const decryptedZero = decryptOutboxPayload(
    {
      emailType: 'team_invitation',
      recipientEmail: 'invitee@example.com',
      storedPayload: db.state.email_outbox[0].encrypted_payload,
    },
    securityConfig,
  );
  const zeroRawToken = new URL(decryptedZero.invitationUrl).searchParams.get('token');

  // Team Owner lists invitations in zero-leader team lock-free without exposing token/token_hash
  db.forUpdateLog.length = 0;
  const ownerZeroList = await listTeamInvitations(
    { actorUser: { id: 1 }, teamId: 10, status: 'pending' },
    { dbOverride: db },
  );
  assert.equal(ownerZeroList.ok, true);
  assert.equal(ownerZeroList.status, 200);
  assert.equal(ownerZeroList.invitations.length, 1);
  assert.equal('token_hash' in ownerZeroList.invitations[0], false);
  assert.equal('token' in ownerZeroList.invitations[0], false);
  assert.equal(db.forUpdateLog.length, 0);

  // Ordinary member denied list and revoke (403 TEAM_LEADER_REQUIRED)
  const memberListDenied = await listTeamInvitations(
    { actorUser: { id: 2 }, teamId: 10 },
    { dbOverride: db },
  );
  assert.equal(memberListDenied.status, 403);
  assert.equal(memberListDenied.code, 'TEAM_LEADER_REQUIRED');

  const memberRevokeDenied = await revokeTeamInvitation(
    { actorUser: { id: 2 }, teamId: 10, invitationId: issuedZero.invitation.id },
    { dbOverride: db },
  );
  assert.equal(memberRevokeDenied.status, 403);
  assert.equal(memberRevokeDenied.code, 'TEAM_LEADER_REQUIRED');

  // Removed, left, non-member, and unjoined System Admin denied list and revoke (403 FORBIDDEN)
  for (const deniedActor of [
    { id: 4 },
    { id: 5 },
    { id: 9 },
    { id: 99, accountRole: 'system_admin', accountStatus: 'active' },
  ]) {
    const deniedList = await listTeamInvitations(
      { actorUser: deniedActor, teamId: 10 },
      { dbOverride: db },
    );
    assert.equal(deniedList.status, 403);
    assert.equal(deniedList.code, 'FORBIDDEN');

    const deniedRevoke = await revokeTeamInvitation(
      { actorUser: deniedActor, teamId: 10, invitationId: issuedZero.invitation.id },
      { dbOverride: db },
    );
    assert.equal(deniedRevoke.status, 403);
    assert.equal(deniedRevoke.code, 'FORBIDDEN');
  }

  // Archived team denies Team Owner with 409 TEAM_ARCHIVED and plain member with 403 TEAM_LEADER_REQUIRED
  assert.equal(
    (await listTeamInvitations({ actorUser: { id: 1 }, teamId: 30 }, { dbOverride: db })).status,
    409,
  );
  assert.equal(
    (
      await revokeTeamInvitation(
        { actorUser: { id: 1 }, teamId: 30, invitationId: 600 },
        { dbOverride: db },
      )
    ).code,
    'TEAM_ARCHIVED',
  );
  assert.equal(
    (await listTeamInvitations({ actorUser: { id: 2 }, teamId: 30 }, { dbOverride: db })).code,
    'TEAM_LEADER_REQUIRED',
  );

  // Team Owner cannot revoke another team's invitation (404 INVITATION_NOT_FOUND)
  const crossTeamOwnerRevoke = await revokeTeamInvitation(
    { actorUser: { id: 1 }, teamId: 10, invitationId: 500 },
    { dbOverride: db },
  );
  assert.equal(crossTeamOwnerRevoke.status, 404);
  assert.equal(crossTeamOwnerRevoke.code, 'INVITATION_NOT_FOUND');

  // Team Owner revokes pending invitation in zero-leader team 10 (no email_outbox dispatched, no token leaked)
  const ownerRevokedZero = await revokeTeamInvitation(
    { actorUser: { id: 1 }, teamId: 10, invitationId: issuedZero.invitation.id },
    { dbOverride: db },
  );
  assert.equal(ownerRevokedZero.ok, true);
  assert.equal(ownerRevokedZero.status, 200);
  assert.equal(ownerRevokedZero.invitation.status, 'revoked');
  assert.equal('token_hash' in ownerRevokedZero.invitation, false);
  assert.equal('token' in ownerRevokedZero.invitation, false);
  assert.equal(db.state.email_outbox.length, outboxCountAfterIssue);

  // Revoked token cannot be accepted
  const acceptAfterOwnerRevoke = await acceptTeamInvitation(
    {
      actorUser: { id: 6, email: 'invitee@example.com', emailVerified: true },
      payload: { token: zeroRawToken },
    },
    { dbOverride: db },
  );
  assert.equal(acceptAfterOwnerRevoke.status, 409);
  assert.equal(acceptAfterOwnerRevoke.code, 'INVITATION_NOT_PENDING');

  // When an active Team Leader exists (team 20), BOTH Team Owner and Team Leader can list & revoke
  const ownerLedList = await listTeamInvitations(
    { actorUser: { id: 1 }, teamId: 20, status: 'pending' },
    { dbOverride: db },
  );
  assert.equal(ownerLedList.ok, true);
  assert.deepEqual(ownerLedList.invitations.map((i) => i.id), [500]);

  const ownerLedRevoke = await revokeTeamInvitation(
    { actorUser: { id: 1 }, teamId: 20, invitationId: 500 },
    { dbOverride: db },
  );
  assert.equal(ownerLedRevoke.ok, true);
  assert.equal(ownerLedRevoke.invitation.status, 'revoked');
  assert.equal(db.state.email_outbox.length, outboxCountAfterIssue);

  const leaderLedList = await listTeamInvitations(
    { actorUser: { id: 3 }, teamId: 20, status: 'revoked' },
    { dbOverride: db },
  );
  assert.equal(leaderLedList.ok, true);
  assert.deepEqual(leaderLedList.invitations.map((i) => i.id), [500]);
});
