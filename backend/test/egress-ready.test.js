'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { egressStatus } = require('../src/services/readiness-utils');

test('required egress report must be present, fresh and fully passing', () => {
  const now = Date.now();
  assert.equal(egressStatus(null, 900000, now).ok, false);
  assert.equal(egressStatus({
    checked_at: new Date(now - 901000).toISOString(),
    required_failed: 0
  }, 900000, now).reason, 'egress_report_stale');
  assert.equal(egressStatus({
    checked_at: new Date(now - 1000).toISOString(),
    required_failed: 1
  }, 900000, now).reason, 'required_egress_failed');
  assert.equal(egressStatus({
    checked_at: new Date(now - 1000).toISOString(),
    required_failed: 0
  }, 900000, now).ok, true);
});
