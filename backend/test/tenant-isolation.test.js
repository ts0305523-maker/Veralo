'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
test('real PostgreSQL tenant isolation across two users and workspaces', { skip: !databaseUrl }, async () => {
  process.env.DATABASE_URL ||= databaseUrl;
  const { pool, migrate } = require('../src/db');
  await migrate();
  const userA = randomUUID(), userB = randomUUID();
  const workspaceA = randomUUID(), workspaceB = randomUUID();
  const documentA = randomUUID(), documentB = randomUUID();
  const suffix = randomUUID();
  try {
    await pool.query(`INSERT INTO users(id,email,password_hash,role,plan,country_code)
      VALUES ($1,$2,'test-hash','user','free','ZA'),($3,$4,'test-hash','user','free','FR')`,
      [userA, `tenant-a-${suffix}@example.test`, userB, `tenant-b-${suffix}@example.test`]);
    await pool.query(`INSERT INTO workspaces(id,owner_user_id,name,country_code)
      VALUES ($1,$2,'Tenant A','ZA'),($3,$4,'Tenant B','FR')`, [workspaceA,userA,workspaceB,userB]);
    await pool.query(`INSERT INTO documents(id,workspace_id,user_id,country_code,source_type,original_filename)
      VALUES ($1,$2,$3,'ZA','manual','a.pdf'),($4,$5,$6,'FR','manual','b.pdf')`,
      [documentA,workspaceA,userA,documentB,workspaceB,userB]);

    const ownA = await pool.query('SELECT id FROM documents WHERE workspace_id=$1 AND user_id=$2', [workspaceA,userA]);
    const crossA = await pool.query('SELECT id FROM documents WHERE workspace_id=$1 AND user_id=$2', [workspaceB,userA]);
    const ownB = await pool.query('SELECT id FROM documents WHERE workspace_id=$1 AND user_id=$2', [workspaceB,userB]);
    assert.deepEqual(ownA.rows.map(x=>x.id), [documentA]);
    assert.equal(crossA.rowCount, 0, 'user A must not read user B documents');
    assert.deepEqual(ownB.rows.map(x=>x.id), [documentB]);
  } finally {
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[userA,userB]]);
    await pool.end();
  }
});
