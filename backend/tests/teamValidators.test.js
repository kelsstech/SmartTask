const test = require('node:test');
const assert = require('node:assert/strict');

const {
  TEAM_NAME_MAX,
  TEAM_SLUG_MAX,
  generateSlugFromName,
  parseTeamId,
  validateCreateTeamPayload,
  validateTeamName,
  validateTeamSlug,
  validateTeamTimezone,
} = require('../src/validators/teamValidators');

test('parseTeamId accepts positive integers and rejects malformed IDs', () => {
  assert.deepEqual(parseTeamId('1'), { ok: true, value: 1 });
  assert.deepEqual(parseTeamId(42), { ok: true, value: 42 });

  for (const invalid of ['0', '-5', '012', '1.5', 'TEAM-1', 'abc', '', null, undefined, 0, -1]) {
    const res = parseTeamId(invalid);
    assert.equal(res.ok, false, `Expected ${String(invalid)} to fail`);
    assert.equal(res.status, 400);
    assert.equal(res.code, 'VALIDATION_ERROR');
  }
});

test('validateTeamName trims whitespace and enforces length 2-150', () => {
  assert.deepEqual(validateTeamName('  Product Delivery  '), {
    ok: true,
    value: 'Product Delivery',
  });
  assert.equal(validateTeamName('A').ok, false);
  assert.equal(validateTeamName('   ').ok, false);
  assert.equal(validateTeamName('x'.repeat(TEAM_NAME_MAX + 1)).ok, false);
  assert.equal(validateTeamName(123).ok, false);
});

test('validateTeamSlug normalizes valid slugs, supports auto-generation, and rejects invalid formats', () => {
  assert.deepEqual(validateTeamSlug(undefined), {
    ok: true,
    provided: false,
    value: null,
  });
  assert.deepEqual(validateTeamSlug('   '), {
    ok: true,
    provided: false,
    value: null,
  });
  assert.deepEqual(validateTeamSlug('  Core-Platform-01  '), {
    ok: true,
    provided: true,
    value: 'core-platform-01',
  });

  assert.equal(validateTeamSlug('a').ok, false);
  assert.equal(validateTeamSlug('-bad-leading').ok, false);
  assert.equal(validateTeamSlug('bad--double').ok, false);
  assert.equal(validateTeamSlug('bad_underscore').ok, false);
  assert.equal(validateTeamSlug('x'.repeat(TEAM_SLUG_MAX + 1)).ok, false);
  assert.equal(validateTeamSlug(42).ok, false);

  assert.equal(generateSlugFromName('Product Delivery & QA Team!'), 'product-delivery-qa-team');
  assert.equal(generateSlugFromName('!!!'), 'team');
});

test('validateTeamTimezone accepts valid IANA zones, falls back when omitted, and rejects invalid values', () => {
  assert.deepEqual(validateTeamTimezone(undefined, 'Asia/Manila'), {
    ok: true,
    provided: false,
    value: 'Asia/Manila',
  });
  assert.deepEqual(validateTeamTimezone('  UTC '), {
    ok: true,
    provided: true,
    value: 'UTC',
  });

  const invalidTz = validateTeamTimezone('Mars/Olympus');
  assert.equal(invalidTz.ok, false);
  assert.equal(invalidTz.status, 422);
});

test('validateCreateTeamPayload validates inputs and strips client-supplied privilege fields', () => {
  assert.equal(validateCreateTeamPayload(null).status, 400);
  assert.equal(validateCreateTeamPayload([]).status, 400);

  const valid = validateCreateTeamPayload(
    {
      name: '  Operations Alpha ',
      timezone: 'Asia/Manila',
      ownerUserId: 999,
      teamRole: 'team_leader',
      status: 'archived',
    },
    { defaultTimeZone: 'UTC' },
  );

  assert.deepEqual(valid, {
    ok: true,
    value: {
      name: 'Operations Alpha',
      slugProvided: false,
      slug: 'operations-alpha',
      timezone: 'Asia/Manila',
    },
  });
});
