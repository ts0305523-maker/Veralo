'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDatabase = Boolean(process.env.DATABASE_URL);
const { pool } = require('../src/db');
const { withAdvisoryLock } = require('../src/services/job-lock');

test('only one concurrent runner holds the same advisory lock', { skip: !hasDatabase }, async () => {
  const lockName = `round3-test-${Date.now()}`;
  let executions = 0;
  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });

  const first = withAdvisoryLock(lockName, async () => {
    executions += 1;
    await firstGate;
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const second = await withAdvisoryLock(lockName, async () => {
    executions += 1;
  });
  assert.deepEqual(second, { skipped: true, reason: 'lock_held' });
  releaseFirst();
  await first;
  assert.equal(executions, 1);

  await assert.rejects(
    withAdvisoryLock(lockName, async () => { throw new Error('simulated job failure'); }),
    /simulated job failure/
  );
  const afterFailure = await withAdvisoryLock(lockName, async () => 'lock-released');
  assert.equal(afterFailure, 'lock-released');
});

test.after(async () => {
  if (hasDatabase) await pool.end();
});
