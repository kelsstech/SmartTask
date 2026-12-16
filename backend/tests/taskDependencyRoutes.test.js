const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const { createRequireAuth } = require('../src/middleware/authMiddleware');
const { createRequireCsrf } = require('../src/middleware/csrfMiddleware');
const { createTaskDependencyController } = require('../src/controllers/taskDependencyController');
const { createTaskDependencyRouter } = require('../src/routes/taskDependencyRoutes');

test('taskDependencyRoutes enforces auth, CSRF, and routes collaborative/solo requests cleanly', async () => {
  const calls = [];
  const stubService = {
    listCollaborativeTaskDependencies: async (arg) => {
      calls.push({ op: 'listCollab', ...arg });
      return {
        ok: true,
        status: 200,
        taskId: Number(arg.taskId),
        scopeType: 'team',
        teamId: 10,
        projectId: null,
        dependencies: [],
        dependents: [],
      };
    },
    addCollaborativeTaskDependency: async (arg) => {
      calls.push({ op: 'addCollab', ...arg });
      return {
        ok: true,
        status: 201,
        dependency: { id: 1, taskId: Number(arg.taskId), prerequisiteTaskId: arg.payload.prerequisiteTaskId },
        dependencies: [{ id: 1, taskId: Number(arg.taskId), prerequisiteTaskId: arg.payload.prerequisiteTaskId }],
        dependents: [],
      };
    },
    removeCollaborativeTaskDependency: async (arg) => {
      calls.push({ op: 'removeCollab', ...arg });
      return {
        ok: true,
        status: 200,
        removedPrerequisiteTaskId: Number(arg.prerequisiteTaskId),
        dependencies: [],
        dependents: [],
      };
    },
    listSoloTaskDependencies: async (arg) => {
      calls.push({ op: 'listSolo', ...arg });
      return {
        ok: true,
        status: 200,
        taskId: Number(arg.taskId),
        scopeType: 'solo',
        dependencies: [],
        dependents: [],
      };
    },
    addSoloTaskDependency: async (arg) => {
      calls.push({ op: 'addSolo', ...arg });
      return {
        ok: true,
        status: 201,
        dependency: { id: 2, taskId: Number(arg.taskId), prerequisiteTaskId: arg.payload.prerequisiteTaskId },
        dependencies: [{ id: 2, taskId: Number(arg.taskId), prerequisiteTaskId: arg.payload.prerequisiteTaskId }],
        dependents: [],
      };
    },
    removeSoloTaskDependency: async (arg) => {
      calls.push({ op: 'removeSolo', ...arg });
      return {
        ok: true,
        status: 200,
        removedPrerequisiteTaskId: Number(arg.prerequisiteTaskId),
        dependencies: [],
        dependents: [],
      };
    },
  };

  const app = express();
  app.use(express.json());
  const requireAuthFn = () => (req, res, next) => {
    if (!req.headers.authorization) {
      return res.status(401).json({ ok: false, code: 'UNAUTHENTICATED', message: 'Auth required.' });
    }
    req.authUser = { id: 1, accountStatus: 'active', emailVerified: true };
    return next();
  };
  const requireCsrfFn = () => (req, res, next) => {
    if (req.headers['x-csrf-token'] !== 'valid-csrf') {
      return res.status(403).json({ ok: false, code: 'CSRF_INVALID', message: 'CSRF required.' });
    }
    return next();
  };

  const controller = createTaskDependencyController(stubService);
  app.use('/api', createTaskDependencyRouter({ controller, requireAuthFn, requireCsrfFn }));

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Unauthenticated rejected
    const unauth = await fetch(`${baseUrl}/api/collaborative-tasks/50/dependencies`);
    assert.equal(unauth.status, 401);

    // Missing CSRF rejected on POST
    const noCsrf = await fetch(`${baseUrl}/api/collaborative-tasks/50/dependencies`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ prerequisiteTaskId: 51 }),
    });
    assert.equal(noCsrf.status, 403);

    // Valid collaborative CRUD
    const addCollab = await fetch(`${baseUrl}/api/collaborative-tasks/50/dependencies`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ok',
        'X-CSRF-Token': 'valid-csrf',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ prerequisiteTaskId: 51 }),
    });
    assert.equal(addCollab.status, 201);

    const delCollab = await fetch(`${baseUrl}/api/collaborative-tasks/50/dependencies/51`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer ok', 'X-CSRF-Token': 'valid-csrf' },
    });
    assert.equal(delCollab.status, 200);

    // Valid solo CRUD
    const getSolo = await fetch(`${baseUrl}/api/solo-tasks/101/dependencies`, {
      headers: { Authorization: 'Bearer ok' },
    });
    assert.equal(getSolo.status, 200);

    const addSolo = await fetch(`${baseUrl}/api/solo-tasks/101/dependencies`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ok',
        'X-CSRF-Token': 'valid-csrf',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ prerequisiteTaskId: 102 }),
    });
    assert.equal(addSolo.status, 201);
    assert.equal(calls.length, 4);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// Keep middleware imports explicitly verified
assert.equal(typeof createRequireAuth, 'function');
assert.equal(typeof createRequireCsrf, 'function');
