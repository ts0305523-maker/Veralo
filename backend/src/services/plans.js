/**
 * Plan limits and usage counters — single source of truth (spec 9.8).
 * Server-side enforcement only; frontend text is never the authority.
 */
const { pool } = require('../db');

const LEGACY_PLAN_MAP = {
};

function normalizePlan(plan) {
  if (!plan) return 'free';
  return LEGACY_PLAN_MAP[plan] || plan;
}

function currentPeriodYm(date = new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

async function getPlanForUser(userId, fallbackPlan = 'free') {
  const q = await pool.query(
    `SELECT o.plan_id
     FROM organisation_members m
     JOIN organisations o ON o.id=m.organisation_id
     WHERE m.user_id=$1
     ORDER BY CASE WHEN m.role='owner' THEN 0 ELSE 1 END, o.created_at ASC
     LIMIT 1`,
    [userId]
  );
  return normalizePlan(q.rows[0]?.plan_id || fallbackPlan);
}

async function getAllowedProviders(planId) {
  const id = normalizePlan(planId);
  const q = await pool.query(
    'SELECT provider FROM plan_connector_providers WHERE plan_id=$1 ORDER BY provider',
    [id]
  );
  return q.rows.map((row) => row.provider);
}

async function requiredPlanFor(provider) {
  const q = await pool.query(
    `SELECT p.id FROM plans p
     JOIN plan_connector_providers pp ON pp.plan_id=p.id
     WHERE pp.provider=$1 AND p.active=TRUE
     ORDER BY p.sort_order ASC LIMIT 1`,
    [provider]
  );
  return q.rows[0]?.id || null;
}

async function getPlanLimits(planId) {
  const id = normalizePlan(planId);
  const q = await pool.query(
    'SELECT limit_key, limit_value FROM plan_limits WHERE plan_id = $1',
    [id]
  );
  const limits = {};
  for (const row of q.rows) limits[row.limit_key] = Number(row.limit_value);
  return limits;
}

async function getUsage(orgUserId, periodYm = currentPeriodYm()) {
  const q = await pool.query(
    'SELECT counter_key, counter_value FROM usage_counters WHERE org_user_id = $1 AND period_ym = $2',
    [orgUserId, periodYm]
  );
  const usage = {};
  for (const row of q.rows) usage[row.counter_key] = Number(row.counter_value);
  return usage;
}

async function incrementUsage(orgUserId, counterKey, by = 1, periodYm = currentPeriodYm()) {
  await pool.query(
    `INSERT INTO usage_counters (org_user_id, period_ym, counter_key, counter_value)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (org_user_id, period_ym, counter_key)
     DO UPDATE SET counter_value = usage_counters.counter_value + $4, updated_at = NOW()`,
    [orgUserId, periodYm, counterKey, by]
  );
}

/**
 * Check whether a counter is under limit.
 * Returns { ok, used, limit, remaining, code }.
 * limit === -1 means custom for that dimension (enterprise).
 */
async function checkQuota(orgUserId, planId, counterKey) {
  const limits = await getPlanLimits(planId);
  const meter = String(counterKey).replace(/_per_month$/, '');
  const limit = limits[counterKey] ?? limits[`${meter}_per_month`] ?? limits[meter];
  if (limit === undefined) {
    return { ok: true, used: 0, limit: null, remaining: null, code: null };
  }
  if (limit < 0) {
    return { ok: true, used: 0, limit: -1, remaining: -1, code: null };
  }
  const usage = await getUsage(orgUserId);
  const used = usage[meter] ?? usage[counterKey] ?? 0;
  if (used >= limit) {
    return {
      ok: false,
      used,
      limit,
      remaining: 0,
      code: 'QUOTA_EXCEEDED',
      message: `Plan limit reached for ${counterKey} (${used}/${limit}). Upgrade or wait for the next billing period.`
    };
  }
  return { ok: true, used, limit, remaining: limit - used, code: null };
}

/** Atomically consume a monthly meter. Limit key is <meter>_per_month; -1 is custom. */
async function consume(orgUserId, planId, meter, amount = 1, periodYm = currentPeriodYm()) {
  const safeMeter = String(meter).replace(/_per_month$/, '');
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Invalid quota amount');
  const subscription=await pool.query("SELECT plan,subscription_status,trial_ends_at FROM users WHERE id=$1",[orgUserId]).catch(()=>({rows:[]}));
  const effectivePlan=subscription.rows[0]?.plan||planId;
  const limits = await getPlanLimits(effectivePlan);
  let limit = limits[`${safeMeter}_per_month`] ?? limits[safeMeter];
  const configuredOverage = Number(limits.overage_cap ?? 0);
  const overageCap = Number.isFinite(configuredOverage) ? configuredOverage : 0;
  if(subscription.rows[0]?.subscription_status==='trialing'&&subscription.rows[0]?.trial_ends_at&&new Date(subscription.rows[0].trial_ends_at)>new Date()){if(safeMeter==='ai_messages')limit=50;if(safeMeter==='documents')limit=30;}
  if (limit === undefined || limit < 0) {
    await incrementUsage(orgUserId, safeMeter, amount, periodYm);
    return { ok: true, used: (await getUsage(orgUserId, periodYm))[safeMeter] || 0, limit: limit ?? null };
  }
  const effectiveLimit = limit + Math.max(0, overageCap);
  const q = await pool.query(`INSERT INTO usage_counters(org_user_id,period_ym,counter_key,counter_value)
    SELECT $1,$2,$3,$4 WHERE $4 <= $5
    ON CONFLICT(org_user_id,period_ym,counter_key) DO UPDATE
      SET counter_value=usage_counters.counter_value+EXCLUDED.counter_value,updated_at=NOW()
      WHERE usage_counters.counter_value+EXCLUDED.counter_value <= $5
    RETURNING counter_value`, [orgUserId,periodYm,safeMeter,amount,effectiveLimit]);
  if (!q.rowCount) {
    const usage = await getUsage(orgUserId, periodYm);
    return { ok:false, used:usage[safeMeter]||0, limit, overage_cap:overageCap, code:'QUOTA_EXCEEDED', meter:safeMeter };
  }
  const used=Number(q.rows[0].counter_value);if(limit>0&&used/limit>=0.8){const alert=await pool.query('INSERT INTO quota_alerts(user_id,period_ym,meter,threshold) VALUES($1,$2,$3,80) ON CONFLICT DO NOTHING RETURNING id',[orgUserId,periodYm,safeMeter]).catch(()=>({rowCount:0}));if(alert.rowCount)await pool.query(`INSERT INTO audit_events(actor_user_id,action,entity_type,entity_id,evidence) VALUES($1,'quota_warning','quota',$2,$3)`,[orgUserId,safeMeter,JSON.stringify({used,limit,threshold:80})]).catch(()=>{});}
  return { ok:true, used, limit, overage_used:Math.max(0,used-limit), overage_cap:overageCap };
}

async function listPublicPlans() {
  const plans = await pool.query(
    `SELECT id, name, description, sort_order FROM plans WHERE is_public = TRUE AND active = TRUE ORDER BY sort_order`
  );
  const limits = await pool.query('SELECT plan_id, limit_key, limit_value FROM plan_limits');
  const providerRows = await pool.query(
    'SELECT plan_id, provider FROM plan_connector_providers ORDER BY provider'
  );
  const prices = await pool.query(
    `SELECT plan_id, interval, currency, amount_cents, pricing_group, stripe_price_id
     FROM plan_prices WHERE active = TRUE`
  );
  const byPlan = {};
  for (const p of plans.rows) {
    byPlan[p.id] = { ...p, limits: {}, prices: [] };
  }
  for (const l of limits.rows) {
    if (byPlan[l.plan_id]) byPlan[l.plan_id].limits[l.limit_key] = Number(l.limit_value);
  }
  for (const p of Object.values(byPlan)) {
    p.connector_providers = providerRows.rows
      .filter((row) => row.plan_id === p.id)
      .map((row) => row.provider);
    p.connection_limit = p.limits.connectors ?? 0;
  }
  for (const pr of prices.rows) {
    if (byPlan[pr.plan_id]) byPlan[pr.plan_id].prices.push(pr);
  }
  return Object.values(byPlan);
}

async function isFeatureEnabled(key) {
  if(key==='GOV_EINVOICING_ENABLED')return false; // v4.0 scope lock: no government submission or government-format output.
  const q = await pool.query('SELECT enabled FROM feature_flags WHERE key = $1', [key]);
  if (!q.rows[0]) {
    // Env fallback for GOV_EINVOICING_ENABLED
    if (key === 'GOV_EINVOICING_ENABLED') {
      return process.env.GOV_EINVOICING_ENABLED === 'true';
    }
    return false;
  }
  return !!q.rows[0].enabled;
}

module.exports = {
  normalizePlan,
  currentPeriodYm,
  getPlanLimits,
  getAllowedProviders,
  getPlanForUser,
  requiredPlanFor,
  getUsage,
  incrementUsage,
  checkQuota,
  consume,
  listPublicPlans,
  isFeatureEnabled
};
