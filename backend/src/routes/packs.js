/**
 * Country packs API — v4.0
 * Exposes assurance tiers, status, and honest labels.
 * An LLM never sets or changes a tier.
 */
'use strict';

const r = require('express').Router();
const { pool } = require('../db');
const { validateInvoice } = require('../services/validation-engine');
const { requireAuth, requireEmailVerified } = require('../middleware/auth');
const rateLimit = require('express-rate-limit');
r.use(rateLimit({windowMs:60*1000,limit:30,standardHeaders:'draft-7',legacyHeaders:false}));

const TIER_LABELS = {
  1: 'Basic checks',
  2: 'Source-verified',
  3: 'Expert-reviewed'
};

function mapPack(row) {
  if (!row) return null;
  return {
    code: row.code,
    name: row.name,
    currency: row.currency_default || row.currency,
    languages: row.languages || [row.language_default || 'en'],
    language_default: row.language_default,
    tax_system: row.tax_system,
    regional_group: row.regional_group,
    assurance_tier: Number(row.assurance_tier || 1),
    assurance_label: TIER_LABELS[Number(row.assurance_tier || 1)] || 'Basic checks',
    pack_status: row.pack_status || 'tier_1_active',
    has_level2: !!row.has_level2,
    e_invoice_system: row.e_invoice_system,
    mandatory_from: row.mandatory_from,
    active: row.active !== false,
    tier_changed_at: row.tier_changed_at,
    tier_reason: row.tier_reason
  };
}

// List all active packs (67 jurisdictions after migration)
r.get('/', async (req, res) => {
  try {
    const q = await pool.query(
      `SELECT code, name, currency, currency_default, language_default, languages,
              tax_system, regional_group, assurance_tier, pack_status, has_level2,
              e_invoice_system, mandatory_from, active, tier_changed_at, tier_reason
       FROM country_packs
       WHERE active = TRUE
       ORDER BY name`
    );
    res.json({
      packs: q.rows.map(mapPack),
      count: q.rows.length,
      disclaimer: 'Assurance tiers describe platform verification depth, not legal certification.'
    });
  } catch (err) {
    console.error('packs list', err.message);
    res.status(500).json({ error: 'Failed to load country packs' });
  }
});

// Public country status (transparency page)
r.get('/status/public', async (req, res) => {
  try {
    const q = await pool.query(
      `SELECT cp.code,cp.name,cp.assurance_tier,cp.pack_status,cp.tier_changed_at,cp.currency_default,cp.regional_group,(SELECT MAX(ps.retrieved_at) FROM pack_sources ps WHERE ps.country_code=cp.code AND ps.status='active') AS last_verified FROM country_packs cp WHERE cp.active=TRUE ORDER BY cp.name`
    );
    res.json({
      jurisdictions: q.rows.map(row => ({
        code: row.code,
        name: row.name,
        assurance_tier: Number(row.assurance_tier || 1),
        assurance_label: TIER_LABELS[Number(row.assurance_tier || 1)],
        pack_status: row.pack_status,
        last_tier_change: row.tier_changed_at,
        last_verified: row.last_verified,
        currency: row.currency_default,
        regional_group: row.regional_group
      })),
      note: 'Tiers reflect automated source verification or human expert review. They are not authority certifications.'
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load status' });
  }
});

r.get('/:code', async (req, res) => {
  try {
    const code = req.params.code.toUpperCase();
    const q = await pool.query('SELECT * FROM country_packs WHERE code = $1', [code]);
    if (!q.rows[0]) return res.status(404).json({ error: 'Country pack not found' });

    const sources = await pool.query(
      `SELECT id, url, authority_name, source_type, language, publication_date,
              effective_date, retrieved_at, trust_level, status
       FROM pack_sources WHERE country_code = $1 AND status = 'active'
       ORDER BY trust_level DESC, retrieved_at DESC`,
      [code]
    );

    res.json({
      pack: mapPack(q.rows[0]),
      sources: sources.rows,
      rules_note: Number(q.rows[0].assurance_tier) === 1
        ? 'Basic checks only. Country-specific rules not yet verified against official sources.'
        : 'Rules present with citations. See assurance tier for review depth.'
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load pack' });
  }
});

// Deterministic validation endpoint
r.post('/:code/validate', requireAuth, requireEmailVerified, async (req, res) => {
  try {
    const code = req.params.code.toUpperCase();
    const extracted = req.body.extracted || req.body;
    if(req.body.workspace_id){const w=await pool.query('SELECT 1 FROM workspaces WHERE id=$1 AND owner_user_id=$2',[req.body.workspace_id,req.user.id]);if(!w.rowCount)return res.status(404).json({error:'Workspace not found'});}
    if(req.body.document_id){const d=await pool.query('SELECT 1 FROM documents WHERE id=$1 AND user_id=$2',[req.body.document_id,req.user.id]);if(!d.rowCount)return res.status(404).json({error:'Document not found'});}
    const result = await validateInvoice(extracted, {
      countryCode: code,
      workspaceId: req.body.workspace_id,
      documentId: req.body.document_id,
      invoiceDate: extracted.invoice_date
    });
    res.json(result);
  } catch (err) {
    console.error('validate', err.message);
    res.status(500).json({ error: 'Validation failed' });
  }
});

// User report of wrong result (signal only — does not auto-approve anything)
r.post('/reports', requireAuth, requireEmailVerified, async (req, res) => {
  try {
    const { workspace_id, document_id, country_code, rule_id, comment } = req.body || {};
    if (!workspace_id || !rule_id || !/^[A-Z]{2}$/.test(String(country_code||'').toUpperCase())) return res.status(400).json({ error: 'workspace_id, country_code and rule_id required' });
    const ws=await pool.query('SELECT id FROM workspaces WHERE id=$1 AND owner_user_id=$2',[workspace_id,req.user.id]);if(!ws.rowCount)return res.status(404).json({error:'Workspace not found'});
    if(document_id){const d=await pool.query('SELECT id FROM documents WHERE id=$1 AND workspace_id=$2 AND user_id=$3',[document_id,workspace_id,req.user.id]);if(!d.rowCount)return res.status(404).json({error:'Document not found'});}
    const code=String(country_code).toUpperCase();
    const ins=await pool.query(`INSERT INTO rule_reports(workspace_id,reporting_workspace_id,document_id,country_code,rule_id,comment,created_by)
      VALUES($1,$1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id`,[workspace_id,document_id||null,code,rule_id,String(comment||'').slice(0,2000)||null,req.user.id]);
    if(!ins.rowCount)return res.status(409).json({error:'This workspace has already reported this rule for this document.'});
    const threshold=Number(process.env.RULE_REPORT_THRESHOLD||3),days=Number(process.env.RULE_REPORT_WINDOW_DAYS||30);
    const count=await pool.query(`SELECT COUNT(DISTINCT reporting_workspace_id)::int AS n FROM rule_reports WHERE country_code=$1 AND rule_id=$2 AND status IN ('open','flagged') AND created_at>=NOW()-($3||' days')::interval`,[code,rule_id,String(days)]);
    if(Number(count.rows[0].n)>=threshold){await pool.query(`INSERT INTO pack_rule_states(country_code,rule_id,disabled,disabled_reason,updated_by) VALUES($1,$2,TRUE,$3,$4) ON CONFLICT(country_code,rule_id) DO UPDATE SET disabled=TRUE,disabled_reason=EXCLUDED.disabled_reason,updated_by=EXCLUDED.updated_by,updated_at=NOW()`,[code,rule_id,`${threshold} independent workspace reports within ${days} days`,req.user.id]);await pool.query(`UPDATE rule_reports SET status='flagged',updated_at=NOW() WHERE country_code=$1 AND rule_id=$2 AND status='open'`,[code,rule_id]);await pool.query(`INSERT INTO audit_events(actor_user_id,workspace_id,action,entity_type,entity_id,evidence) VALUES($1,$2,'rule_circuit_breaker','country_rule',$3,$4)`,[req.user.id,workspace_id,`${code}:${rule_id}`,JSON.stringify({distinct_workspaces:count.rows[0].n,threshold,window_days:days})]);}
    res.status(201).json({ok:true,report_id:ins.rows[0].id,signal_count:count.rows[0].n,rule_suspended:Number(count.rows[0].n)>=threshold,message:'Report recorded as a signal. It does not by itself confirm or reject a rule.'});
  } catch (err) {
    res.status(500).json({ error: 'Could not store report' });
  }
});

module.exports = r;
