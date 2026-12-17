const r = require('express').Router();
const multer = require('multer');
const { z } = require('zod');
const { requireAuth, requireEmailVerified } = require('../middleware/auth');
const { pool } = require('../db');
const { getWorkspaceAccess } = require('../services/workspace-access');
const { recognizeInvoice } = require('../services/ocr');
const { reconcile } = require('../services/reconciliation');
const { validateInvoice } = require('../services/validation-engine');
const { ingestFile } = require('../services/ingest');
const { getPlanLimits } = require('../services/plans');
const storage=require('../services/storage');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: Number(process.env.MAX_UPLOAD_BYTES || 50 * 1024 * 1024), files: 1 },
  fileFilter: (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/tiff', 'application/pdf'];
    cb(allowed.includes(file.mimetype) ? null : new Error('Only JPG, PNG, WebP images and PDF files are supported.'), allowed.includes(file.mimetype));
  }
});
const allowedStatuses = ['needs_review', 'approved', 'rejected'];
const dataSchema = z.record(z.union([z.string().max(5000), z.number(), z.boolean(), z.null()]));

async function ownsWorkspace(workspaceId, userId) {
  if (!workspaceId) return true;
  return Boolean(await getWorkspaceAccess(userId,workspaceId));
}

r.get('/', requireAuth, async (req,res)=>{
 const uuid=z.string().uuid();if(req.query.workspace_id&&!uuid.safeParse(req.query.workspace_id).success)return res.status(400).json({error:'Invalid workspace_id'});
 const args=[req.user.id];const where=['(d.user_id=$1 OR EXISTS(SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=d.workspace_id AND wm.user_id=$1))'];const add=(sql,value)=>{args.push(value);where.push(sql.replace('?',`$${args.length}`));};
 if(req.query.workspace_id){const w=await getWorkspaceAccess(req.user.id,req.query.workspace_id);if(!w)return res.status(404).json({error:'Workspace not found'});add('d.workspace_id=?',req.query.workspace_id);}
 if(req.query.status){if(!['uploaded','extracting','extracted','validated','needs_review','approved','exported','rejected','duplicate'].includes(req.query.status))return res.status(400).json({error:'Invalid status filter'});add('d.status=?',req.query.status);}
 if(req.query.country_code){if(!/^[A-Za-z]{2}$/.test(req.query.country_code))return res.status(400).json({error:'Invalid country filter'});add('d.country_code=?',req.query.country_code.toUpperCase());}
 if(req.query.supplier)add("COALESCE(d.extracted_data->>'supplier_name',d.extracted_data->>'seller_name','') ILIKE ?",`%${String(req.query.supplier).slice(0,100)}%`);
 if(req.query.q)add("d.extracted_data::text ILIKE ?",`%${String(req.query.q).slice(0,100)}%`);
 if(req.query.date_from){if(!/^\d{4}-\d{2}-\d{2}$/.test(req.query.date_from))return res.status(400).json({error:'Invalid date_from'});add('d.created_at>=?::date',req.query.date_from);}
 if(req.query.date_to){if(!/^\d{4}-\d{2}-\d{2}$/.test(req.query.date_to))return res.status(400).json({error:'Invalid date_to'});add("d.created_at<?::date + INTERVAL '1 day'",req.query.date_to);}
 if(req.query.has_findings==='true')where.push("jsonb_array_length(COALESCE(d.validation_findings,'[]'::jsonb))>0");else if(req.query.has_findings==='false')where.push("jsonb_array_length(COALESCE(d.validation_findings,'[]'::jsonb))=0");
 let cursorDate=null,cursorId='00000000-0000-0000-0000-000000000000';if(req.query.cursor){try{const decoded=Buffer.from(String(req.query.cursor),'base64url').toString();const [d,id]=decoded.split('|');if(!d||!uuid.safeParse(id).success||Number.isNaN(Date.parse(d)))throw new Error();cursorDate=new Date(d);cursorId=id;}catch{return res.status(400).json({error:'Invalid pagination cursor'});}}
 args.push(cursorDate,cursorId);where.push(`($${args.length-1}::timestamptz IS NULL OR (d.created_at,d.id)<($${args.length-1}::timestamptz,$${args.length}::uuid))`);
 const q=await pool.query(`SELECT d.* FROM documents d WHERE ${where.join(' AND ')} ORDER BY d.created_at DESC,d.id DESC LIMIT 101`,args);const hasMore=q.rows.length>100,documents=q.rows.slice(0,100),last=documents.at(-1);const next_cursor=hasMore&&last?Buffer.from(`${last.created_at.toISOString()}|${last.id}`).toString('base64url'):null;res.json({documents,next_cursor});
});

r.post('/', requireAuth, requireEmailVerified, async (req, res) => {
  const schema = z.object({
    workspace_id: z.string().uuid().optional().nullable(),
    country_code: z.string().length(2).optional(),
    source_type: z.enum(['pdf', 'scan', 'camera', 'ksef', 'etims', 'manual', 'import']),
    original_filename: z.string().max(255).optional(),
    extracted_data: dataSchema.optional(),
    fx_rate: z.number().positive().max(1e12).optional().nullable(),
    fx_source: z.string().max(300).optional().nullable(),
    fx_rate_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable()
  });
  const p = schema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: 'Invalid document payload' });
  const data = p.data;
  if(data.fx_rate!=null){const plan=await pool.query('SELECT plan,subscription_status,trial_ends_at FROM users WHERE id=$1',[req.user.id]);const premium=['professional','accountant','accountant_plus','enterprise'].includes(plan.rows[0]?.plan);const trial=plan.rows[0]?.subscription_status==='trialing'&&new Date(plan.rows[0]?.trial_ends_at)>new Date();if(!premium&&!trial)return res.status(402).json({error:'Multi-currency FX rates require Professional or higher.',code:'PLAN_REQUIRED'});}
  if (!(await ownsWorkspace(data.workspace_id, req.user.id)))
    return res.status(404).json({ error: 'Workspace not found' });
  if(data.workspace_id){const access=await getWorkspaceAccess(req.user.id,data.workspace_id);if(!['owner','admin','accountant'].includes(access?.role))return res.status(403).json({error:'Workspace accountant or manager role required'});}

  let countryCode=data.country_code?.toUpperCase();
  if(data.workspace_id){const w=await getWorkspaceAccess(req.user.id,data.workspace_id);if(!w)return res.status(404).json({error:'Workspace not found'});countryCode=countryCode||w.country_code;}
  if(!countryCode)return res.status(400).json({error:'Select a country for this document; there is no default country.'});
  const pack=await pool.query('SELECT code FROM country_packs WHERE code=$1 AND active=TRUE',[countryCode]);if(!pack.rowCount)return res.status(400).json({error:'Unsupported or inactive country pack'});
  const extracted=data.extracted_data||{};const validation=await validateInvoice(extracted,{countryCode,workspaceId:data.workspace_id||null});
  const errors=validation.findings.filter(x=>x.severity==='error');const status=errors.length?'needs_review':'extracted';
  const q=await pool.query(`INSERT INTO documents(user_id,workspace_id,country_code,source_type,original_filename,extracted_data,validation_errors,validation_findings,pack_version_id,assurance_tier,status,fx_rate,fx_source,fx_rate_date)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,[req.user.id,data.workspace_id||null,countryCode,data.source_type,data.original_filename||null,JSON.stringify(extracted),JSON.stringify(errors),JSON.stringify(validation.findings),validation.pack_version_id,validation.assurance_tier,status,data.fx_rate??null,data.fx_source??null,data.fx_rate_date??null]);
  await pool.query(`INSERT INTO document_versions(document_id,version_num,data,changed_by,change_summary) VALUES($1,1,$2,$3,'Initial document data')`,[q.rows[0].id,JSON.stringify(extracted),req.user.id]);
  res.status(201).json({document:q.rows[0],validation});
});

// Durable OCR intake: malware scan, immutable object storage, then Postgres-backed queue.
r.post('/ocr', requireAuth, requireEmailVerified, upload.single('file'), async (req,res)=>{
 if(!req.file)return res.status(400).json({error:'An invoice image or PDF is required.'});
 const workspaceId=req.body.workspace_id;if(!workspaceId||!z.string().uuid().safeParse(workspaceId).success)return res.status(400).json({error:'A workspace_id is required for secure storage.'});
 const w=await getWorkspaceAccess(req.user.id,workspaceId);if(!w)return res.status(404).json({error:'Workspace not found'});if(!['owner','admin','accountant'].includes(w.role))return res.status(403).json({error:'Workspace accountant or manager role required'});
 const countryCode=String(req.body.country_code||w.country_code||'').toUpperCase();if(!countryCode)return res.status(400).json({error:'Select a document country.'});
 const d=await pool.query(`INSERT INTO documents(user_id,workspace_id,country_code,source_type,original_filename,status) VALUES($1,$2,$3,$4,$5,'uploaded') RETURNING *`,[req.user.id,workspaceId,countryCode,req.file.mimetype==='application/pdf'?'pdf':'scan',String(req.file.originalname||'upload').slice(0,255)]);
 try{const ingested=await ingestFile(req.file.buffer,{workspaceId,documentId:d.rows[0].id,userId:req.user.id,plan:req.user.plan,filename:req.file.originalname,mimeType:req.file.mimetype,language:req.body.language,maxBytes});await pool.query("UPDATE documents SET storage_object_id=$1,status='extracting',updated_at=NOW() WHERE id=$2",[ingested.object.id,d.rows[0].id]);res.status(202).json({document_id:d.rows[0].id,object_id:ingested.object.id,queued:true,persisted:true,message:'Upload stored and queued. Processing continues after you leave this page.'});}
 catch(e){await pool.query("UPDATE documents SET status='needs_review',validation_errors=$1,updated_at=NOW() WHERE id=$2",[JSON.stringify([{message:e.message}]),d.rows[0].id]);const code=e.code==='QUOTA_EXCEEDED'?402:/ClamAV|storage|S3/.test(e.message)?503:422;res.status(code).json({error:e.message,code:e.code,quota:e.quota,document_id:d.rows[0].id,scan_status:'scan_pending'});}
});

r.get('/:id/download',requireAuth,requireEmailVerified,async(req,res)=>{const d=await pool.query('SELECT id,workspace_id FROM documents WHERE id=$1 AND (user_id=$2 OR EXISTS(SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=documents.workspace_id AND wm.user_id=$2))',[req.params.id,req.user.id]);if(!d.rowCount)return res.status(404).json({error:'Document not found'});const o=await pool.query("SELECT storage_key FROM document_objects WHERE document_id=$1 AND workspace_id=$2 AND malware_status='clean' ORDER BY version DESC,created_at DESC LIMIT 1",[d.rows[0].id,d.rows[0].workspace_id]);if(!o.rowCount)return res.status(404).json({error:'No clean original file is available'});const url=await storage.signedDownload(o.rows[0].storage_key,300);await pool.query(`INSERT INTO audit_events(actor_user_id,workspace_id,action,entity_type,entity_id,evidence) VALUES($1,$2,'document_downloaded','document',$3,$4)`,[req.user.id,d.rows[0].workspace_id,d.rows[0].id,JSON.stringify({expires_in_seconds:300})]);res.json({url,expires_in_seconds:300});});

r.get('/:id',requireAuth,async(req,res)=>{const q=await pool.query('SELECT * FROM documents WHERE id=$1 AND (user_id=$2 OR EXISTS(SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=documents.workspace_id AND wm.user_id=$2))',[req.params.id,req.user.id]);if(!q.rowCount)return res.status(404).json({error:'Document not found'});res.json({document:q.rows[0]});});

r.patch('/:id', requireAuth, requireEmailVerified, async (req, res) => {
  const schema = z.object({
    extracted_data: dataSchema.optional(),
    status: z.enum(allowedStatuses).optional(),
    human_reviewed: z.boolean().optional(),
    fx_rate: z.number().positive().max(1e12).optional().nullable(),
    fx_source: z.string().max(300).optional().nullable(),
    fx_rate_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable()
  }).refine(v => Object.keys(v).length > 0);
  const p = schema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: 'Only extracted_data, approved/rejected/needs_review status and human_reviewed are accepted.' });
  const v = p.data;
  if(v.fx_rate!=null){const plan=await pool.query('SELECT plan,subscription_status,trial_ends_at FROM users WHERE id=$1',[req.user.id]);const premium=['professional','accountant','accountant_plus','enterprise'].includes(plan.rows[0]?.plan);const trial=plan.rows[0]?.subscription_status==='trialing'&&new Date(plan.rows[0]?.trial_ends_at)>new Date();if(!premium&&!trial)return res.status(402).json({error:'Multi-currency FX rates require Professional or higher.',code:'PLAN_REQUIRED'});}
  const existing = await pool.query('SELECT * FROM documents WHERE id=$1 AND (user_id=$2 OR EXISTS(SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=documents.workspace_id AND wm.user_id=$2))', [req.params.id, req.user.id]);
  if (!existing.rows[0]) return res.status(404).json({ error: 'Document not found' });
  const current = existing.rows[0];
  if(current.workspace_id){const access=await getWorkspaceAccess(req.user.id,current.workspace_id);if(!['owner','admin','accountant','reviewer'].includes(access?.role))return res.status(403).json({error:'Reviewer or accountant role required'});}
  const merged = v.extracted_data ? { ...(current.extracted_data || {}), ...v.extracted_data } : (current.extracted_data || {});
  const validation=await validateInvoice(merged,{countryCode:current.country_code,workspaceId:current.workspace_id,documentId:current.id,invoiceDate:merged.invoice_date});
  const validationErrors=validation.findings.filter(x=>x.severity==='error');
  const dataChanged = Boolean(v.extracted_data);
  if (dataChanged && v.status === 'approved')
    return res.status(400).json({ error: 'Save corrections first, then approve in a separate review action.' });
  if (v.status === 'approved' && validationErrors.length)
    return res.status(400).json({ error: 'Cannot approve: validation contains error-severity findings.', validation_errors: validationErrors });
  if (v.status === 'approved' && current.is_duplicate)
    return res.status(409).json({ error: 'Duplicate invoices cannot be approved until the duplicate flag is resolved.' });
  if (v.status === 'approved' && v.human_reviewed !== true)
    return res.status(400).json({ error: 'Approval requires human_reviewed=true.' });
  const reviewed = dataChanged ? false : (v.human_reviewed ?? current.human_reviewed);
  const nextStatus = (validationErrors.length || dataChanged) ? 'needs_review' : (v.status || current.status);
  const q = await pool.query(
    `UPDATE documents SET extracted_data=$1,validation_errors=$2,validation_findings=$8,pack_version_id=$9,assurance_tier=$10,fx_rate=COALESCE($12,fx_rate),fx_source=COALESCE($13,fx_source),fx_rate_date=COALESCE($14,fx_rate_date),status=$3,
      human_reviewed=$4,
      reviewed_by=CASE WHEN $5=TRUE THEN $6 WHEN $7 THEN NULL ELSE reviewed_by END,
      reviewed_at=CASE WHEN $5=TRUE THEN NOW() WHEN $7 THEN NULL ELSE reviewed_at END,
      updated_at=NOW()
     WHERE id=$11 AND (user_id=$6 OR EXISTS(SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=documents.workspace_id AND wm.user_id=$6)) RETURNING *`,
    [JSON.stringify(merged), JSON.stringify(validationErrors), nextStatus, reviewed,
      reviewed === true, req.user.id, dataChanged, JSON.stringify(validation.findings), validation.pack_version_id, validation.assurance_tier, req.params.id, v.fx_rate??null, v.fx_source??null, v.fx_rate_date??null]
  );
  if(dataChanged){const vq=await pool.query('SELECT COALESCE(MAX(version_num),0)+1 AS n FROM document_versions WHERE document_id=$1',[req.params.id]);await pool.query('INSERT INTO document_versions(document_id,version_num,data,changed_by,change_summary) VALUES($1,$2,$3,$4,$5)',[req.params.id,vq.rows[0].n,JSON.stringify(merged),req.user.id,'User correction']);}
  res.json({ document: q.rows[0], validation });
});

r.post('/:id/check-duplicate', requireAuth, async (req, res) => {
  const doc = await pool.query('SELECT * FROM documents WHERE id=$1 AND (user_id=$2 OR EXISTS(SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=documents.workspace_id AND wm.user_id=$2))', [req.params.id, req.user.id]);
  if (!doc.rows[0]) return res.status(404).json({ error: 'Document not found' });
  const d = doc.rows[0], data = d.extracted_data || {};
  if (!data.invoice_number) return res.json({ is_duplicate: false });
  const supplier = data.supplier_name || data.seller_name || '';
  const q = await pool.query(
    `SELECT id FROM documents WHERE user_id=$1 AND id<>$2
     AND extracted_data->>'invoice_number'=$3
     AND COALESCE(extracted_data->>'supplier_name',extracted_data->>'seller_name','')=$4
     AND status<>'rejected' LIMIT 1`,
    [req.user.id, d.id, data.invoice_number, supplier]
  );
  if (q.rows[0]) await pool.query(
    `UPDATE documents SET is_duplicate=TRUE,duplicate_of=$1,status='duplicate',updated_at=NOW() WHERE id=$2 AND (user_id=$3 OR EXISTS(SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=documents.workspace_id AND wm.user_id=$3))`,
    [q.rows[0].id, d.id, req.user.id]
  );
  res.json({ is_duplicate: Boolean(q.rows[0]), duplicate_of: q.rows[0]?.id || null });
});

r.get('/:id/export', requireAuth, requireEmailVerified, async (req, res) => {
  const q = await pool.query('SELECT * FROM documents WHERE id=$1 AND (user_id=$2 OR EXISTS(SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=documents.workspace_id AND wm.user_id=$2))', [req.params.id, req.user.id]);
  if (!q.rows[0]) return res.status(404).json({ error: 'Document not found' });
  const d = q.rows[0], data = d.extracted_data || {}, headers = Object.keys(data);
  const csvCell = value => {
    let v = String(value ?? '').replace(/\"/g, '\"\"').replace(/[\r\n]+/g, ' ');
    if (/^[=+@-]/.test(v)) v = "'" + v;
    return `\"${v}\"`;
  };
  const csv = [headers.map(csvCell).join(','), headers.map(h => csvCell(data[h])).join(',')].join('\r\n');
  await pool.query(`UPDATE documents SET exported_at=NOW(),export_format='csv',status=CASE WHEN status='approved' THEN 'exported' ELSE status END WHERE id=$1 AND (user_id=$2 OR EXISTS(SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=documents.workspace_id AND wm.user_id=$2))`, [d.id, req.user.id]);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="invoice-${d.id}.csv"`);
  res.send('\uFEFF' + csv);
});


r.post('/reconcile',requireAuth,async(req,res)=>{
 const p=z.object({workspace_id:z.string().uuid().nullable().optional()}).safeParse(req.body||{});
 if(!p.success)return res.status(400).json({error:'Invalid workspace'});
 if(p.data.workspace_id && !(await ownsWorkspace(p.data.workspace_id,req.user.id)))return res.status(404).json({error:'Workspace not found'});
 res.json(await reconcile({userId:req.user.id,workspaceId:p.data.workspace_id||null}));
});
r.get('/exceptions/summary',requireAuth,async(req,res)=>{
 const q=await pool.query(`SELECT severity,COUNT(*)::int count FROM exception_alerts WHERE user_id=$1 AND resolved_at IS NULL GROUP BY severity`,[req.user.id]);
 const docs=await pool.query(`SELECT status,COUNT(*)::int count FROM documents WHERE user_id=$1 GROUP BY status`,[req.user.id]);
 res.json({exceptions:q.rows,documents:docs.rows});
});
module.exports = r;
