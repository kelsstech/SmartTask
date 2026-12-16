import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createTeamService } from '../src/services/teamService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TEAM_SERVICE_PATH = path.resolve(__dirname, '../src/services/teamService.js');

function makeJsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        return String(name).toLowerCase() === 'content-type'
          ? 'application/json; charset=utf-8'
          : null;
      },
    },
    async json() {
      return body;
    },
  };
}

test('teamService source follows SmartTask same-origin relative URL and credential conventions', () => {
  const source = fs.readFileSync(TEAM_SERVICE_PATH, 'utf8');
  assert.match(source, /import\.meta\.env\?\.VITE_API_BASE_URL/);
  assert.match(source, /credentials:\s*'include'/);
  assert.equal(source.includes('localhost:5000'), false);
});

test('teamService GET endpoints construct exact URLs without calling getSession for CSRF', async () => {
  const calls = [];
  let sessionCalls = 0;

  const service = createTeamService({
    fetchFn: async (url, init) => {
      calls.push({ url, init });
      return makeJsonResponse(200, {
        ok: true,
        activities: [],
        pagination: { limit: 10, hasMore: true, nextCursor: 'cur_abc_123' },
      });
    },
    getSessionFn: async () => {
      sessionCalls += 1;
      return { ok: true, data: { csrfToken: 'csrf-tok' } };
    },
    clearSessionCsrfFn: () => {},
  });

  await service.listTeams();
  await service.getTeam(42);
  await service.listTeamMembers(42);
  await service.listPendingInvitations();
  await service.listTeamInvitations(42);
  await service.listTeamInvitations(42, { status: 'all' });
  await service.listTeamInvitations(42, { status: 'ALL' });
  await service.listTeamInvitations(42, { status: 'Pending' });

  const activityRes = await service.listTeamActivity(42, {
    limit: 10,
    cursor: 'prev_cursor',
    category: 'task',
    projectId: 7,
    actorUserId: 9,
    from: '2026-12-01T00:00:00Z',
    to: new Date('2026-12-15T12:00:00.000Z'),
  });

  assert.equal(sessionCalls, 0);
  assert.equal(activityRes.ok, true);
  assert.equal(activityRes.data.pagination.nextCursor, 'cur_abc_123');
  assert.equal(activityRes.data.pagination.hasMore, true);

  assert.deepEqual(
    calls.map((c) => `${c.init.method} ${c.url}`),
    [
      'GET /api/teams',
      'GET /api/teams/42',
      'GET /api/teams/42/members',
      'GET /api/team-invitations/pending',
      'GET /api/teams/42/invitations',
      'GET /api/teams/42/invitations',
      'GET /api/teams/42/invitations',
      'GET /api/teams/42/invitations?status=pending',
      'GET /api/teams/42/activity?limit=10&cursor=prev_cursor&category=task&projectId=7&actorUserId=9&from=2026-12-01T00%3A00%3A00Z&to=2026-12-15T12%3A00%3A00.000Z',
    ],
  );

  for (const call of calls) {
    assert.equal(call.init.credentials, 'include');
    assert.equal(call.init.headers['X-CSRF-Token'], undefined);
  }
});

test('teamService mutations acquire session CSRF token, send X-CSRF-Token, and enforce contract payloads', async () => {
  const calls = [];
  let getSessionCount = 0;

  const service = createTeamService({
    fetchFn: async (url, init) => {
      calls.push({
        url,
        method: init.method,
        credentials: init.credentials,
        headers: init.headers,
        body: JSON.parse(init.body),
      });
      return makeJsonResponse(200, { ok: true });
    },
    getSessionFn: async () => {
      getSessionCount += 1;
      return { ok: true, data: { csrfToken: `sess-csrf-${getSessionCount}` } };
    },
    clearSessionCsrfFn: () => {},
  });

  await service.createTeam({ name: 'Platform', timezone: 'UTC' });
  await service.updateTeam(10, { name: 'Platform v2', timezone: 'Asia/Manila' });
  await service.archiveTeam(10);
  await service.appointInitialTeamLeader(10, 5);
  await service.changeTeamMemberRole(10, 5, {
    teamRole: 'team_leader',
    reason: 'Lead promotion',
  });
  await service.removeTeamMember(10, 5, {
    reason: 'Cleanup',
    projectLeaderReplacements: { 99: 6 },
    taskHandovers: { 120: 6 },
  });
  await service.leaveTeam(10, { reason: 'Moving on' });

  // Invitation creation must send `proposedRole` and NEVER `role`
  await service.issueTeamInvitation(10, {
    email: 'invitee@example.test',
    role: 'team_leader',
  });
  await service.revokeTeamInvitation(10, 77);

  // Accept/decline send raw token, never invitation ID
  const rawToken = 'A'.repeat(48);
  await service.acceptTeamInvitation({ token: rawToken });
  await service.declineTeamInvitation(rawToken);

  assert.equal(getSessionCount, 11);
  assert.equal(calls.length, 11);

  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.url}`),
    [
      'POST /api/teams',
      'PATCH /api/teams/10',
      'POST /api/teams/10/archive',
      'POST /api/teams/10/leader',
      'PATCH /api/teams/10/members/5/role',
      'POST /api/teams/10/members/5/remove',
      'POST /api/teams/10/leave',
      'POST /api/teams/10/invitations',
      'POST /api/teams/10/invitations/77/revoke',
      'POST /api/team-invitations/accept',
      'POST /api/team-invitations/decline',
    ],
  );

  for (let i = 0; i < calls.length; i += 1) {
    assert.equal(calls[i].credentials, 'include');
    assert.equal(calls[i].headers['X-CSRF-Token'], `sess-csrf-${i + 1}`);
  }

  assert.deepEqual(calls[3].body, { userId: 5 });
  assert.deepEqual(calls[7].body, {
    email: 'invitee@example.test',
    proposedRole: 'team_leader',
  });
  assert.equal(Object.prototype.hasOwnProperty.call(calls[7].body, 'role'), false);
  assert.deepEqual(calls[9].body, { token: rawToken });
  assert.deepEqual(calls[10].body, { token: rawToken });

  // Reject missing/empty raw token locally without invoking fetch
  const fetchCountBeforeInvalid = calls.length;
  const badAccept = await service.acceptTeamInvitation({ id: 77 });
  assert.equal(badAccept.ok, false);
  assert.equal(badAccept.status, 400);
  assert.equal(badAccept.code, 'INVALID_INVITATION_TOKEN');
  assert.equal(calls.length, fetchCountBeforeInvalid);
});

test('teamService handles 401, CSRF_* rotation errors, backend error codes, non-JSON, and network errors consistently', async () => {
  let clearCount = 0;
  let sessionCallCount = 0;
  let nextResponse = null;

  const service = createTeamService({
    fetchFn: async () => nextResponse(),
    getSessionFn: async () => {
      sessionCallCount += 1;
      return { ok: true, data: { csrfToken: 'tok-1' } };
    },
    clearSessionCsrfFn: () => {
      clearCount += 1;
    },
  });

  // 1. 401 on GET clears CSRF memory and preserves error status/code
  nextResponse = async () =>
    makeJsonResponse(401, {
      ok: false,
      code: 'UNAUTHENTICATED',
      message: 'Session expired.',
    });
  const unauthRes = await service.listTeams();
  assert.equal(unauthRes.ok, false);
  assert.equal(unauthRes.status, 401);
  assert.equal(unauthRes.code, 'UNAUTHENTICATED');
  assert.equal(clearCount, 1);

  // 2. CSRF_EXPIRED on mutation clears CSRF memory and refreshes session token
  nextResponse = async () =>
    makeJsonResponse(403, {
      ok: false,
      code: 'CSRF_EXPIRED',
      message: 'CSRF token expired.',
    });
  const csrfRes = await service.createTeam({ name: 'Retry Team' });
  assert.equal(csrfRes.ok, false);
  assert.equal(csrfRes.status, 403);
  assert.equal(csrfRes.code, 'CSRF_EXPIRED');
  assert.equal(clearCount, 2);
  assert.equal(sessionCallCount, 2);

  // 3. Domain conflict 409 preserves exact backend error code without clearing CSRF
  nextResponse = async () =>
    makeJsonResponse(409, {
      ok: false,
      code: 'TEAM_HAS_PENDING_REQUESTS',
      message: 'Pending requests block archive.',
    });
  const conflictRes = await service.archiveTeam(10);
  assert.equal(conflictRes.ok, false);
  assert.equal(conflictRes.unavailable, false);
  assert.equal(conflictRes.status, 409);
  assert.equal(conflictRes.code, 'TEAM_HAS_PENDING_REQUESTS');
  assert.equal(clearCount, 2);

  // 4. Non-JSON 502 response -> unavailable: true, SERVICE_UNAVAILABLE
  nextResponse = async () => ({
    ok: false,
    status: 502,
    headers: { get: () => 'text/html' },
    async json() {
      throw new Error('not json');
    },
  });
  const htmlRes = await service.listTeams();
  assert.equal(htmlRes.ok, false);
  assert.equal(htmlRes.unavailable, true);
  assert.equal(htmlRes.status, 502);
  assert.equal(htmlRes.code, 'SERVICE_UNAVAILABLE');

  // 5. Network failure -> status 0, NETWORK_ERROR, unavailable: true
  nextResponse = async () => {
    throw new TypeError('Failed to fetch');
  };
  const netRes = await service.listTeams();
  assert.equal(netRes.ok, false);
  assert.equal(netRes.unavailable, true);
  assert.equal(netRes.status, 0);
  assert.equal(netRes.code, 'NETWORK_ERROR');
});
