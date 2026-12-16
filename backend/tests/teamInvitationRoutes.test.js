const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');

const { cookiePreParserMiddleware } = require('../src/middleware/cookiePreParserMiddleware');
const { createRequireAuth } = require('../src/middleware/authMiddleware');
const { createRequireCsrf } = require('../src/middleware/csrfMiddleware');
const { buildSessionSubject, issueCsrfToken, sha256Hex } = require('../src/services/csrfService');
const { createTeamController } = require('../src/controllers/teamController');
const { createTeamRouter } = require('../src/routes/teamRoutes');
const { createTeamInvitationController } = require('../src/controllers/teamInvitationController');
const { createTeamInvitationRouter } = require('../src/routes/teamInvitationRoutes');
const {
  acceptTeamInvitation,
  appointInitialTeamLeader,
  declineTeamInvitation,
  issueTeamInvitation,
  listMyPendingInvitations,
  listTeamInvitations,
  revokeTeamInvitation,
} = require('../src/services/teamInvitationService');
const { createTeam, getTeamDetails, listTeamMembers, listTeams } = require('../src/services/teamService');
const { createSoloTaskController } = require('../src/controllers/soloTaskController');
const { createSoloTaskRouter } = require('../src/routes/soloTaskRoutes');
const { listSoloTasks } = require('../src/services/soloTaskService');

const TEST_ORIGIN = 'http://localhost:5173';
const TEST_SECURITY_CONFIG = Object.freeze({
  csrfHmacKeys: Object.freeze({
    1: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  }),
  csrfActiveKeyVersion: '1',
  outboxEncryptionKeys: Object.freeze({
    1: crypto.randomBytes(24).toString('hex'),
  }),
  outboxActiveKeyVersion: '1',
  anonCsrfTtlSeconds: 3600,
  sessionCsrfTtlSeconds: 3600,
  pendingSignupTtlMs: 600_000,
});

function createPhase2HttpDb(rawInviteToken) {
  const state = {
    users: [
      { id: 1, email: 'owner@example.com', username: 'owner1', display_name: 'Owner One', account_status: 'active', email_verified: 1 },
      { id: 2, email: 'member@example.com', username: 'member2', display_name: 'Member Two', account_status: 'active', email_verified: 1 },
      { id: 3, email: 'invitee@example.com', username: 'invitee3', display_name: 'Invitee Three', account_status: 'active', email_verified: 1 },
    ],
    solo_workspaces: [{ id: 100, owner_user_id: 1, name: 'Personal Workspace', timezone: 'UTC' }],
    tasks: [
      {
        id: 700,
        scope_type: 'solo',
        solo_workspace_id: 100,
        team_id: null,
        project_id: null,
        title: 'Solo Task Still Working',
        description: null,
        priority: 'medium',
        workflow_status: 'pending',
        progress_percent: 0,
        due_date: null,
        created_by: 1,
        is_archived: 0,
        archived_at: null,
        completed_at: null,
        completed_by: null,
        created_at: new Date('2026-12-14T00:00:00.000Z'),
        updated_at: new Date('2026-12-14T00:00:00.000Z'),
      },
    ],
    task_completion_events: [],
    task_reopen_events: [],
    teams: [
      { id: 10, name: 'Core Team', slug: 'core-team', owner_user_id: 1, timezone: 'UTC', status: 'active', created_by: 1 },
      { id: 20, name: 'Other Team', slug: 'other-team', owner_user_id: 9, timezone: 'UTC', status: 'active', created_by: 9 },
    ],
    team_memberships: [
      { id: 10, team_id: 10, user_id: 1, team_role: 'team_member', status: 'active', joined_at: new Date('2026-12-14T00:00:00.000Z') },
      { id: 11, team_id: 10, user_id: 2, team_role: 'team_member', status: 'active', joined_at: new Date('2026-12-14T00:00:00.000Z') },
    ],
    team_membership_events: [],
    team_invitations: [
      {
        id: 50,
        team_id: 10,
        invitee_email: 'invitee@example.com',
        invitee_user_id: 3,
        invited_by: 2,
        proposed_team_role: 'team_member',
        token_hash: sha256Hex(rawInviteToken),
        status: 'pending',
        expires_at: new Date(Date.now() + 3600_000),
        responded_at: null,
        created_at: new Date('2026-12-14T00:00:00.000Z'),
      },
      {
        id: 51,
        team_id: 20,
        invitee_email: 'otherteam@example.com',
        invitee_user_id: null,
        invited_by: 9,
        proposed_team_role: 'team_member',
        token_hash: sha256Hex('O'.repeat(43)),
        status: 'pending',
        expires_at: new Date(Date.now() + 3600_000),
        responded_at: null,
        created_at: new Date('2026-12-14T00:00:00.000Z'),
      },
    ],
    email_outbox: [],
    notifications: [],
    nextIds: {
      team_memberships: 12,
      team_membership_events: 1,
      team_invitations: 52,
      email_outbox: 1,
      notifications: 1,
    },
  };

  function makeDbHandle(targetState) {
    function makeQuery(tableSpec) {
      const trimmed = String(tableSpec).trim();
      const [baseTable] = trimmed.split(/\s+as\s+/i);
      const alias = /\s+as\s+([^\s]+)$/i.exec(trimmed)?.[1] || baseTable;
      const joins = [];
      const predicates = [];

      function runRows() {
        let rows = (targetState[baseTable] || []).map((r) => {
          const copy = { ...r };
          for (const [k, v] of Object.entries(r)) copy[`${alias}.${k}`] = v;
          return copy;
        });

        for (const j of joins) {
          const joinRows = targetState[j.tbl] || [];
          const readVal = (lRow, rRow, colExpr) => {
            if (colExpr.startsWith(`${j.alias}.`)) return rRow[colExpr.slice(j.alias.length + 1)];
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
                if (!(k in merged)) merged[k] = v;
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
            if (p.type === 'eqObj') return Object.entries(p.obj).every(([k, v]) => row[k] === v);
            if (p.type === 'in') return p.vals.includes(row[p.col]);
            return true;
          }),
        );
      }

      const q = {
        select() { return q; },
        innerJoin(spec, leftCol, rightCol) {
          const jSpec = String(spec).trim();
          const [tbl] = jSpec.split(/\s+as\s+/i);
          const jAlias = /\s+as\s+([^\s]+)$/i.exec(jSpec)?.[1] || tbl;
          joins.push({ tbl, alias: jAlias, leftCol, rightCol });
          return q;
        },
        leftJoin() { return q; },
        where(obj) {
          if (obj && typeof obj === 'object') predicates.push({ type: 'eqObj', obj });
          return q;
        },
        whereIn(col, vals) {
          predicates.push({ type: 'in', col, vals });
          return q;
        },
        orderBy() { return q; },
        forUpdate() { return q; },
        async first() { return runRows()[0]; },
        async insert(payload) {
          const now = new Date('2026-12-14T00:00:00.000Z');
          const id = targetState.nextIds[baseTable]++;
          targetState[baseTable].push({ ...payload, id, created_at: now, joined_at: now, updated_at: now });
          return [id];
        },
        async update(patch) {
          const now = new Date('2026-12-14T00:05:00.000Z');
          const matches = runRows();
          for (const m of matches) {
            const target = targetState[baseTable].find((r) => r.id === m.id);
            if (!target) continue;
            for (const [k, v] of Object.entries(patch)) target[k] = v && v.__now ? now : v;
          }
          return matches.length;
        },
        then(resolve) { resolve(runRows()); },
      };
      return q;
    }

    const db = (spec) => makeQuery(spec);
    db.fn = { now: () => ({ __now: true }) };
    db.transaction = async (work) => {
      const trx = makeDbHandle(targetState);
      trx.fn = db.fn;
      trx.raw = async () => [[{ threadId: 303 }]];
      return work(trx);
    };
    return db;
  }

  return makeDbHandle(state);
}

test('Phase 2A HTTP routes enforce auth, CSRF, cross-team IDOR protection, initial leader -> invite -> accept lifecycle, and Solo compatibility', async () => {
  const rawInviteToken = 'R'.repeat(43);
  const db = createPhase2HttpDb(rawInviteToken);

  const cookieOwner = 'A'.repeat(43);
  const cookieMember = 'B'.repeat(43);
  const cookieInvitee = 'C'.repeat(43);
  const cookieOutsider = 'D'.repeat(43);

  const sessOwner = { id: 1, tokenHash: 'h1'.repeat(32), expiresAtMs: Date.now() + 60000 };
  const sessMember = { id: 2, tokenHash: 'h2'.repeat(32), expiresAtMs: Date.now() + 60000 };
  const sessInvitee = { id: 3, tokenHash: 'h3'.repeat(32), expiresAtMs: Date.now() + 60000 };
  const sessOutsider = { id: 9, tokenHash: 'h9'.repeat(32), expiresAtMs: Date.now() + 60000 };

  const activeUsersByCookie = {
    [cookieOwner]: {
      session: sessOwner,
      user: { id: 1, email: 'owner@example.com', displayName: 'Owner One', accountRole: 'standard_user', accountStatus: 'active', emailVerified: true },
    },
    [cookieMember]: {
      session: sessMember,
      user: { id: 2, email: 'member@example.com', displayName: 'Member Two', accountRole: 'standard_user', accountStatus: 'active', emailVerified: true },
    },
    [cookieInvitee]: {
      session: sessInvitee,
      user: { id: 3, email: 'invitee@example.com', displayName: 'Invitee Three', accountRole: 'standard_user', accountStatus: 'active', emailVerified: true },
    },
    [cookieOutsider]: {
      session: sessOutsider,
      user: { id: 9, email: 'outsider@example.com', displayName: 'Outsider Nine', accountRole: 'standard_user', accountStatus: 'active', emailVerified: true },
    },
  };

  const csrfOwner = issueCsrfToken(
    { context: 'sess', serverBoundSubject: buildSessionSubject(sessOwner.id, sessOwner.tokenHash) },
    TEST_SECURITY_CONFIG,
  ).token;
  const csrfMember = issueCsrfToken(
    { context: 'sess', serverBoundSubject: buildSessionSubject(sessMember.id, sessMember.tokenHash) },
    TEST_SECURITY_CONFIG,
  ).token;
  const csrfInvitee = issueCsrfToken(
    { context: 'sess', serverBoundSubject: buildSessionSubject(sessInvitee.id, sessInvitee.tokenHash) },
    TEST_SECURITY_CONFIG,
  ).token;
  const csrfOutsider = issueCsrfToken(
    { context: 'sess', serverBoundSubject: buildSessionSubject(sessOutsider.id, sessOutsider.tokenHash) },
    TEST_SECURITY_CONFIG,
  ).token;

  const resolveSessionFn = async (req) => {
    const rawCookie = req.cookies?.st_session;
    const entry = rawCookie ? activeUsersByCookie[rawCookie] : null;
    if (!entry) return { status: 'missing', session: null, user: null };
    return { status: 'active', session: entry.session, user: entry.user };
  };

  const requireAuthFn = () => createRequireAuth(resolveSessionFn);
  const requireCsrfFn = (ctx) =>
    createRequireCsrf(ctx, { resolveSessionFn, securityConfig: TEST_SECURITY_CONFIG });

  const teamRouter = createTeamRouter({
    controller: createTeamController(
      {
        createTeam: (p) => createTeam(p, { dbOverride: db }),
        listTeams: (p) => listTeams(p, { dbOverride: db }),
        getTeamDetails: (p) => getTeamDetails(p, { dbOverride: db }),
        listTeamMembers: (p) => listTeamMembers(p, { dbOverride: db }),
      },
      {
        appointInitialTeamLeader: (p) => appointInitialTeamLeader(p, { dbOverride: db }),
        issueTeamInvitation: (p) =>
          issueTeamInvitation(p, { dbOverride: db, securityConfig: TEST_SECURITY_CONFIG }),
        listTeamInvitations: (p) => listTeamInvitations(p, { dbOverride: db }),
        revokeTeamInvitation: (p) => revokeTeamInvitation(p, { dbOverride: db }),
      },
    ),
    requireAuthFn,
    requireCsrfFn,
  });

  const invitationRouter = createTeamInvitationRouter({
    controller: createTeamInvitationController({
      listMyPendingInvitations: (p) => listMyPendingInvitations(p, { dbOverride: db }),
      acceptTeamInvitation: (p) => acceptTeamInvitation(p, { dbOverride: db }),
      declineTeamInvitation: (p) => declineTeamInvitation(p, { dbOverride: db }),
    }),
    requireAuthFn,
    requireCsrfFn,
  });

  const soloRouter = createSoloTaskRouter({
    controller: createSoloTaskController({
      listSoloTasks: (p) => listSoloTasks(p, { dbOverride: db }),
    }),
    requireAuthFn,
    requireCsrfFn,
  });

  const app = express();
  app.use(cookiePreParserMiddleware({ isProduction: false }));
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/teams', teamRouter);
  app.use('/api/team-invitations', invitationRouter);
  app.use('/api/solo-tasks', soloRouter);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    // 1. Unauthenticated access rejected (401)
    assert.equal((await fetch(`${baseUrl}/api/team-invitations/pending`)).status, 401);

    // 2. Missing CSRF rejected (403)
    assert.equal(
      (
        await fetch(`${baseUrl}/api/teams/10/leader`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: TEST_ORIGIN,
            Cookie: `st_session=${cookieOwner}`,
          },
          body: JSON.stringify({ userId: 2 }),
        })
      ).status,
      403,
    );

    // 2b. With zero active Team Leaders: ordinary member is denied (403), Team Owner can invite first member (201)
    const memberInviteDenied = await fetch(`${baseUrl}/api/teams/10/invitations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieMember}`,
        'X-CSRF-Token': csrfMember,
      },
      body: JSON.stringify({ email: 'denied-by-member@example.com', proposedRole: 'team_member' }),
    });
    assert.equal(memberInviteDenied.status, 403);
    assert.equal((await memberInviteDenied.json()).code, 'TEAM_LEADER_REQUIRED');

    const ownerZeroLeaderInvite = await fetch(`${baseUrl}/api/teams/10/invitations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieOwner}`,
        'X-CSRF-Token': csrfOwner,
      },
      body: JSON.stringify({ email: 'owner-first@example.com', proposedRole: 'team_member' }),
    });
    assert.equal(ownerZeroLeaderInvite.status, 201);
    const ownerZeroLeaderJson = await ownerZeroLeaderInvite.json();
    assert.equal('token_hash' in ownerZeroLeaderJson.invitation, false);
    assert.equal(ownerZeroLeaderJson.invitation.invitedBy, 1);

    // 2c. owner_full: With zero Team Leaders, Team Owner lists & revokes pending invitation without dispatching email or leaking token
    const ownerZeroListRes = await fetch(`${baseUrl}/api/teams/10/invitations?status=pending`, {
      headers: { Cookie: `st_session=${cookieOwner}` },
    });
    assert.equal(ownerZeroListRes.status, 200);
    const ownerZeroListJson = await ownerZeroListRes.json();
    assert.ok(ownerZeroListJson.invitations.some((i) => i.id === ownerZeroLeaderJson.invitation.id));
    assert.equal('token_hash' in ownerZeroListJson.invitations[0], false);

    // Ordinary member & non-member denied list and revoke
    assert.equal(
      (
        await fetch(`${baseUrl}/api/teams/10/invitations`, {
          headers: { Cookie: `st_session=${cookieMember}` },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/teams/10/invitations`, {
          headers: { Cookie: `st_session=${cookieOutsider}` },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/teams/10/invitations/${ownerZeroLeaderJson.invitation.id}/revoke`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: TEST_ORIGIN,
            Cookie: `st_session=${cookieMember}`,
            'X-CSRF-Token': csrfMember,
          },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/teams/10/invitations/${ownerZeroLeaderJson.invitation.id}/revoke`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: TEST_ORIGIN,
            Cookie: `st_session=${cookieOutsider}`,
            'X-CSRF-Token': csrfOutsider,
          },
        })
      ).status,
      403,
    );

    const outboxBeforeZeroRevoke = (await db('email_outbox')).length;
    const ownerZeroRevokeRes = await fetch(
      `${baseUrl}/api/teams/10/invitations/${ownerZeroLeaderJson.invitation.id}/revoke`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: TEST_ORIGIN,
          Cookie: `st_session=${cookieOwner}`,
          'X-CSRF-Token': csrfOwner,
        },
      },
    );
    assert.equal(ownerZeroRevokeRes.status, 200);
    const ownerZeroRevokeJson = await ownerZeroRevokeRes.json();
    assert.equal(ownerZeroRevokeJson.invitation.status, 'revoked');
    assert.equal('token_hash' in ownerZeroRevokeJson.invitation, false);
    assert.equal('token' in ownerZeroRevokeJson.invitation, false);
    assert.equal((await db('email_outbox')).length, outboxBeforeZeroRevoke);

    // 3. Team Owner appoints member 2 as initial Team Leader (200)
    const appointRes = await fetch(`${baseUrl}/api/teams/10/leader`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieOwner}`,
        'X-CSRF-Token': csrfOwner,
      },
      body: JSON.stringify({ userId: 2 }),
    });
    assert.equal(appointRes.status, 200);
    assert.equal((await appointRes.json()).membership.teamRole, 'team_leader');

    // 3b. Team Owner can still invite when an active Team Leader already exists (201)
    const ownerWithLeaderInvite = await fetch(`${baseUrl}/api/teams/10/invitations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieOwner}`,
        'X-CSRF-Token': csrfOwner,
      },
      body: JSON.stringify({ email: 'owner-second@example.com', proposedRole: 'team_member' }),
    });
    assert.equal(ownerWithLeaderInvite.status, 201);
    const ownerWithLeaderJson = await ownerWithLeaderInvite.json();

    // 3c. With Team Leader active, Team Owner can still list and revoke invitations via HTTP
    const ownerLedListRes = await fetch(`${baseUrl}/api/teams/10/invitations`, {
      headers: { Cookie: `st_session=${cookieOwner}` },
    });
    assert.equal(ownerLedListRes.status, 200);

    const outboxBeforeOwnerLedRevoke = (await db('email_outbox')).length;
    const ownerLedRevokeRes = await fetch(
      `${baseUrl}/api/teams/10/invitations/${ownerWithLeaderJson.invitation.id}/revoke`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: TEST_ORIGIN,
          Cookie: `st_session=${cookieOwner}`,
          'X-CSRF-Token': csrfOwner,
        },
      },
    );
    assert.equal(ownerLedRevokeRes.status, 200);
    assert.equal((await ownerLedRevokeRes.json()).invitation.status, 'revoked');
    assert.equal((await db('email_outbox')).length, outboxBeforeOwnerLedRevoke);

    // 4. Newly appointed Team Leader issues invitation (201), lists invitations (200), revokes team invitation (200), cannot revoke Team 20's invitation (404)
    const inviteRes = await fetch(`${baseUrl}/api/teams/10/invitations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieMember}`,
        'X-CSRF-Token': csrfMember,
      },
      body: JSON.stringify({ email: 'brandnew@example.com', proposedRole: 'team_member' }),
    });
    assert.equal(inviteRes.status, 201);
    const inviteJson = await inviteRes.json();
    assert.equal('token_hash' in inviteJson.invitation, false);

    const leaderListRes = await fetch(`${baseUrl}/api/teams/10/invitations?status=pending`, {
      headers: { Cookie: `st_session=${cookieMember}` },
    });
    assert.equal(leaderListRes.status, 200);

    const leaderRevokeRes = await fetch(
      `${baseUrl}/api/teams/10/invitations/${inviteJson.invitation.id}/revoke`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: TEST_ORIGIN,
          Cookie: `st_session=${cookieMember}`,
          'X-CSRF-Token': csrfMember,
        },
      },
    );
    assert.equal(leaderRevokeRes.status, 200);
    assert.equal((await leaderRevokeRes.json()).invitation.status, 'revoked');

    const crossRevokeRes = await fetch(`${baseUrl}/api/teams/10/invitations/51/revoke`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieMember}`,
        'X-CSRF-Token': csrfMember,
      },
    });
    assert.equal(crossRevokeRes.status, 404);

    // 5. Invitee lists pending invitations and accepts with raw token
    const pendingRes = await fetch(`${baseUrl}/api/team-invitations/pending`, {
      headers: { Cookie: `st_session=${cookieInvitee}` },
    });
    assert.equal(pendingRes.status, 200);
    const pendingBody = await pendingRes.json();
    assert.equal(pendingBody.invitations.length, 1);
    assert.equal(pendingBody.invitations[0].id, 50);

    const acceptRes = await fetch(`${baseUrl}/api/team-invitations/accept`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        Cookie: `st_session=${cookieInvitee}`,
        'X-CSRF-Token': csrfInvitee,
      },
      body: JSON.stringify({ token: rawInviteToken }),
    });
    assert.equal(acceptRes.status, 200);
    const acceptBody = await acceptRes.json();
    assert.equal(acceptBody.invitation.status, 'accepted');
    assert.equal(acceptBody.membership.teamRole, 'team_member');

    // 6. Solo Task endpoint unaffected
    assert.equal(
      (
        await fetch(`${baseUrl}/api/solo-tasks`, {
          headers: { Cookie: `st_session=${cookieOwner}` },
        })
      ).status,
      200,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
