'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDatabase = Boolean(process.env.DATABASE_URL);
const { migrate, pool } = require('../src/db');
const { PostgresRateLimitStore } = require('../src/services/rate-limit-store');

test('rate-limit increments are shared through PostgreSQL', { skip: !hasDatabase }, async () => {
  await migrate();
  const storeA = new PostgresRateLimitStore({ windowMs: 60000, prefix: 'round3-test' });
  const storeB = new PostgresRateLimitStore({ windowMs: 60000, prefix: 'round3-test' });
  const key = `shared-${Date.now()}`;
  const first = await storeA.increment(key);
  const second = await storeB.increment(key);
  assert.equal(second.totalHits, first.totalHits + 1);
  await storeA.resetKey(key);
});

test.after(async () => {
  if (hasDatabase) await pool.end();
});
