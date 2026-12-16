const test = require('node:test');
const assert = require('node:assert/strict');

const {
  getEffectiveLocalDate,
  isSoloTaskOverdue,
  normalizeDueDateOutput,
  parseTaskId,
  validateCreateSoloTaskPayload,
  validateDueDate,
  validateProgressValue,
  validateReopenPayload,
  validateTaskDescription,
  validateTaskPriority,
  validateTaskTitle,
  validateUpdateSoloTaskPayload,
} = require('../src/validators/taskValidators');

test('parseTaskId accepts positive integers and rejects malformed IDs', () => {
  assert.deepEqual(parseTaskId('1'), { ok: true, value: 1 });
  assert.deepEqual(parseTaskId(42), { ok: true, value: 42 });

  for (const invalid of ['0', '-5', '012', '1.5', 'SOLO-101', 'abc', '', null, undefined, 0, -1, 1.2]) {
    const res = parseTaskId(invalid);
    assert.equal(res.ok, false, `Expected ${String(invalid)} to fail`);
    assert.equal(res.status, 400);
    assert.equal(res.code, 'VALIDATION_ERROR');
  }
});

test('validateTaskTitle enforces trimmed length 3-120', () => {
  assert.deepEqual(validateTaskTitle('  Write API tests  '), {
    ok: true,
    value: 'Write API tests',
  });
  assert.equal(validateTaskTitle('ab').ok, false);
  assert.equal(validateTaskTitle('   ').ok, false);
  assert.equal(validateTaskTitle('x'.repeat(121)).ok, false);
  assert.equal(validateTaskTitle(123).ok, false);
});

test('validateTaskDescription trims optional strings and enforces 500-char limit', () => {
  assert.deepEqual(validateTaskDescription(undefined), {
    ok: true,
    provided: false,
    value: null,
  });
  assert.deepEqual(validateTaskDescription(null), {
    ok: true,
    provided: true,
    value: null,
  });
  assert.deepEqual(validateTaskDescription('   '), {
    ok: true,
    provided: true,
    value: null,
  });
  assert.deepEqual(validateTaskDescription('  Details here  '), {
    ok: true,
    provided: true,
    value: 'Details here',
  });

  const tooLong = validateTaskDescription('a'.repeat(501));
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.status, 422);
});

test('validateTaskPriority accepts only low, medium, high', () => {
  assert.deepEqual(validateTaskPriority('low'), {
    ok: true,
    provided: true,
    value: 'low',
  });
  assert.deepEqual(validateTaskPriority('medium'), {
    ok: true,
    provided: true,
    value: 'medium',
  });
  assert.deepEqual(validateTaskPriority('high'), {
    ok: true,
    provided: true,
    value: 'high',
  });
  assert.deepEqual(validateTaskPriority(undefined, { defaultIfUndefined: true }), {
    ok: true,
    provided: false,
    value: 'medium',
  });

  assert.equal(validateTaskPriority('urgent').ok, false);
  assert.equal(validateTaskPriority('HIGH').ok, false);
});

test('validateDueDate enforces actual YYYY-MM-DD calendar dates', () => {
  assert.deepEqual(validateDueDate('2024-02-29'), {
    ok: true,
    provided: true,
    value: '2024-02-29',
  });
  assert.deepEqual(validateDueDate(null), {
    ok: true,
    provided: true,
    value: null,
  });
  assert.deepEqual(validateDueDate('   '), {
    ok: true,
    provided: true,
    value: null,
  });

  for (const badDate of ['2026-02-29', '2026-02-30', '2026-04-31', '2026-13-01', '12/13/2026', '2026-1-5', 20261213]) {
    const res = validateDueDate(badDate);
    assert.equal(res.ok, false, `Expected ${String(badDate)} to be rejected`);
    assert.equal(res.status, 422);
  }
});

test('validateProgressValue permits only integers 0-99 and rejects 100', () => {
  assert.deepEqual(validateProgressValue(0), { ok: true, value: 0 });
  assert.deepEqual(validateProgressValue(1), { ok: true, value: 1 });
  assert.deepEqual(validateProgressValue(99), { ok: true, value: 99 });

  const hundred = validateProgressValue(100);
  assert.equal(hundred.ok, false);
  assert.equal(hundred.status, 422);
  assert.match(hundred.message, /completion/i);

  for (const invalid of [-1, 101, 50.5, '50', null, undefined, NaN]) {
    const res = validateProgressValue(invalid);
    assert.equal(res.ok, false);
    assert.equal(res.status, 422);
  }
});

test('validateReopenPayload enforces integer progress 1-99 and trimmed reason', () => {
  assert.deepEqual(
    validateReopenPayload({ progress: 90, reason: '  Additional QA checks needed  ' }),
    {
      ok: true,
      value: { progress: 90, reason: 'Additional QA checks needed' },
    },
  );
  assert.equal(validateReopenPayload({ progress: 1, reason: 'abc' }).ok, true);
  assert.equal(validateReopenPayload({ progress: 99, reason: 'abc' }).ok, true);

  assert.equal(validateReopenPayload({ progress: 0, reason: 'Valid reason' }).ok, false);
  assert.equal(validateReopenPayload({ progress: 100, reason: 'Valid reason' }).ok, false);
  assert.equal(validateReopenPayload({ progress: 50, reason: '   ' }).ok, false);
  assert.equal(validateReopenPayload({ progress: 50, reason: 'no' }).ok, false);
  assert.equal(validateReopenPayload(null).status, 400);
});

test('validateCreateSoloTaskPayload and validateUpdateSoloTaskPayload validate boundaries', () => {
  const created = validateCreateSoloTaskPayload({
    title: '  Build unit tests ',
    priority: 'high',
    dueDate: '2026-12-20',
  });
  assert.deepEqual(created, {
    ok: true,
    value: {
      title: 'Build unit tests',
      description: null,
      priority: 'high',
      dueDate: '2026-12-20',
    },
  });

  const wrongScope = validateCreateSoloTaskPayload({
    title: 'Cross scope test',
    scopeType: 'team',
  });
  assert.equal(wrongScope.ok, false);
  assert.equal(wrongScope.status, 422);

  const emptyPatch = validateUpdateSoloTaskPayload({});
  assert.equal(emptyPatch.ok, false);
  assert.equal(emptyPatch.status, 422);

  const validPatch = validateUpdateSoloTaskPayload({ dueDate: null });
  assert.deepEqual(validPatch, {
    ok: true,
    value: { dueDate: null },
  });
});

test('timezone overdue calculation and due date output normalization handle boundaries accurately', () => {
  const utcInstant = new Date('2026-12-13T20:00:00.000Z');
  assert.equal(getEffectiveLocalDate('UTC', utcInstant), '2026-12-13');
  assert.equal(getEffectiveLocalDate('Asia/Manila', utcInstant), '2026-12-14');
  assert.equal(getEffectiveLocalDate('Invalid/Zone', utcInstant), '2026-12-13');

  assert.equal(
    normalizeDueDateOutput(new Date('2026-12-13T00:00:00.000Z')),
    '2026-12-13',
  );
  assert.equal(normalizeDueDateOutput('2026-12-13'), '2026-12-13');
  assert.equal(normalizeDueDateOutput(null), null);

  assert.equal(
    isSoloTaskOverdue(
      { dueDate: '2026-12-12', workflowStatus: 'in_progress', isArchived: false },
      '2026-12-13',
    ),
    true,
  );
  assert.equal(
    isSoloTaskOverdue(
      { dueDate: '2026-12-13', workflowStatus: 'in_progress', isArchived: false },
      '2026-12-13',
    ),
    false,
  );
  assert.equal(
    isSoloTaskOverdue(
      { dueDate: '2026-12-12', workflowStatus: 'completed', isArchived: false },
      '2026-12-13',
    ),
    false,
  );
  assert.equal(
    isSoloTaskOverdue(
      { dueDate: '2026-12-12', workflowStatus: 'pending', isArchived: true },
      '2026-12-13',
    ),
    false,
  );
});
