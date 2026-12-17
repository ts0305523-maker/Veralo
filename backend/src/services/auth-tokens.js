/**
 * Access + refresh token pair for HttpOnly cookie auth (spec 10.1).
 * Short-lived access token; rotating refresh token with reuse detection.
 */
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const { pool } = require('../db');
const { hashToken } = require('../security/crypto');

const ACCESS_TTL = process.env.ACCESS_TOKEN_TTL || '15m';
const REFRESH_DAYS = Number(process.env.REFRESH_TOKEN_DAYS || 30);

function signAccess(user, jti) {
  return jwt.sign(
    { sub: user.id, jti, typ: 'access' },
    process.env.JWT_SECRET,
    { expiresIn: ACCESS_TTL, issuer: 'project-zero-x' }
  );
}

async function issueSession(user, req) {
  const jti = crypto.randomUUID();
  const familyId = crypto.randomUUID();
  const refreshRaw = crypto.randomBytes(32).toString('base64url');
  const refreshHash = hashToken(refreshRaw);
  const expiresAt = new Date(Date.now() + REFRESH_DAYS * 86400000);
  const accessExpires = new Date(Date.now() + 15 * 60 * 1000);

  await pool.query(
    `INSERT INTO user_sessions(user_id, token_id, expires_at, user_agent, ip_hash)
     VALUES ($1,$2,$3,$4,$5)`,
    [
      user.id,
      jti,
      expiresAt,
      String(req.headers['user-agent'] || '').slice(0, 300) || null,
      crypto.createHash('sha256').update(String(req.ip || '')).digest('hex')
    ]
  );

  await pool.query(
    `INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at, user_agent, ip_hash)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [
      user.id,
      refreshHash,
      familyId,
      expiresAt,
      String(req.headers['user-agent'] || '').slice(0, 300) || null,
      crypto.createHash('sha256').update(String(req.ip || '')).digest('hex')
    ]
  );

  const accessToken = signAccess(user, jti);
  return {
    accessToken,
    refreshToken: refreshRaw,
    accessExpiresAt: accessExpires,
    refreshExpiresAt: expiresAt,
    jti
  };
}

async function rotateRefresh(refreshRaw, req) {
  const refreshHash = hashToken(refreshRaw);
  const q = await pool.query(
    `SELECT * FROM refresh_tokens WHERE token_hash=$1`,
    [refreshHash]
  );
  const row = q.rows[0];
  if (!row) return { error: 'invalid' };
  if (row.revoked_at) {
    // Reuse detection: revoke entire family
    await pool.query(
      `UPDATE refresh_tokens SET revoked_at=NOW() WHERE family_id=$1 AND revoked_at IS NULL`,
      [row.family_id]
    );
    return { error: 'reuse_detected' };
  }
  if (new Date(row.expires_at) < new Date()) return { error: 'expired' };

  const userQ = await pool.query(
    `SELECT id,email,role,plan,country_code,language,email_verified,subscription_status,current_period_end,trial_ends_at,suspended_at,mfa_enabled
     FROM users WHERE id=$1`,
    [row.user_id]
  );
  if (!userQ.rows[0] || userQ.rows[0].suspended_at) return { error: 'user' };

  const newRaw = crypto.randomBytes(32).toString('base64url');
  const newHash = hashToken(newRaw);
  const jti = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + REFRESH_DAYS * 86400000);

  await pool.query(`UPDATE refresh_tokens SET revoked_at=NOW() WHERE id=$1`, [row.id]);
  const ins = await pool.query(
    `INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at, user_agent, ip_hash)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [
      row.user_id,
      newHash,
      row.family_id,
      expiresAt,
      String(req.headers['user-agent'] || '').slice(0, 300) || null,
      crypto.createHash('sha256').update(String(req.ip || '')).digest('hex')
    ]
  );
  await pool.query(`UPDATE refresh_tokens SET replaced_by=$1 WHERE id=$2`, [ins.rows[0].id, row.id]);

  await pool.query(
    `INSERT INTO user_sessions(user_id, token_id, expires_at, user_agent, ip_hash)
     VALUES ($1,$2,$3,$4,$5)`,
    [
      row.user_id,
      jti,
      expiresAt,
      String(req.headers['user-agent'] || '').slice(0, 300) || null,
      crypto.createHash('sha256').update(String(req.ip || '')).digest('hex')
    ]
  );

  return {
    user: userQ.rows[0],
    accessToken: signAccess(userQ.rows[0], jti),
    refreshToken: newRaw,
    refreshExpiresAt: expiresAt,
    jti
  };
}

async function revokeRefresh(refreshRaw) {
  if (!refreshRaw) return;
  const refreshHash = hashToken(refreshRaw);
  await pool.query(
    `UPDATE refresh_tokens SET revoked_at=NOW() WHERE token_hash=$1 AND revoked_at IS NULL`,
    [refreshHash]
  );
}

function cookieOptions(maxAgeMs) {
  const secure = process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === 'true';
  const sameSite = process.env.COOKIE_SAMESITE || (secure ? 'none' : 'lax');
  return {
    httpOnly: true,
    secure,
    sameSite,
    path: '/',
    maxAge: maxAgeMs,
    ...(process.env.COOKIE_DOMAIN ? { domain: process.env.COOKIE_DOMAIN } : {})
  };
}

module.exports = {
  issueSession,
  rotateRefresh,
  revokeRefresh,
  signAccess,
  cookieOptions,
  ACCESS_TTL,
  REFRESH_DAYS
};
