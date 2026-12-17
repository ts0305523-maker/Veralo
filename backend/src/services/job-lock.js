'use strict';

const { pool } = require('../db');

/**
 * Holds a PostgreSQL session advisory lock for the entire callback. Do not
 * replace this with a pool.query lock: session locks belong to one connection.
 */
async function withAdvisoryLock(name, fn) {
  if (!name || typeof fn !== 'function') throw new Error('Lock name and callback are required');
  const client = await pool.connect();
  let locked = false;
  try {
    const result = await client.query('SELECT pg_try_advisory_lock(hashtext($1)) AS locked', [name]);
    locked = result.rows[0]?.locked === true;
    if (!locked) {
      const instanceId = process.env.INSTANCE_ID || process.env.RENDER_INSTANCE_ID || 'unknown';
      console.log(`[job-lock ${instanceId}] ${name}: skipped, lock held by another instance`);
      return { skipped: true, reason: 'lock_held' };
    }
    return await fn();
  } finally {
    if (locked) {
      try { await client.query('SELECT pg_advisory_unlock(hashtext($1))', [name]); } catch {}
    }
    client.release();
  }
}

module.exports = { withAdvisoryLock };
