/**
 * Public plans + usage endpoints (spec 9.8).
 */
const r = require('express').Router();
const { requireAuth } = require('../middleware/auth');
const {
  listPublicPlans,
  getPlanLimits,
  getUsage,
  normalizePlan,
  isFeatureEnabled
} = require('../services/plans');

r.get('/', async (req, res) => {
  const plans = await listPublicPlans();
  const gov = await isFeatureEnabled('GOV_EINVOICING_ENABLED');
  res.json({
    plans,
    notes: {
      gov_einvoicing:
        gov
          ? 'Government e-invoicing add-on available where operational.'
          : 'Government e-invoicing is not available yet. Coming in the next update. No purchase button is shown.',
      trial_days: Number(process.env.TRIAL_DAYS || 3),
      disclaimer:
        'VERALO is a validation and preparation aid, not tax, legal or accounting advice. Check requirements with a qualified professional.'
    }
  });
});

r.get('/pricing',async(req,res)=>{const code=String(req.query.country_code||'').toUpperCase();if(!/^[A-Z]{2}$/.test(code))return res.status(400).json({error:'country_code is required'});let groups={};try{groups=JSON.parse(process.env.PRICING_GROUPS_JSON||'{}');}catch{}const group=groups[code];if(!['A','B','C'].includes(group))return res.status(422).json({error:'Regional pricing group is not configured for this billing country'});const c=await require('../db').pool.query('SELECT currency_default FROM country_packs WHERE code=$1',[code]);if(!c.rows[0])return res.status(404).json({error:'Country not found'});const currency=String(c.rows[0].currency_default||'USD').toUpperCase();const plans=await listPublicPlans();res.json({country_code:code,pricing_group:group,currency,plans:plans.map(p=>({...p,prices:(p.prices||[]).filter(x=>x.pricing_group===group&&x.currency===currency)}))});});

r.get('/me', requireAuth, async (req, res) => {
  const plan = normalizePlan(req.user.plan);
  const [limits, usage] = await Promise.all([getPlanLimits(plan), getUsage(req.user.id)]);
  res.json({
    plan,
    limits,
    usage,
    trial_ends_at: req.user.trial_ends_at || null
  });
});

module.exports = r;
