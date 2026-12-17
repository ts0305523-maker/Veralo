'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { diskStatus, DISK_DEGRADED_BYTES } = require('../src/services/readiness-utils');

test('low disk degrades readiness at the 1.5 GiB threshold', () => {
  assert.equal(diskStatus(DISK_DEGRADED_BYTES + 1).ok, true);
  assert.equal(diskStatus(DISK_DEGRADED_BYTES - 1).ok, false);
  assert.equal(diskStatus(null).ok, false);
  assert.equal(diskStatus(null).reason, 'disk_probe_unavailable');
});
