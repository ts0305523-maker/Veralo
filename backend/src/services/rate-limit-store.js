'use strict';

const { pool } = require('../db');

class PostgresRateLimitStore {
  constructor({ windowMs = 15 * 60 * 1000, prefix = 'sensitive' } = {}) {
    this.windowMs = windowMs;
    this.prefix = prefix;
    this.localKeys = 0;
  }

  init(options) {
    if (options?.windowMs) this.windowMs = options.windowMs;
  }

  async increment(key) {
    const now = Date.now();
    const start = new Date(Math.floor(now / this.windowMs) * this.windowMs);
    const expires = new Date(start.getTime() + this.windowMs);
    const scopedKey = `${this.prefix}:${key}`;
    const q = await pool.query(
      `INSERT INTO rate_limit_counters(window_start,key,count,expires_at)
       VALUES($1,$2,1,$3)
       ON CONFLICT(window_start,key) DO UPDATE
       SET count=rate_limit_counters.count+1,expires_at=EXCLUDED.expires_at
       RETURNING count`,
      [start, scopedKey, expires]
    );
    const totalHits = Number(q.rows[0].count);
    return {
      totalHits,
      resetTime: new Date(start.getTime() + this.windowMs)
    };
  }

  async decrement(key) {
    const now = Date.now();
    const start = new Date(Math.floor(now / this.windowMs) * this.windowMs);
    await pool.query(
      `UPDATE rate_limit_counters SET count=GREATEST(0,count-1)
       WHERE window_start=$1 AND key=$2`,
      [start, `${this.prefix}:${key}`]
    );
  }

  async resetKey(key) {
    const now = Date.now();
    const start = new Date(Math.floor(now / this.windowMs) * this.windowMs);
    await pool.query(
      'DELETE FROM rate_limit_counters WHERE window_start=$1 AND key=$2',
      [start, `${this.prefix}:${key}`]
    );
  }
}

module.exports = { PostgresRateLimitStore };
