const r=require('express').Router();
const {requireAuth}=require('../middleware/auth');
const {pool}=require('../db');
const {z}=require('zod');
r.get('/export',requireAuth,async(req,res)=>{
 const id=req.user.id;
 const [user,workspaces,documents,alerts,runs,audit,connections,usage,reconciliation,analytics]=await Promise.all([
 pool.query('SELECT id,email,role,plan,country_code,language,email_verified,subscription_status,current_period_end,trial_started_at,trial_ends_at,created_at FROM users WHERE id=$1',[id]),
 pool.query('SELECT * FROM workspaces WHERE owner_user_id=$1',[id]),
 pool.query('SELECT id,workspace_id,country_code,source_type,original_filename,status,extracted_data,validation_errors,is_duplicate,duplicate_of,confidence,human_reviewed,reviewed_by,reviewed_at,export_format,exported_at,file_sha256,source_metadata,anomaly_flags,authority_status,authority_reference,authority_response,authority_submitted_at,retention_until,created_at,updated_at FROM documents WHERE user_id=$1',[id]),
 pool.query('SELECT * FROM exception_alerts WHERE user_id=$1',[id]),
 pool.query('SELECT id,module_id,input_text,output_text,provider,model,created_at FROM intelligence_runs WHERE user_id=$1',[id]),
 pool.query('SELECT event_type,entity_type,entity_id,metadata,created_at FROM audit_events WHERE user_id=$1 ORDER BY created_at DESC LIMIT 5000',[id]),
 pool.query('SELECT id,workspace_id,provider,status,external_account_ref,config,last_sync_at,last_error,created_at,updated_at FROM integration_connections WHERE user_id=$1',[id]),
 pool.query('SELECT provider,model,task,input_tokens,output_tokens,success,error_code,created_at FROM usage_events WHERE user_id=$1 ORDER BY created_at DESC LIMIT 10000',[id]),
 pool.query(`SELECT rr.*,COALESCE(json_agg(ri ORDER BY ri.created_at) FILTER(WHERE ri.id IS NOT NULL),'[]') AS items FROM reconciliation_runs rr LEFT JOIN reconciliation_items ri ON ri.run_id=rr.id WHERE rr.user_id=$1 GROUP BY rr.id ORDER BY rr.created_at DESC`,[id]),
 pool.query('SELECT event_name,page,device_class,country_code,created_at FROM analytics_events WHERE user_id=$1 ORDER BY created_at DESC LIMIT 10000',[id])
 ]);
 res.setHeader('Content-Disposition','attachment; filename="project-zero-data-export.json"');
 res.json({exported_at:new Date().toISOString(),user:user.rows[0],workspaces:workspaces.rows,documents:documents.rows,alerts:alerts.rows,intelligence_runs:runs.rows,audit_events:audit.rows,integrations:connections.rows,usage_events:usage.rows,reconciliation_runs:reconciliation.rows,analytics_events:analytics.rows});
});
r.delete('/account',requireAuth,async(req,res)=>{
 const p=z.object({confirmation:z.literal('DELETE MY ACCOUNT'),password:z.string().min(10).max(128)}).safeParse(req.body||{});
 if(!p.success)return res.status(400).json({error:'Send confirmation "DELETE MY ACCOUNT" and your password.'});
 const bcrypt=require('bcryptjs');const u=await pool.query('SELECT password_hash,role,stripe_subscription_id,subscription_status FROM users WHERE id=$1',[req.user.id]);
 if(!u.rows[0]||u.rows[0].role==='owner')return res.status(403).json({error:'Owner account deletion must be handled through a verified ownership transfer process.'});
 if(u.rows[0].stripe_subscription_id && ['active','trialing','past_due'].includes(u.rows[0].subscription_status))return res.status(409).json({error:'Cancel the active billing subscription first, then retry account deletion.'});
 if(!(await bcrypt.compare(p.data.password,u.rows[0].password_hash)))return res.status(403).json({error:'Password confirmation failed.'});
 await pool.query('DELETE FROM users WHERE id=$1',[req.user.id]);
 res.json({deleted:true,message:'Account and database-linked records deleted. External backups and legally retained records may follow separate retention schedules.'});
});
module.exports=r;