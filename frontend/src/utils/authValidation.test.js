import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  validateLoginIdentifier,
  validateNewPassword,
  validateUsername,
} from './authValidation.js';

test('validateLoginIdentifier accepts email addresses and normalized usernames', () => {
  assert.equal(validateLoginIdentifier(''), 'Email address or username is required.');
  assert.equal(validateLoginIdentifier('   '), 'Email address or username is required.');
  assert.equal(validateLoginIdentifier('alex@example.com'), '');
  assert.equal(validateLoginIdentifier('  Alex_01  '), '');
  assert.equal(validateLoginIdentifier('invalid@'), 'Enter a valid email address or username.');
  assert.equal(validateLoginIdentifier('1badname'), 'Enter a valid email address or username.');
});

test('validateUsername enforces Option A normalization and regex bounds', () => {
  assert.equal(validateUsername('  Alex_Team9 '), '');
  assert.notEqual(validateUsername('ab'), '');
  assert.notEqual(validateUsername('a'.repeat(31)), '');
  assert.notEqual(validateUsername('bad-hyphen'), '');
});

test('password policy enforces 15-128 characters without extra composition rules', () => {
  assert.equal(PASSWORD_MIN_LENGTH, 15);
  assert.equal(PASSWORD_MAX_LENGTH, 128);
  assert.notEqual(validateNewPassword('14-chars-only!'), '');
  assert.equal(validateNewPassword('simplelowercasepassphrase'), '');
  assert.notEqual(validateNewPassword('a'.repeat(129)), '');
});
