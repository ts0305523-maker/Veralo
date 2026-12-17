'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDatabase = Boolean(process.env.DATABASE_URL);
const { pool, migrate } = require('../src/db');
const { enqueue, claim } = require('../src/services/queue');

test('SKIP LOCKED prevents double claims and a stale running job can be reclaimed', {
  skip: !hasDatabase
}, async () => {
  await migrate();
  const key = `round3-queue-${Date.now()}`;
  const job = await enqueue('round3_queue_test', { marker: key }, {
    idempotencyKey: key,
    priority: -1000,
    maxAttempts: 4
  });

  try {
    const claimed = await Promise.all([
      claim(`worker-a-${key}`),
      claim(`worker-b-${key}`)
    ]);
    const claimsForTestJob = claimed.filter((candidate) => candidate?.id === job.id);
    assert.equal(claimsForTestJob.length, 1);

    await pool.query(
      `UPDATE processing_jobs
       SET heartbeat_at=NOW()-INTERVAL '11 minutes'
       WHERE id=$1`,
      [job.id]
    );
    const reclaimed = await claim(`backup-worker-${key}`);
    assert.equal(reclaimed.id, job.id);
    assert.equal(reclaimed.attempts, 2);
  } finally {
    await pool.query('DELETE FROM processing_jobs WHERE id=$1', [job.id]);
  }
});

test.after(async () => {
  if (hasDatabase) await pool.end();
});
