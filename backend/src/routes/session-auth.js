/**
 * Cookie-based session endpoints (spec 10.1).
 * Frontend may still use Bearer during transition; prefer cookies when AUTH_COOKIES=true.
 */
const r = require('express').Router();
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { pool } = require('../db');
const {
  issueSession,
  rotateRefresh,
  revokeRefresh,
  cookieOptions,
  REFRESH_DAYS
} = require('../services/auth-tokens');
const { requireAuth } = require('../middleware/auth');
const { issueCsrf } = require('../middleware/csrf');

const credSchema = z.object({
  email: z.string().email().max(254).transform((x) => x.toLowerCase().trim()),
  password: z.string().min(10).max(128)
});

function setAuthCookies(res, session) {
  if (process.env.AUTH_COOKIES !== 'true') return;
  res.cookie('access_token', session.accessToken, cookieOptions(15 * 60 * 1000));
  res.cookie('refresh_token', session.refreshToken, cookieOptions(REFRESH_DAYS * 86400000));
  issueCsrf(res);
}

function clearAuthCookies(res) {
  res.clearCookie('access_token', { path: '/' });
  res.clearCookie('refresh_token', { path: '/' });
  res.clearCookie('csrf_token', { path: '/' });
}

r.post('/login',(req,res)=>res.status(410).json({error:'Use /api/auth/login. This route does not support MFA and is retired.',code:'USE_MFA_LOGIN'}));

r.post('/refresh', async (req, res) => {
  const raw =
    (req.cookies && req.cookies.refresh_token) ||
    req.body?.refresh_token ||
    null;
  if (!raw) return res.status(401).json({ error: 'Refresh token required' });
  const result = await rotateRefresh(raw, req);
  if (result.error === 'reuse_detected') {
    clearAuthCookies(res);
    return res.status(401).json({ error: 'Refresh token reuse detected. Sign in again.' });
  }
  if (result.error) {
    clearAuthCookies(res);
    return res.status(401).json({ error: 'Invalid or expired refresh token' });
  }
  setAuthCookies(res, result);
  res.json({
    token: process.env.AUTH_COOKIES === 'true' ? undefined : result.accessToken,
    refresh_token: process.env.AUTH_COOKIES === 'true' ? undefined : result.refreshToken,
    user: {
      id: result.user.id,
      email: result.user.email,
      role: result.user.role,
      plan: result.user.plan
    }
  });
});

r.post('/logout', requireAuth, async (req, res) => {
  const raw = (req.cookies && req.cookies.refresh_token) || req.body?.refresh_token;
  await revokeRefresh(raw);
  if (req.sessionId) {
    await pool.query(
      `UPDATE user_sessions SET revoked_at=NOW() WHERE token_id=$1`,
      [req.sessionId]
    );
  }
  clearAuthCookies(res);
  res.json({ ok: true });
});

/** Owner records a key rotation event (procedure in OPERATIONS.md). */
r.post('/key-rotation-log', requireAuth, async (req, res) => {
  if (req.user.role !== 'owner') return res.status(403).json({ error: 'Owner only' });
  const key_name = String(req.body?.key_name || '').slice(0, 80);
  if (!key_name) return res.status(400).json({ error: 'key_name required' });
  await pool.query(
    `INSERT INTO key_rotation_events (key_name, rotated_by, note) VALUES ($1,$2,$3)`,
    [key_name, req.user.id, req.body?.note || null]
  );
  res.status(201).json({
    ok: true,
    message: 'Rotation event logged. Replace the secret in the host environment and restart. See docs/OPERATIONS.md.'
  });
});

module.exports = r;
