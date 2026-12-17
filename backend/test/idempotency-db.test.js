'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDatabase = Boolean(process.env.DATABASE_URL);
const express = require('express');
const jwt = require('jsonwebtoken');
const { pool, migrate } = require('../src/db');
const { idempotency } = require('../src/middleware/idempotency');

test('idempotency middleware stores responses, rejects changed bodies and serializes duplicates', {
  skip: !hasDatabase
}, async () => {
  await migrate();
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'ci-only-idempotency-test-secret';
  const email = `idempotency-${Date.now()}@example.test`;
  const user = await pool.query(
    `INSERT INTO users(email,password_hash,plan)
     VALUES($1,'not-a-real-password-hash','free') RETURNING id`,
    [email]
  );
  const userId = user.rows[0].id;
  const token = jwt.sign({ sub: userId }, process.env.JWT_SECRET, {
    issuer: 'project-zero-x',
    expiresIn: '1h'
  });

  let executions = 0;
  const app = express();
  app.use(express.json());
  app.use('/api', idempotency);
  app.post('/api/invoices/:id/issue', async (req, res) => {
    executions += 1;
    if (req.body.wait) await new Promise((resolve) => setTimeout(resolve, 120));
    return res.status(201).json({ execution: executions, invoice: req.params.id, body: req.body });
  });

  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const send = (key, body) => fetch(`${base}/api/invoices/invoice-1/issue`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': key
    },
    body: JSON.stringify(body)
  });

  try {
    executions = 0;
    const first = await send('same-body-key', { amount: 25 });
    const firstBody = await first.json();
    const duplicate = await send('same-body-key', { amount: 25 });
    const duplicateBody = await duplicate.json();
    assert.equal(first.status, 201);
    assert.deepEqual(duplicateBody, firstBody);
    assert.equal(executions, 1);

    const changed = await send('same-body-key', { amount: 26 });
    assert.equal(changed.status, 422);
    assert.equal((await changed.json()).code, 'IDEMPOTENCY_KEY_REUSED');

    executions = 0;
    const concurrent = await Promise.all([
      send('concurrent-key', { amount: 50, wait: true }),
      send('concurrent-key', { amount: 50, wait: true })
    ]);
    const concurrentBodies = await Promise.all(concurrent.map((response) => response.json()));
    assert.equal(concurrent[0].status, 201);
    assert.deepEqual(concurrentBodies[0], concurrentBodies[1]);
    assert.equal(executions, 1);

    await pool.query(
      `UPDATE idempotency_keys SET expires_at=NOW()-INTERVAL '1 second'
       WHERE idempotency_key='same-body-key' AND user_id=$1`,
      [userId]
    );
    const afterExpiry = await send('same-body-key', { amount: 99 });
    assert.equal(afterExpiry.status, 201);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await pool.query('DELETE FROM users WHERE id=$1', [userId]);
    await pool.end();
  }
});
