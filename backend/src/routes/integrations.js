const r = require('express').Router();
const { requireAuth, requireOwner } = require('../middleware/auth');
const { pool } = require('../db');
const { z } = require('zod');

function readiness() {
  return {
    ksef:{authority:'Poland KSeF',status:'coming_soon',note:'Government e-invoicing is not available yet. Coming in the next update. No invoice is submitted.'},
    etims:{authority:'Kenya eTIMS',status:'coming_soon',note:'Government e-invoicing is not available yet. Coming in the next update. No invoice is submitted.'},
    gov_einvoicing_enabled:false
  };
}

r.get('/status', requireAuth, async (req, res) => {
 const q=await pool.query('SELECT id,workspace_id,provider,status,last_sync_at,last_error,created_at FROM integration_connections WHERE user_id=$1 ORDER BY created_at DESC',[req.user.id]);
 res.json({ integrations: readiness(), accounting_connections:q.rows,
  available_adapters:['csv_import','csv_export'],
  planned_adapters:['fakturownia','wfirma','infakt','ifirma','generic_accounting_api'],
  note:'A connection record is not proof of a working vendor adapter. Vendor APIs and credentials must be implemented and tested individually.' });
});
r.post('/connections',requireAuth,async(req,res)=>{
 const p=z.object({provider:z.enum(['fakturownia','wfirma','infakt','ifirma','generic_accounting_api']),workspace_id:z.string().uuid().nullable().optional(),external_account_ref:z.string().max(200).optional(),config:z.record(z.union([z.string().max(200),z.number(),z.boolean()])).optional().refine(v=>!v||Object.keys(v).every(k=>!/(secret|token|password|credential|api.?key)/i.test(k)),{message:'Do not store secrets in integration config.'})}).safeParse(req.body||{});
 if(!p.success)return res.status(400).json({error:'Invalid integration connection'});
 if(p.data.workspace_id){const w=await pool.query('SELECT id FROM workspaces WHERE id=$1 AND owner_user_id=$2',[p.data.workspace_id,req.user.id]);if(!w.rows[0])return res.status(404).json({error:'Workspace not found'});}
 const q=await pool.query(`INSERT INTO integration_connections(user_id,workspace_id,provider,status,external_account_ref,config)
 VALUES($1,$2,$3,'pending',$4,$5) ON CONFLICT(user_id,(COALESCE(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid)),provider) DO UPDATE SET config=EXCLUDED.config,external_account_ref=EXCLUDED.external_account_ref,updated_at=NOW()
 RETURNING id,provider,status,workspace_id,created_at`,[req.user.id,p.data.workspace_id||null,p.data.provider,p.data.external_account_ref||null,JSON.stringify(p.data.config||{})]);
 res.status(201).json({connection:q.rows[0],status:'pending',message:'Connection record saved. Vendor authentication and synchronization adapter are not activated by this record.'});
});
r.post('/connections/:id/sync',requireAuth,async(req,res)=>{
 const q=await pool.query('SELECT * FROM integration_connections WHERE id=$1 AND user_id=$2',[req.params.id,req.user.id]);
 if(!q.rows[0])return res.status(404).json({error:'Connection not found'});
 return res.status(501).json({error:'Accounting vendor sync adapter is not implemented for this provider.',provider:q.rows[0].provider,queued:false});
});
r.delete('/connections/:id',requireAuth,async(req,res)=>{
 const q=await pool.query('DELETE FROM integration_connections WHERE id=$1 AND user_id=$2 RETURNING id',[req.params.id,req.user.id]);
 if(!q.rows[0])return res.status(404).json({error:'Connection not found'});res.json({deleted:true});
});
r.post('/:authority/submit', requireAuth, async (req, res) => {
  const authority = String(req.params.authority).toLowerCase();
  if (!['ksef','etims'].includes(authority)) return res.status(404).json({ error: 'Unsupported authority connector' });
  const docId = String(req.body?.document_id || '');
  const q = await pool.query('SELECT id,country_code,status,human_reviewed,is_duplicate,validation_errors FROM documents WHERE id=$1 AND user_id=$2', [docId, req.user.id]);
  if (!q.rows[0]) return res.status(404).json({ error: 'Document not found' });
  const expected = authority === 'ksef' ? 'PL' : 'KE';
  if (q.rows[0].status !== 'approved' || !q.rows[0].human_reviewed || q.rows[0].is_duplicate || (q.rows[0].validation_errors || []).length)
    return res.status(409).json({ error: 'Only clean, human-reviewed and approved documents may be submitted.' });
  if (q.rows[0].country_code !== expected) return res.status(400).json({ error: `This connector only accepts ${expected} documents.` });
  const state = readiness()[authority];
  return res.status(503).json({
    error: 'Live authority submission is not enabled in this build.',
    authority, connector_status: state.status,
    message: 'No invoice was sent and no submission has been recorded. Configure and independently validate the official authority integration before enabling transmission.'
  });
});
module.exports = r;
