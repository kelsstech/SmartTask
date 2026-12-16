import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createTaskRequestService } from '../src/services/taskRequestService.js';
import { createCollaborativeTaskService } from '../src/services/collaborativeTaskService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TASK_REQUEST_SERVICE_PATH = path.resolve(
  __dirname,
  '../src/services/taskRequestService.js',
);
const COLLABORATIVE_TASK_SERVICE_PATH = path.resolve(
  __dirname,
  '../src/services/collaborativeTaskService.js',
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

test('taskRequestService & collaborativeTaskService follow SmartTask credential & env conventions', () => {
  for (const filePath of [
    TASK_REQUEST_SERVICE_PATH,
    COLLABORATIVE_TASK_SERVICE_PATH,
  ]) {
    const source = fs.readFileSync(filePath, 'utf8');
    assert.match(source, /import\.meta\.env\?\.VITE_API_BASE_URL/);
    assert.match(source, /credentials:\s*'include'/);
    assert.equal(source.includes('localhost:5000'), false);
  }
});

test('taskRequestService GET endpoints construct exact URLs/queries without calling getSession', async () => {
  const calls = [];
  let sessionCalls = 0;

  const service = createTaskRequestService({
    fetchFn: async (url, init) => {
      calls.push({ url, init });
      return makeJsonResponse(200, { ok: true, requests: [] });
    },
    getSessionFn: async () => {
      sessionCalls += 1;
      return { ok: true, data: { csrfToken: 'csrf-tok' } };
    },
    clearSessionCsrfFn: () => {},
  });

  await service.listTeamTaskRequests(10, {
    status: 'pending',
    requestType: 'task_reassignment',
    taskId: 401,
    mineOnly: true,
  });
  await service.listProjectTaskRequests(101, { status: 'all' });
  await service.getTaskRequest(777);

  assert.equal(sessionCalls, 0);
  assert.equal(
    calls[0].url,
    '/api/teams/10/task-requests?status=pending&requestType=task_reassignment&taskId=401&mineOnly=true',
  );
  assert.equal(calls[0].init.credentials, 'include');
  assert.equal(calls[1].url, '/api/projects/101/task-requests');
  assert.equal(calls[2].url, '/api/task-requests/777');
});

test('taskRequestService mutations attach X-CSRF-Token, clean optional keys, and clear CSRF on 401/CSRF errors', async () => {
  const calls = [];
  let clearedCount = 0;

  const service = createTaskRequestService({
    fetchFn: async (url, init) => {
      calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/cancel')) {
        return makeJsonResponse(401, {
          ok: false,
          code: 'UNAUTHENTICATED',
          message: 'Session expired',
        });
      }
      if (url.endsWith('/reject')) {
        return makeJsonResponse(403, {
          ok: false,
          code: 'CSRF_INVALID',
          message: 'Invalid CSRF token',
        });
      }
      return makeJsonResponse(200, { ok: true, request: { id: 90 } });
    },
    getSessionFn: async () => ({
      ok: true,
      data: { csrfToken: 'req-csrf-123' },
    }),
    clearSessionCsrfFn: () => {
      clearedCount += 1;
    },
  });

  const submitRes = await service.submitTeamTaskRequest(10, {
    requestType: 'task_creation',
    taskId: null,
    payload: { title: 'Write QA Plan', priority: 'high' },
    requesterReason: 'Need coverage before freeze',
  });
  assert.equal(submitRes.ok, true);
  assert.equal(calls[0].url, '/api/teams/10/task-requests');
  assert.equal(calls[0].init.headers['X-CSRF-Token'], 'req-csrf-123');
  assert.equal('taskId' in calls[0].body, false);

  await service.submitProjectTaskRequest(101, {
    requestType: 'task_deletion',
    taskId: 55,
    payload: {},
    requesterReason: 'Duplicate task',
  });
  assert.equal(calls[1].url, '/api/projects/101/task-requests');
  assert.equal(calls[1].body.taskId, 55);

  await service.approveTaskRequest(90, {
    decisionNotes: 'Looks good',
    assigneeUserId: null,
  });
  assert.equal(calls[2].url, '/api/task-requests/90/approve');
  assert.equal('assigneeUserId' in calls[2].body, false);

  await service.approveTaskRequest(91, {
    decisionNotes: 'Assign to Alice',
    assigneeUserId: 3,
  });
  assert.equal(calls[3].body.assigneeUserId, 3);

  const rejectRes = await service.rejectTaskRequest(92, {
    decisionNotes: 'Insufficient detail',
  });
  assert.equal(rejectRes.ok, false);
  assert.equal(rejectRes.code, 'CSRF_INVALID');

  const cancelRes = await service.cancelTaskRequest(93, {
    reason: 'No longer needed',
  });
  assert.equal(cancelRes.ok, false);
  assert.equal(cancelRes.status, 401);
  assert.equal(clearedCount, 2);
});

test('collaborativeTaskService constructs exact endpoints, query strings, CSRF headers, and clears CSRF on 401', async () => {
  const calls = [];
  let cleared = 0;

  const service = createCollaborativeTaskService({
    fetchFn: async (url, init) => {
      calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/restore')) {
        return makeJsonResponse(401, {
          ok: false,
          code: 'UNAUTHENTICATED',
          message: 'Expired',
        });
      }
      return makeJsonResponse(200, { ok: true, tasks: [], task: { id: 500 } });
    },
    getSessionFn: async () => ({
      ok: true,
      data: { csrfToken: 'task-csrf-999' },
    }),
    clearSessionCsrfFn: () => {
      cleared += 1;
    },
  });

  await service.listTeamTasks(10, { includeArchived: true, status: 'in_progress' });
  await service.listProjectTasks(101, { assigneeUserId: 3 });
  await service.getCollaborativeTask(500);
  await service.createTeamTask(10, {
    title: 'Team Runbook',
    priority: 'medium',
    assigneeUserId: null,
    assignmentReason: '   ',
  });
  await service.createProjectTask(101, {
    title: 'Project Spec',
    priority: 'high',
    assigneeUserId: 3,
    assignmentReason: 'Owner of spec',
  });
  await service.updateCollaborativeTaskDetails(500, { title: 'Updated Runbook' });
  await service.reassignCollaborativeTask(500, { assigneeUserId: 4, reason: 'Load balance' });
  await service.updateCollaborativeTaskProgress(500, { progress: 65 });
  await service.completeCollaborativeTask(500);
  await service.reopenCollaborativeTask(500, { progress: 40, reason: 'Add edge tests' });
  await service.archiveCollaborativeTask(500);
  const depListRes = await service.listCollaborativeTaskDependencies(500);
  const depAddRes = await service.addCollaborativeTaskDependency(500, {
    prerequisiteTaskId: 499,
  });
  const depDelRes = await service.removeCollaborativeTaskDependency(500, 499);
  const restoreRes = await service.restoreCollaborativeTask(500, {
    replacementAssigneeUserId: 4,
    reason: 'Resumed',
  });

  assert.equal(
    calls[0].url,
    '/api/teams/10/tasks?includeArchived=true&status=in_progress',
  );
  assert.equal(calls[1].url, '/api/projects/101/tasks?assigneeUserId=3');
  assert.equal(calls[2].url, '/api/collaborative-tasks/500');
  assert.equal(calls[3].url, '/api/teams/10/tasks');
  assert.equal('assignmentReason' in calls[3].body, false);
  assert.equal(calls[4].url, '/api/projects/101/tasks');
  assert.equal(calls[4].body.assignmentReason, 'Owner of spec');
  assert.equal(calls[5].init.method, 'PATCH');
  assert.equal(calls[6].url, '/api/collaborative-tasks/500/assignee');
  assert.equal(calls[7].url, '/api/collaborative-tasks/500/progress');
  assert.equal(calls[8].url, '/api/collaborative-tasks/500/complete');
  assert.equal(calls[9].url, '/api/collaborative-tasks/500/reopen');
  assert.equal(calls[10].url, '/api/collaborative-tasks/500/archive');
  assert.equal(calls[11].url, '/api/collaborative-tasks/500/dependencies');
  assert.equal(calls[11].init.method, 'GET');
  assert.equal(depListRes.ok, true);
  assert.equal(calls[12].url, '/api/collaborative-tasks/500/dependencies');
  assert.equal(calls[12].init.method, 'POST');
  assert.equal(calls[12].body.prerequisiteTaskId, 499);
  assert.equal(depAddRes.ok, true);
  assert.equal(calls[13].url, '/api/collaborative-tasks/500/dependencies/499');
  assert.equal(calls[13].init.method, 'DELETE');
  assert.equal(depDelRes.ok, true);
  assert.equal(restoreRes.ok, false);
  assert.equal(cleared, 1);
});
