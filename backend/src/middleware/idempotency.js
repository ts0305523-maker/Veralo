'use strict';

const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const { pool } = require('../db');

const TARGETS = [
  /^\/api\/invoices\/[^/]+\/issue(?:\/|$)/,
  /^\/api\/billing\/checkout(?:\/|$)/,
  /^\/api\/billing\/change-plan(?:\/|$)/,
  /^\/api\/fix-all\/proposals\/[^/]+\/review(?:\/|$)/,
  /^\/api\/p3\/bulk-fix\/[^/]+\/apply(?:\/|$)/,
  /^\/api\/p3\/upload-sessions\/[^/]+\/complete(?:\/|$)/,
  /^\/api\/delivery\/email(?:\/|$)/,
  /^\/api\/connectors\/connect(?:\/|$)/,
  /^\/api\/organisations\/[^/]+\/members(?:\/|$)/,
  /^\/api\/admin\/billing\/refund(?:\/|$)/
];

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function requestUserId(req) {
  const header = req.get('Authorization') || '';
  const token = header.startsWith('Bearer ')
    ? header.slice(7)
    : req.cookies?.access_token;
  if (!token || !process.env.JWT_SECRET) return null;
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET, { issuer: 'project-zero-x' });
    return payload.sub || null;
  } catch {
    return null;
  }
}

async function idempotency(req, res, next) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  const requestPath = new URL(req.originalUrl, 'http://localhost').pathname;
  if (!TARGETS.some((pattern) => pattern.test(requestPath))) return next();
  const key = req.get('Idempotency-Key');
  if (!key) return next();
  if (key.length > 200) return res.status(400).json({ error: 'Idempotency-Key is too long.' });

  const userId = requestUserId(req);
  if (!userId) return next(); // Authentication middleware returns the correct 401 response.
  const hash = crypto.createHash('sha256').update(stable(req.body || {})).digest('hex');
  const client = await pool.connect();
  let finished = false;

  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM idempotency_keys WHERE expires_at < NOW()');
    await client.query(
      `INSERT INTO idempotency_keys(idempotency_key,user_id,method,path,request_hash)
       VALUES($1,$2,$3,$4,$5) ON CONFLICT(idempotency_key,user_id,method,path) DO NOTHING`,
      [key, userId, req.method, requestPath, hash]
    );
    const row = await client.query(
      `SELECT request_hash,response_status,response_body
       FROM idempotency_keys
       WHERE idempotency_key=$1 AND user_id=$2 AND method=$3 AND path=$4
       FOR UPDATE`,
      [key, userId, req.method, requestPath]
    );
    const saved = row.rows[0];
    if (!saved || saved.request_hash !== hash) {
      await client.query('ROLLBACK');
      finished = true;
      client.release();
      return res.status(422).json({
        error: 'This Idempotency-Key was already used with a different request body.',
        code: 'IDEMPOTENCY_KEY_REUSED'
      });
    }
    if (saved.response_status !== null) {
      await client.query('COMMIT');
      finished = true;
      client.release();
      return res.status(saved.response_status).json(saved.response_body);
    }

    const originalJson = res.json.bind(res);
    res.json = async (body) => {
      if (finished) return originalJson(body);
      try {
        if ([401, 403, 429].includes(res.statusCode)) {
          await client.query(
            `DELETE FROM idempotency_keys
             WHERE idempotency_key=$1 AND user_id=$2 AND method=$3 AND path=$4`,
            [key, userId, req.method, requestPath]
          );
        } else {
          await client.query(
            `UPDATE idempotency_keys
             SET response_status=$5,response_body=$6,expires_at=NOW()+INTERVAL '24 hours'
             WHERE idempotency_key=$1 AND user_id=$2 AND method=$3 AND path=$4`,
            [key, userId, req.method, requestPath, res.statusCode, JSON.stringify(body ?? null)]
          );
        }
        await client.query('COMMIT');
        finished = true;
        client.release();
      } catch (error) {
        try { await client.query('ROLLBACK'); } catch {}
        finished = true;
        client.release();
        console.error('[idempotency] response persistence failed:', error.message);
        return originalJson(body);
      }
      return originalJson(body);
    };
    res.on('close', async () => {
      if (!finished) {
        finished = true;
        try { await client.query('ROLLBACK'); } catch {}
        client.release();
      }
    });
    next();
  } catch (error) {
    if (!finished) {
      try { await client.query('ROLLBACK'); } catch {}
      client.release();
    }
    next(error);
  }
}

module.exports = { idempotency, stable, TARGETS };
