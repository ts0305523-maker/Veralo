'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { schemaCompatibility } = require('../src/services/readiness-utils');

test('schema readiness rejects a database newer than the running code', () => {
  assert.deepEqual(schemaCompatibility('015_future_migration', '014_current'), {
    ok: false,
    reason: 'schema_newer_than_code'
  });
});

test('schema readiness reports when primary migration is pending', () => {
  assert.deepEqual(schemaCompatibility('013_previous', '014_current'), {
    ok: false,
    reason: 'primary_migration_pending'
  });
});

test('matching schema versions are ready', () => {
  assert.deepEqual(schemaCompatibility('014_v4_round3', '014_current'), {
    ok: true,
    reason: null
  });
});
