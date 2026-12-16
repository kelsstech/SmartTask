import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createProjectService } from '../src/services/projectService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_SERVICE_PATH = path.resolve(
  __dirname,
  '../src/services/projectService.js',
);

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

test('projectService source follows SmartTask same-origin relative URL and credential conventions', () => {
  const source = fs.readFileSync(PROJECT_SERVICE_PATH, 'utf8');
  assert.match(source, /import\.meta\.env\?\.VITE_API_BASE_URL/);
  assert.match(source, /credentials:\s*'include'/);
  assert.equal(source.includes('localhost:5000'), false);
});

test('projectService GET endpoints construct exact encoded URLs, use credentials include, and omit CSRF calls', async () => {
  const calls = [];
  let sessionCalls = 0;
  let queuedBody = null;

  const service = createProjectService({
    apiBaseUrl: 'https://api.example.test///',
    fetchFn: async (url, init) => {
      calls.push({ url, init });
      return makeJsonResponse(200, queuedBody);
    },
    getSessionFn: async () => {
      sessionCalls += 1;
      return { ok: true, data: { csrfToken: 'csrf-tok' } };
    },
    clearSessionCsrfFn: () => {},
  });

  queuedBody = {
    ok: true,
    teamId: 10,
    projects: [{ id: 101, teamId: 10, name: 'Core API', status: 'active' }],
  };
  const listRes = await service.listTeamProjects('10/alpha?x=1');

  queuedBody = {
    ok: true,
    project: { id: 101, teamId: 10, name: 'Core API', status: 'active' },
  };
  const getRes = await service.getProject('101#frag');

  queuedBody = {
    ok: true,
    teamId: 10,
    projectId: 101,
    members: [{ userId: 3, projectRole: 'project_leader' }],
  };
  const membersRes = await service.listProjectMembers('101/sub');

  queuedBody = {
    ok: true,
    scope: { scopeType: 'project', teamId: 10, projectId: 101 },
    tasks: [{ id: 401, title: 'Audit endpoints', status: 'in_progress' }],
  };
  const tasksRes = await service.listProjectTasks('101/sub', {
    assigneeUserId: 7,
  });

  assert.equal(sessionCalls, 0);
  assert.equal(listRes.ok, true);
  assert.equal(listRes.status, 200);
  assert.deepEqual(listRes.data.projects, [
    { id: 101, teamId: 10, name: 'Core API', status: 'active' },
  ]);
  assert.equal(getRes.ok, true);
  assert.equal(getRes.data.project.id, 101);
  assert.equal(membersRes.ok, true);
  assert.deepEqual(membersRes.data.members, [
    { userId: 3, projectRole: 'project_leader' },
  ]);
  assert.equal(tasksRes.ok, true);
  assert.deepEqual(tasksRes.data.tasks, [
    { id: 401, title: 'Audit endpoints', status: 'in_progress' },
  ]);

  assert.deepEqual(
    calls.map((c) => `${c.init.method} ${c.url}`),
    [
      'GET https://api.example.test/api/teams/10%2Falpha%3Fx%3D1/projects',
      'GET https://api.example.test/api/projects/101%23frag',
      'GET https://api.example.test/api/projects/101%2Fsub/members',
      'GET https://api.example.test/api/projects/101%2Fsub/tasks?assigneeUserId=7',
    ],
  );

  for (const call of calls) {
    assert.equal(call.init.credentials, 'include');
    assert.equal(call.init.headers['X-CSRF-Token'], undefined);
  }
});

test('projectService mutations send exact endpoints, payloads, credentials, encoded IDs, and X-CSRF-Token', async () => {
  const calls = [];
  let getSessionCount = 0;

  const service = createProjectService({
    fetchFn: async (url, init) => {
      calls.push({
        url,
        method: init.method,
        credentials: init.credentials,
        headers: init.headers,
        body: JSON.parse(init.body),
      });
      return makeJsonResponse(200, { ok: true, preserved: true });
    },
    getSessionFn: async () => {
      getSessionCount += 1;
      return { ok: true, data: { csrfToken: `sess-csrf-${getSessionCount}` } };
    },
    clearSessionCsrfFn: () => {},
  });

  const createRes = await service.createProject(10, {
    name: 'Apollo',
    description: 'Phase 3C',
    timezone: 'Asia/Manila',
  });
  await service.createProject(10, { name: 'Minimal' });
  await service.updateProject(101, { name: 'Apollo v2', timezone: null });
  await service.archiveProject(101);
  await service.addProjectMember(101, {
    userId: 4,
    projectRole: 'project_member',
    reason: 'Assigned contributor',
  });
  await service.addProjectMember(101, { userId: 5 });
  await service.changeProjectMemberRole(101, '4/user', {
    projectRole: 'project_leader',
    reason: 'Rotation',
  });
  await service.removeProjectMember('101/proj', '4?user', {
    reason: 'Moved squad',
    replacementLeaderUserId: 3,
    taskHandovers: { 301: 3 },
  });

  assert.equal(createRes.ok, true);
  assert.equal(createRes.data.preserved, true);
  assert.equal(getSessionCount, 8);
  assert.equal(calls.length, 8);

  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.url}`),
    [
      'POST /api/teams/10/projects',
      'POST /api/teams/10/projects',
      'PATCH /api/projects/101',
      'POST /api/projects/101/archive',
      'POST /api/projects/101/members',
      'POST /api/projects/101/members',
      'PATCH /api/projects/101/members/4%2Fuser/role',
      'POST /api/projects/101%2Fproj/members/4%3Fuser/remove',
    ],
  );

  for (let i = 0; i < calls.length; i += 1) {
    assert.equal(calls[i].credentials, 'include');
    assert.equal(calls[i].headers['Content-Type'], 'application/json');
    assert.equal(calls[i].headers['X-CSRF-Token'], `sess-csrf-${i + 1}`);
  }

  assert.deepEqual(calls[0].body, {
    name: 'Apollo',
    description: 'Phase 3C',
    timezone: 'Asia/Manila',
  });
  assert.deepEqual(calls[1].body, { name: 'Minimal' });
  assert.equal(Object.prototype.hasOwnProperty.call(calls[1].body, 'description'), false);
  assert.deepEqual(calls[2].body, { name: 'Apollo v2', timezone: null });
  assert.deepEqual(calls[3].body, {});
  assert.deepEqual(calls[4].body, {
    userId: 4,
    projectRole: 'project_member',
    reason: 'Assigned contributor',
  });
  assert.deepEqual(calls[5].body, { userId: 5 });
  assert.equal(Object.prototype.hasOwnProperty.call(calls[5].body, 'projectRole'), false);
  assert.deepEqual(calls[6].body, {
    projectRole: 'project_leader',
    reason: 'Rotation',
  });
  assert.deepEqual(calls[7].body, {
    reason: 'Moved squad',
    replacementLeaderUserId: 3,
    taskHandovers: { 301: 3 },
  });
});

test('projectService handles missing CSRF token, 401 CSRF clearing, HTTP errors, non-JSON, and network errors', async () => {
  let fetchCalled = 0;
  let clearCount = 0;
  let nextSessionRes = { ok: true, data: {} };
  let nextFetch = null;

  const service = createProjectService({
    fetchFn: async (...args) => {
      fetchCalled += 1;
      return nextFetch(...args);
    },
    getSessionFn: async () => nextSessionRes,
    clearSessionCsrfFn: () => {
      clearCount += 1;
    },
  });

  // 1. Missing CSRF token blocks mutation before fetchFn
  const missingCsrfRes = await service.archiveProject(101);
  assert.equal(fetchCalled, 0);
  assert.equal(missingCsrfRes.ok, false);
  assert.equal(missingCsrfRes.unavailable, false);
  assert.equal(missingCsrfRes.status, 403);
  assert.equal(missingCsrfRes.code, 'CSRF_INVALID');

  // 2. Failed session fetch propagates cleanly without invoking fetchFn
  nextSessionRes = {
    ok: false,
    unavailable: true,
    status: 503,
    code: 'SERVICE_UNAVAILABLE',
    message: 'Session service unavailable.',
  };
  const failedSessionRes = await service.createProject(10, { name: 'Blocked' });
  assert.equal(fetchCalled, 0);
  assert.equal(failedSessionRes.ok, false);
  assert.equal(failedSessionRes.unavailable, true);
  assert.equal(failedSessionRes.status, 503);

  // Valid session token for subsequent calls
  nextSessionRes = { ok: true, data: { csrfToken: 'tok-1' } };

  // 3. 401 on GET clears CSRF memory
  nextFetch = async () =>
    makeJsonResponse(401, {
      ok: false,
      code: 'UNAUTHENTICATED',
      message: 'Authentication required.',
    });
  const unauthGetRes = await service.getProject(101);
  assert.equal(unauthGetRes.ok, false);
  assert.equal(unauthGetRes.status, 401);
  assert.equal(unauthGetRes.code, 'UNAUTHENTICATED');
  assert.equal(clearCount, 1);

  // 4. 401 on mutation clears CSRF memory
  const unauthMutRes = await service.updateProject(101, { name: 'Updated' });
  assert.equal(unauthMutRes.ok, false);
  assert.equal(unauthMutRes.status, 401);
  assert.equal(clearCount, 2);

  // 5. CSRF_EXPIRED clears CSRF memory and re-syncs session
  let syncedSessions = 0;
  const serviceWithSpy = createProjectService({
    fetchFn: async () =>
      makeJsonResponse(403, {
        ok: false,
        code: 'CSRF_EXPIRED',
        message: 'CSRF expired.',
      }),
    getSessionFn: async () => {
      syncedSessions += 1;
      return { ok: true, data: { csrfToken: 'tok-fresh' } };
    },
    clearSessionCsrfFn: () => {
      clearCount += 1;
    },
  });
  const expiredCsrfRes = await serviceWithSpy.archiveProject(101);
  assert.equal(expiredCsrfRes.ok, false);
  assert.equal(expiredCsrfRes.code, 'CSRF_EXPIRED');
  assert.equal(clearCount, 3);
  assert.equal(syncedSessions, 2);

  // 6. 409 conflict preserves backend error code without clearing CSRF
  nextFetch = async () =>
    makeJsonResponse(409, {
      ok: false,
      code: 'PROJECT_HAS_PENDING_REQUESTS',
      message: 'Cannot archive a project while pending project task requests exist.',
    });
  const conflictRes = await service.archiveProject(101);
  assert.equal(conflictRes.ok, false);
  assert.equal(conflictRes.unavailable, false);
  assert.equal(conflictRes.status, 409);
  assert.equal(conflictRes.code, 'PROJECT_HAS_PENDING_REQUESTS');
  assert.equal(clearCount, 3);

  // 7. Non-JSON 502 response -> unavailable: true, SERVICE_UNAVAILABLE
  nextFetch = async () => ({
    ok: false,
    status: 502,
    headers: { get: () => 'text/html' },
    async json() {
      throw new Error('not json');
    },
  });
  const htmlRes = await service.listProjectMembers(101);
  assert.equal(htmlRes.ok, false);
  assert.equal(htmlRes.unavailable, true);
  assert.equal(htmlRes.status, 502);
  assert.equal(htmlRes.code, 'SERVICE_UNAVAILABLE');

  // 8. Network failure -> status 0, NETWORK_ERROR, unavailable: true
  nextFetch = async () => {
    throw new TypeError('Failed to fetch');
  };
  const netRes = await service.listTeamProjects(10);
  assert.equal(netRes.ok, false);
  assert.equal(netRes.unavailable, true);
  assert.equal(netRes.status, 0);
  assert.equal(netRes.code, 'NETWORK_ERROR');
});
