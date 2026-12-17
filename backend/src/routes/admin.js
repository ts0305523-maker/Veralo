const r = require('express').Router();
const { requireAuth, requireOwner } = require('../middleware/auth');
const { pool } = require('../db');
const { setKey, listKeys } = require('../services/keys');
const { z } = require('zod');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const {sendMail,emailStatus}=require('../services/email');
const {randomToken,hashToken}=require('../security/crypto');

// One-time owner bootstrap. A transaction lock prevents concurrent first-owner creation.
r.post('/bootstrap', async (req, res) => {
  const secret = process.env.OWNER_BOOTSTRAP_SECRET;
  if (!secret || req.body?.secret !== secret) return res.status(403).json({ error: 'Forbidden' });
  const p = z.object({ email: z.string().email().max(254), password: z.string().min(12).max(128), country_code: z.string().length(2).regex(/^[A-Za-z]{2}$/).transform(x=>x.toUpperCase()).optional() }).safeParse(req.body || {});
  const ownerCountry = p.success ? (p.data.country_code || String(process.env.OWNER_COUNTRY_CODE || '').toUpperCase()) : '';
  if (!p.success || !/^[A-Z]{2}$/.test(ownerCountry)) return res.status(400).json({ error: 'Valid email, password (minimum 12 characters) and owner country_code are required' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('project-zero-x-owner-bootstrap'))");
    const existing = await client.query("SELECT id FROM users WHERE role='owner' LIMIT 1");
    if (existing.rows[0]) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Owner already exists' }); }
    const hash = await bcrypt.hash(p.data.password, 12);
    const q = await client.query(
      `INSERT INTO users(email,password_hash,role,plan,email_verified,country_code)
       VALUES($1,$2,'owner','enterprise',TRUE,$3) RETURNING id,email,role,plan,country_code`,
      [p.data.email.toLowerCase().trim(), hash, ownerCountry]
    );
    const jti=crypto.randomUUID(), expiresAt=new Date(Date.now()+7*86400000);
    await client.query('INSERT INTO user_sessions(user_id,token_id,expires_at) VALUES($1,$2,$3)',[q.rows[0].id,jti,expiresAt]);
    await client.query('COMMIT');
    const token = jwt.sign({ sub:q.rows[0].id,jti },process.env.JWT_SECRET,{expiresIn:'7d',issuer:'project-zero-x'});
    res.status(201).json({ token, user: q.rows[0], message: 'Owner created. Remove OWNER_BOOTSTRAP_SECRET from environment immediately.' });
  } catch (e) {
    await client.query('ROLLBACK');
    if (e.code === '23505') return res.status(409).json({ error: 'Account already exists' });
    throw e;
  } finally { client.release(); }
});

r.use(requireAuth, requireOwner);

r.get('/instances', async (req, res) => {
  const targets = [
    { name: 'primary', url: process.env.PRIMARY_URL },
    { name: 'backup', url: process.env.BACKUP_URL }
  ];
  const instances = await Promise.all(targets.map(async (target) => {
    if (!target.url) return { name: target.name, status: 'not_configured' };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(new URL('/ready', target.url), {
        signal: controller.signal,
        headers: {
          ...(process.env.EDGE_SHARED_SECRET
            ? { 'X-Edge-Secret': process.env.EDGE_SHARED_SECRET }
            : {}),
          ...(target.name === 'backup' && process.env.DAYTONA_PREVIEW_TOKEN
            ? { 'x-daytona-preview-token': process.env.DAYTONA_PREVIEW_TOKEN }
            : {})
        }
      });
      const body = await response.json().catch(() => ({}));
      return { name: target.name, http_status: response.status, ...body };
    } catch {
      return { name: target.name, status: 'unreachable' };
    } finally {
      clearTimeout(timeout);
    }
  }));
  res.json({ instances, versions_differ: Boolean(
    instances[0]?.version && instances[1]?.version &&
    instances[0].version !== instances[1].version
  ) });
});


r.get('/stats', async (req, res) => {
  const [users, plans, usage, docs] = await Promise.all([
    pool.query('SELECT COUNT(*)::int AS total FROM users'),
    pool.query(`SELECT plan, COUNT(*)::int AS c FROM users GROUP BY plan`),
    pool.query(`SELECT COUNT(*)::int AS requests, COUNT(*) FILTER (WHERE success)::int AS successful FROM usage_events WHERE created_at > NOW() - INTERVAL '30 days'`),
    pool.query(`SELECT COUNT(*)::int AS total FROM documents`)
  ]);
  res.json({
    users: users.rows[0].total,
    plans: Object.fromEntries(plans.rows.map(r => [r.plan, r.c])),
    usage_30d: usage.rows[0],
    documents: docs.rows[0].total
  });
});

r.get('/keys', async (req, res) => {
  res.json({ keys: await listKeys() });
});

r.post('/keys', async (req, res) => {
  const p = z.object({
    provider: z.enum(['google','groq','openrouter','mistral','cloudflare','openai']),
    slot: z.coerce.number().int().min(1).max(3),
    key: z.string().min(8).max(500)
  }).safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Valid provider, slot 1–3 and API key required' });
  await setKey(p.data.provider, p.data.slot, p.data.key.trim());
  res.json({ ok: true });
});


r.get('/users',async(req,res)=>{
 const q=await pool.query(`SELECT id,email,role,plan,subscription_status,email_verified,country_code,created_at,suspended_at
 FROM users ORDER BY created_at DESC LIMIT 500`);
 res.json({users:q.rows});
});
r.patch('/users/:id',async(req,res)=>{
 const p=z.object({suspended:z.boolean().optional(),reason:z.string().max(500).optional(),plan:z.string().min(1).max(40).optional()}).refine(v=>Object.keys(v).length>0).safeParse(req.body||{});
 if(!p.success)return res.status(400).json({error:'Invalid account update'});
 if(p.data.plan){const valid=await pool.query('SELECT 1 FROM plans WHERE id=$1 AND active=TRUE',[p.data.plan]);if(!valid.rowCount)return res.status(400).json({error:'Plan id is not present in the active plans table'});}
 if(req.params.id===req.user.id)return res.status(400).json({error:'You cannot suspend or downgrade your own owner account.'});
 const q=await pool.query(`UPDATE users SET suspended_at=CASE WHEN $1 THEN NOW() WHEN $1=FALSE THEN NULL ELSE suspended_at END,
 suspension_reason=CASE WHEN $1 THEN $2 WHEN $1=FALSE THEN NULL ELSE suspension_reason END,
 plan=COALESCE($3,plan),subscription_status=CASE WHEN $3 IS NULL THEN subscription_status WHEN $3='free' THEN 'inactive' ELSE 'active' END,updated_at=NOW() WHERE id=$4 AND role<>'owner'
 RETURNING id,email,plan,subscription_status,suspended_at,suspension_reason`,
 [p.data.suspended===undefined?null:p.data.suspended,p.data.reason||null,p.data.plan||null,req.params.id]);
 if(!q.rows[0])return res.status(404).json({error:'Non-owner account not found'});
 if(p.data.suspended===true)await pool.query('UPDATE user_sessions SET revoked_at=NOW() WHERE user_id=$1 AND revoked_at IS NULL',[req.params.id]);
 await pool.query(`INSERT INTO audit_events(user_id,event_type,entity_type,entity_id,metadata) VALUES($1,'admin_user_updated','user',$2,$3)`,[req.user.id,req.params.id,JSON.stringify({suspended:p.data.suspended,plan:p.data.plan})]);
 res.json({user:q.rows[0]});
});

r.get('/country-pack-versions',async(req,res)=>{
 const q=await pool.query('SELECT * FROM country_pack_versions ORDER BY created_at DESC LIMIT 300');
 res.json({versions:q.rows});
});
r.post('/country-pack-versions',async(req,res)=>{
 const p=z.object({country_code:z.string().length(2).transform(v=>v.toUpperCase()),version:z.string().min(1).max(40),source_url:z.string().url().max(1000),effective_from:z.string().date().optional(),rules:z.record(z.any()).default({})}).safeParse(req.body||{});
 if(!p.success)return res.status(400).json({error:'Provide a country code, version, official source URL and optional effective date/rules.'});
 const q=await pool.query(`INSERT INTO country_pack_versions(country_code,version,status,source_url,effective_from,rules)
 VALUES($1,$2,'draft',$3,$4,$5) RETURNING *`,[p.data.country_code,p.data.version,p.data.source_url,p.data.effective_from||null,JSON.stringify(p.data.rules)]);
 await pool.query(`INSERT INTO audit_events(user_id,event_type,entity_type,entity_id,metadata) VALUES($1,'country_pack_draft_created','country_pack_version',$2,$3)`,[req.user.id,q.rows[0].id,JSON.stringify({country_code:p.data.country_code,version:p.data.version})]);
 res.status(201).json({version:q.rows[0],message:'Saved as draft only. It is not active and cannot be used for invoice validation until independently reviewed and activated.'});
});
r.patch('/country-pack-versions/:id/review',async(req,res)=>{
 const p=z.object({decision:z.enum(['review_required','rejected']),notes:z.string().max(1000).optional()}).safeParse(req.body||{});
 if(!p.success)return res.status(400).json({error:'Only review_required or rejected decisions are accepted here.'});
 const q=await pool.query(`UPDATE country_pack_versions SET status=$1,reviewed_by=$2,reviewed_at=NOW(),rules=rules||$3::jsonb WHERE id=$4 RETURNING *`,[p.data.decision,req.user.email,JSON.stringify(p.data.notes?{review_notes:p.data.notes}:{}),req.params.id]);
 if(!q.rows[0])return res.status(404).json({error:'Country pack version not found'});
 await pool.query(`INSERT INTO audit_events(user_id,event_type,entity_type,entity_id,metadata) VALUES($1,'country_pack_reviewed','country_pack_version',$2,$3)`,[req.user.id,q.rows[0].id,JSON.stringify({decision:p.data.decision})]);
 res.json({version:q.rows[0],message:'Review status saved. This endpoint never activates a tax pack.'});
});
module.exports = r;


// Country research, gates, kill switch and immutable rollback controls.
r.post('/packs/:code/research',async(req,res)=>{
 const p=z.object({urls:z.array(z.string().url().max(1000)).max(20).default([])}).safeParse(req.body||{});if(!p.success)return res.status(400).json({error:'Invalid research URL list'});
 try{const {runResearch}=require('../research/runner');const result=await runResearch({countryCode:req.params.code,urls:p.data.urls,user:req.user});res.status(202).json(result);}catch(e){res.status(422).json({error:e.message,tier_unchanged:1});}
});
r.get('/countries',async(req,res)=>{
 const q=await pool.query(`SELECT cp.code,cp.name,cp.assurance_tier,cp.pack_status,cp.current_version_id,cp.tier_changed_at,
 (SELECT MAX(retrieved_at) FROM pack_sources ps WHERE ps.country_code=cp.code) AS last_source_check,
 (SELECT COUNT(*)::int FROM pack_change_events ce WHERE ce.country_code=cp.code AND ce.status='pending') AS pending_changes,
 (SELECT COUNT(*)::int FROM rule_reports rr WHERE rr.country_code=cp.code AND rr.status IN ('open','flagged')) AS reports
 FROM country_packs cp WHERE cp.active=TRUE ORDER BY cp.name`);res.json({countries:q.rows});
});
r.post('/packs/:code/suspend',async(req,res)=>{const code=req.params.code.toUpperCase();const reason=String(req.body?.reason||'Owner safety suspension').slice(0,1000);const q=await pool.query(`UPDATE country_packs SET assurance_tier=1,pack_status='suspended',tier_reason=$2,tier_changed_at=NOW() WHERE code=$1 RETURNING code,assurance_tier,pack_status`,[code,reason]);if(!q.rowCount)return res.status(404).json({error:'Country not found'});await pool.query(`INSERT INTO audit_events(actor_user_id,action,entity_type,entity_id,evidence) VALUES($1,'country_pack_suspended','country_pack',$2,$3)`,[req.user.id,code,JSON.stringify({reason})]);res.json({pack:q.rows[0]});});
r.post('/packs/:code/rules/:ruleId/disable',async(req,res)=>{const code=req.params.code.toUpperCase(),rule=req.params.ruleId;const reason=String(req.body?.reason||'Owner disabled rule').slice(0,1000);await pool.query(`INSERT INTO pack_rule_states(country_code,rule_id,disabled,disabled_reason,updated_by) VALUES($1,$2,TRUE,$3,$4) ON CONFLICT(country_code,rule_id) DO UPDATE SET disabled=TRUE,disabled_reason=EXCLUDED.disabled_reason,updated_by=EXCLUDED.updated_by,updated_at=NOW()`,[code,rule,reason,req.user.id]);await pool.query(`INSERT INTO audit_events(actor_user_id,action,entity_type,entity_id,evidence) VALUES($1,'country_rule_disabled','country_rule',$2,$3)`,[req.user.id,`${code}:${rule}`,JSON.stringify({reason})]);res.json({disabled:true,rule_id:rule});});
r.post('/packs/:code/rollback',async(req,res)=>{const code=req.params.code.toUpperCase();const current=await pool.query('SELECT current_version_id FROM country_packs WHERE code=$1 FOR UPDATE',[code]);if(!current.rowCount)return res.status(404).json({error:'Country not found'});const prev=await pool.query(`SELECT id,version_label,gates_result FROM country_pack_versions WHERE country_code=$1 AND id<>$2 ORDER BY created_at DESC LIMIT 1`,[code,current.rows[0].current_version_id]);if(!prev.rowCount)return res.status(409).json({error:'No previous immutable version exists'});const passed=prev.rows[0].gates_result?.passed===true;await pool.query('UPDATE country_pack_versions SET active=FALSE WHERE country_code=$1',[code]);await pool.query('UPDATE country_pack_versions SET active=TRUE WHERE id=$1',[prev.rows[0].id]);const tier=passed?2:1;await pool.query(`UPDATE country_packs SET current_version_id=$2,assurance_tier=$3,pack_status=$4,tier_changed_at=NOW(),tier_reason='Owner rolled back to previous immutable version' WHERE code=$1`,[code,prev.rows[0].id,tier,tier===2?'tier_2_active':'tier_1_active']);await pool.query(`INSERT INTO audit_events(actor_user_id,action,entity_type,entity_id,evidence) VALUES($1,'country_pack_rollback','country_pack',$2,$3)`,[req.user.id,code,JSON.stringify({version_id:prev.rows[0].id,tier})]);res.json({country_code:code,version_id:prev.rows[0].id,assurance_tier:tier});});
r.get('/queues',async(req,res)=>{const [counts,oldest,failed]=await Promise.all([pool.query('SELECT status,COUNT(*)::int AS count FROM processing_jobs GROUP BY status'),pool.query("SELECT MIN(created_at) AS oldest_queued FROM processing_jobs WHERE status='queued'"),pool.query("SELECT id,job_type,attempts,error_message,created_at FROM processing_jobs WHERE status IN ('failed','dead') ORDER BY created_at DESC LIMIT 50")]);res.json({counts:counts.rows,oldest_queued:oldest.rows[0]?.oldest_queued||null,failed:failed.rows});});
r.post('/queues/:id/retry',async(req,res)=>{const q=await pool.query("UPDATE processing_jobs SET status='queued',attempts=0,error_message=NULL,dead_at=NULL,run_after=NOW(),updated_at=NOW() WHERE id=$1 AND status IN ('failed','dead') RETURNING id",[req.params.id]);if(!q.rowCount)return res.status(404).json({error:'Failed job not found'});res.json({queued:true,id:q.rows[0].id});});
r.post('/trusted-sources/:id/approve',async(req,res)=>{const q=await pool.query("UPDATE trusted_source_registry SET license_status='approved',owner_approved_at=NOW() WHERE id=$1 RETURNING id,provider_name,docs_url,trust_level",[req.params.id]);if(!q.rowCount)return res.status(404).json({error:'Source proposal not found'});await pool.query(`INSERT INTO audit_events(actor_user_id,action,entity_type,entity_id,evidence) VALUES($1,'trusted_source_approved','trusted_source',$2,$3)`,[req.user.id,req.params.id,JSON.stringify(q.rows[0])]);res.json({source:q.rows[0]});});

r.post('/packs/:code/versions/:id/gates',async(req,res)=>{const code=req.params.code.toUpperCase();const v=await pool.query('SELECT id,country_code,rules FROM country_pack_versions WHERE id=$1 AND country_code=$2',[req.params.id,code]);if(!v.rowCount)return res.status(404).json({error:'Pack version not found'});const {runGates}=require('../research/gates');const result=await runGates(v.rows[0].id,code,v.rows[0].rules?.rules||[]);if(result.passed){const {promoteTier2}=require('../research/promote');await promoteTier2(v.rows[0].id,req.user.id,result);}res.json({gates:result,promoted:result.passed,assurance_tier:result.passed?2:1});});

r.post('/reviewers/invite',async(req,res)=>{const p=z.object({email:z.string().email().max(254),country_codes:z.array(z.string().length(2).transform(x=>x.toUpperCase())).min(1).max(67)}).safeParse(req.body||{});if(!p.success)return res.status(400).json({error:'Email and country scopes required'});const email=p.data.email.toLowerCase();const packs=await pool.query('SELECT code FROM country_packs WHERE code=ANY($1::text[]) AND active=TRUE',[p.data.country_codes]);if(packs.rowCount!==new Set(p.data.country_codes).size)return res.status(400).json({error:'One or more country scopes are unsupported'});const raw=randomToken();const q=await pool.query(`INSERT INTO reviewer_invites(email,token_hash,country_codes,expires_at,created_by) VALUES($1,$2,$3,NOW()+INTERVAL '7 days',$4) RETURNING id,expires_at`,[email,hashToken(raw),p.data.country_codes,req.user.id]);const base=(process.env.FRONTEND_BASE_URL||process.env.FRONTEND_ORIGIN||'').replace(/\/$/,'');const link=`${base}/reviewer-accept.html?token=${encodeURIComponent(raw)}`;let sent=false;if(emailStatus().configured){try{await sendMail({to:email,subject:`VERALO country reviewer invitation`,text:`You have been invited to review country packs: ${p.data.country_codes.join(', ')}. Accept: ${link}`,html:`<p>You have been invited to review country packs: ${p.data.country_codes.join(', ')}.</p><p><a href="${link}">Accept invitation</a></p>`});sent=true;}catch(e){sent=false;}}await pool.query(`INSERT INTO audit_events(actor_user_id,action,entity_type,entity_id,evidence) VALUES($1,'reviewer_invited','reviewer_invite',$2,$3)`,[req.user.id,q.rows[0].id,JSON.stringify({email,country_codes:p.data.country_codes})]);res.status(201).json({invite:q.rows[0],email_sent:sent,...(!sent?{accept_url:link}:{})});});

r.get('/ai/capacity',async(req,res)=>{const [usage,alerts]=await Promise.all([pool.query(`SELECT provider,COUNT(*)::int AS requests,SUM(tokens_in)::bigint AS tokens_in,SUM(tokens_out)::bigint AS tokens_out FROM provider_requests WHERE created_at>=date_trunc('month',NOW()) GROUP BY provider ORDER BY provider`),pool.query('SELECT provider,threshold,period_ym,sent_at FROM ai_capacity_alerts ORDER BY sent_at DESC LIMIT 50')]);res.json({monthly_limit:Number(process.env.AI_PROVIDER_MONTHLY_LIMIT||60000),usage:usage.rows,alerts:alerts.rows});});
r.get('/billing/overview',async(req,res)=>{const [events,subs]=await Promise.all([pool.query("SELECT event_type,COUNT(*)::int AS count FROM billing_events WHERE created_at>=NOW()-INTERVAL '30 days' GROUP BY event_type"),pool.query(`SELECT subscription_status,COUNT(*)::int AS count FROM users GROUP BY subscription_status`)]);res.json({events:events.rows,subscriptions:subs.rows});});
r.post('/billing/refund',async(req,res)=>{if(req.user.role!=='owner')return res.status(403).json({error:'Owner only'});const p=z.object({payment_intent_id:z.string().min(5),amount:z.number().int().positive().optional()}).safeParse(req.body||{});if(!p.success)return res.status(400).json({error:'Invalid refund request'});const payments=require('../services/payments/provider');const refund=await payments.refund(p.data.payment_intent_id,p.data.amount);await pool.query(`INSERT INTO audit_events(actor_user_id,action,entity_type,entity_id,evidence) VALUES($1,'refund_initiated','stripe_refund',$2,$3)`,[req.user.id,refund.id,JSON.stringify({payment_intent_id:p.data.payment_intent_id,amount:refund.amount})]);res.json({refund_id:refund.id,status:refund.status});});
