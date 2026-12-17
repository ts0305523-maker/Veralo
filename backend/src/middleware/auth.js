const jwt = require('jsonwebtoken');
const { pool } = require('../db');

function extractToken(req) {
  const header = req.headers.authorization || '';
  const cookieMode=process.env.AUTH_COOKIES==='true'||(process.env.NODE_ENV==='production'&&process.env.AUTH_COOKIES!=='false');
  if (header.startsWith('Bearer ') && (!cookieMode||process.env.ALLOW_BEARER_AUTH==='true')) return header.slice(7);
  if (req.cookies && req.cookies.access_token) return req.cookies.access_token;
  return null;
}

async function requireAuth(req, res, next) {
  const token = extractToken(req);
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET, { issuer: 'project-zero-x' });
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
  try {
    if (!payload.jti) {
      return res.status(401).json({ error: 'Session is no longer valid. Please sign in again.' });
    }
    const session = await pool.query(
      'SELECT id FROM user_sessions WHERE token_id=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>NOW()',
      [payload.jti, payload.sub]
    );
    if (!session.rows[0]) {
      return res.status(401).json({ error: 'Session expired or revoked. Please sign in again.' });
    }
    const q = await pool.query(
      `SELECT id,email,role,plan,country_code,language,email_verified,subscription_status,current_period_end,
        trial_ends_at,suspended_at,mfa_enabled,phone_verified_at,phone_hash,trial_extension_used FROM users WHERE id=$1`,
      [payload.sub]
    );
    if (!q.rows[0]) return res.status(401).json({ error: 'User not found' });
    if (q.rows[0].suspended_at) {
      return res.status(403).json({ error: 'Account suspended. Contact the administrator.' });
    }
    const trialExpiry = q.rows[0].trial_ends_at || q.rows[0].current_period_end;
    if (
      q.rows[0].subscription_status === 'trialing' &&
      trialExpiry &&
      new Date(trialExpiry) < new Date()
    ) {
      await pool.query(
        `UPDATE users SET plan='free',subscription_status='inactive',updated_at=NOW()
         WHERE id=$1 AND subscription_status='trialing'`,
        [payload.sub]
      );
      q.rows[0].plan = 'free';
      q.rows[0].subscription_status = 'inactive';
    }
    const reviewer=await pool.query('SELECT 1 FROM reviewer_profiles WHERE user_id=$1',[payload.sub]).catch(()=>({rowCount:0}));
    req.user = {...q.rows[0],is_reviewer:reviewer.rowCount>0};
    if(req.user.is_reviewer&&!['/api/reviewer','/api/auth','/api/session'].includes(req.baseUrl))return res.status(403).json({error:'Reviewer accounts cannot access customer workspaces or documents'});
    req.sessionId = payload.jti;
    await pool.query(
      "UPDATE user_sessions SET last_seen_at=NOW() WHERE token_id=$1 AND last_seen_at<NOW()-INTERVAL '5 minutes'",
      [payload.jti]
    );
    next();
  } catch (e) {
    next(e);
  }
}

function requireEmailVerified(req, res, next) {
  if (req.user?.role === 'owner') return next();
  if (process.env.REQUIRE_EMAIL_VERIFIED === 'false') return next();
  if (!req.user?.email_verified) {
    return res.status(403).json({
      error: 'Email verification required for this action',
      code: 'EMAIL_NOT_VERIFIED'
    });
  }
  next();
}

function requireOwner(req, res, next) {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'Owner access required' });
  next();
}

function requirePlan(allowed = ['solo', 'professional', 'accountant', 'accountant_plus', 'enterprise']) {
  return (req, res, next) => {
    if (req.user?.role === 'owner') return next();
    const now = Date.now();
    const trialExpiry = req.user?.trial_ends_at || req.user?.current_period_end;
    const trial =
      req.user?.subscription_status === 'trialing' &&
      trialExpiry &&
      new Date(trialExpiry).getTime() > now;
    const plan = req.user?.plan || 'free';
    const active =
      req.user?.subscription_status === 'active' &&
      allowed.includes(plan) &&
      (!req.user?.current_period_end || new Date(req.user.current_period_end).getTime() > now);
    if (!req.user || (!trial && !active && plan === 'free' && !allowed.includes('free'))) {
      return res.status(402).json({
        error: 'An active subscription or trial is required',
        plan
      });
    }
    next();
  };
}

module.exports = { requireAuth, requireOwner, requirePlan, requireEmailVerified, extractToken };
