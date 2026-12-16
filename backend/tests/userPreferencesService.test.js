const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULT_PREFERENCES,
  validatePreferences,
} = require('../src/services/userPreferencesService');

test('returns the expected default preferences', () => {
  assert.deepEqual(DEFAULT_PREFERENCES, {
    theme: 'system',
    language: 'en',
    default_task_view: 'list',
    default_task_sort: 'due_date',
    tasks_per_page: 20,
  });
});

test('accepts supported preference values', () => {
  assert.deepEqual(
    validatePreferences({
      theme: 'dark',
      language: 'fil',
      default_task_view: 'board',
      default_task_sort: 'priority',
      tasks_per_page: 50,
    }),
    {
      theme: 'dark',
      language: 'fil',
      default_task_view: 'board',
      default_task_sort: 'priority',
      tasks_per_page: 50,
    },
  );
});

test('accepts partial preference updates', () => {
  assert.deepEqual(
    validatePreferences({ theme: 'light' }),
    { theme: 'light' },
  );
});

test('rejects empty, null, array, and non-object inputs', () => {
  for (const value of [null, [], {}, 'dark', 10]) {
    assert.equal(validatePreferences(value), null);
  }
});

test('rejects unsupported fields', () => {
  assert.equal(
    validatePreferences({ theme: 'dark', accountRole: 'system_admin' }),
    null,
  );
});

test('rejects unsupported values', () => {
  const invalidCases = [
    { theme: 'blue' },
    { language: 'xx' },
    { default_task_view: 'calendar' },
    { default_task_sort: 'name' },
    { tasks_per_page: 25 },
  ];

  for (const input of invalidCases) {
    assert.equal(validatePreferences(input), null);
  }
});

test('returns default preferences when the user has no saved row', async () => {
  const { createUserPreferencesService } = require('../src/services/userPreferencesService');

  let queriedTable = null;

  const fakeDb = (table) => {
    queriedTable = table;

    return {
      select() {
        return this;
      },
      where(criteria) {
        assert.deepEqual(criteria, { user_id: 7 });
        return this;
      },
      async first() {
        return undefined;
      },
    };
  };

  const service = createUserPreferencesService({
    dbProvider: () => fakeDb,
  });

  const result = await service.getPreferences({
    actorUser: { id: 7, accountStatus: 'active', emailVerified: true },
  });

  assert.equal(queriedTable, 'user_preferences');
  assert.equal(result.ok, true);
  assert.deepEqual(result.preferences, DEFAULT_PREFERENCES);
});

test('rejects preference access for an invalid actor', async () => {
  const { createUserPreferencesService } = require('../src/services/userPreferencesService');

  let databaseCalled = false;

  const service = createUserPreferencesService({
    dbProvider: () => {
      databaseCalled = true;
      throw new Error('Database should not be called.');
    },
  });

  const result = await service.getPreferences({
    actorUser: { id: 'invalid' },
  });

  assert.equal(result.ok, false);
  assert.equal(databaseCalled, false);
});
