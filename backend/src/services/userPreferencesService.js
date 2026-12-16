const { getDb, withRepeatableReadTransaction } = require('../database/knex');
const {
  authFail,
  normalizeActorContext,
  runReadAuthorization,
} = require('./authorizationService');

const DEFAULT_PREFERENCES = Object.freeze({
  theme: 'system',
  language: 'en',
  default_task_view: 'list',
  default_task_sort: 'due_date',
  tasks_per_page: 20,
});

const ALLOWED_VALUES = Object.freeze({
  theme: ['system', 'light', 'dark'],
  language: ['en', 'fil'],
  default_task_view: ['list', 'board'],
  default_task_sort: ['due_date', 'priority', 'created_at'],
  tasks_per_page: [10, 20, 50, 100],
});

function validatePreferences(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return null;
  }

  const keys = Object.keys(input);

  if (
    keys.length === 0 ||
    keys.some((key) => !Object.hasOwn(ALLOWED_VALUES, key))
  ) {
    return null;
  }

  for (const key of keys) {
    if (!ALLOWED_VALUES[key].includes(input[key])) {
      return null;
    }
  }

  return Object.fromEntries(keys.map((key) => [key, input[key]]));
}

function createUserPreferencesService({
  dbProvider = getDb,
  transactionRunner = withRepeatableReadTransaction,
} = {}) {
  async function getPreferences({ actorUser, dbOverride = null } = {}) {
    const actor = normalizeActorContext(actorUser);

    if (!actor.ok) {
      return actor;
    }

    return runReadAuthorization(
      async (db) => {
        const row = await db('user_preferences')
          .select(
            'theme',
            'language',
            'default_task_view',
            'default_task_sort',
            'tasks_per_page',
          )
          .where({ user_id: actor.userId })
          .first();

        return {
          ok: true,
          status: 200,
          preferences: {
            ...DEFAULT_PREFERENCES,
            ...(row || {}),
          },
        };
      },
      { dbOverride: dbOverride || dbProvider() },
    );
  }

  async function updatePreferences({
    actorUser,
    preferences,
    dbOverride = null,
  } = {}) {
    const actor = normalizeActorContext(actorUser);

    if (!actor.ok) {
      return actor;
    }

    const validated = validatePreferences(preferences);

    if (!validated) {
      return authFail(
        422,
        'INVALID_PREFERENCES',
        'Provide valid preference fields with supported values.',
      );
    }

    await transactionRunner(async (trx) => {
      await trx('user_preferences')
        .insert({
          user_id: actor.userId,
          ...DEFAULT_PREFERENCES,
          ...validated,
        })
        .onConflict('user_id')
        .merge({
          ...validated,
          updated_at: trx.fn.now(3),
        });
    }, dbOverride);

    const readResult = await getPreferences({
      actorUser,
      dbOverride: dbOverride || dbProvider(),
    });

    if (!readResult.ok) {
      return readResult;
    }

    return {
      ok: true,
      status: 200,
      preferences: readResult.preferences,
    };
  }

  return {
    getPreferences,
    updatePreferences,
  };
}

module.exports = {
  DEFAULT_PREFERENCES,
  ALLOWED_VALUES,
  validatePreferences,
  createUserPreferencesService,
  ...createUserPreferencesService(),
};
