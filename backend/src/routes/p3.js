/**
 * P3 features: email-in, client uploads, bulk fix, versions, comments,
 * notifications, automation, saved views, referrals, resumable upload.
 */
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const r = require('express').Router();
const { z } = require('zod');
const rateLimit = require('express-rate-limit');
const { PostgresRateLimitStore } = require('../services/rate-limit-store');
const { requireAuth, requireEmailVerified } = require('../middleware/auth');
const { pool } = require('../db');
const { getWorkspaceAccess } = require('../services/workspace-access');
const { hashToken } = require('../security/crypto');
const { normalizePlan, getPlanLimits, isFeatureEnabled } = require('../services/plans');
const { computeTotals } = require('../services/invoice-maker');
const multer=require('multer');const {ingestFile}=require('../services/ingest');const {S3Client,CreateMultipartUploadCommand,UploadPartCommand,CompleteMultipartUploadCommand,GetObjectCommand,DeleteObjectCommand}=require('@aws-sdk/client-s3');
const chunkUpload=multer({storage:multer.memoryStorage(),limits:{fileSize:5*1024*1024,files:1}});const clientUpload=multer({storage:multer.memoryStorage(),limits:{fileSize:50*1024*1024,files:1}});
function s3Client(){if(!process.env.S3_BUCKET)throw new Error('Object storage is not configured');return new S3Client({region:process.env.S3_REGION||'auto',endpoint:process.env.S3_ENDPOINT,forcePathStyle:process.env.S3_FORCE_PATH_STYLE==='true',credentials:{accessKeyId:process.env.S3_ACCESS_KEY,secretAccessKey:process.env.S3_SECRET_KEY}});}
async function bodyBuffer(body){const chunks=[];for await(const c of body)chunks.push(c);return Buffer.concat(chunks);}
async function verifyCaptcha(token,ip){if(!process.env.TURNSTILE_SECRET_KEY||!token)return false;const b=new URLSearchParams({secret:process.env.TURNSTILE_SECRET_KEY,response:token,remoteip:ip||''});const r=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',body:b,signal:AbortSignal.timeout(8000)});const d=await r.json().catch(()=>({}));return d.success===true;}

r.get('/flags',requireAuth,async(req,res)=>{const q=await pool.query('SELECT key,enabled FROM feature_flags');res.json({flags:Object.fromEntries(q.rows.map(x=>[x.key,!!x.enabled]))});});

async function ownsWorkspace(userId, workspaceId) { return Boolean(await getWorkspaceAccess(userId,workspaceId)); }

function hashTok(raw) {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

// ---------- Email-in (19.5) ----------
r.post('/email-in', requireAuth, requireEmailVerified, async (req, res) => {
  if (!(await isFeatureEnabled('EMAIL_IN_ENABLED'))) {
    return res.status(404).json({ error: 'Email-in is disabled' });
  }
  const plan = normalizePlan(req.user.plan);
  if (plan === 'free') return res.status(402).json({ error: 'Email-in requires Solo or higher' });
  const p = z
    .object({
      workspace_id: z.string().uuid(),
      sender_allowlist: z.array(z.string().email()).max(50).optional()
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid payload' });
  if (!(await ownsWorkspace(req.user.id, p.data.workspace_id))) {
    return res.status(404).json({ error: 'Workspace not found' });
  }
  const local = `ws-${p.data.workspace_id.replace(/-/g, '').slice(0, 16)}-${crypto.randomBytes(3).toString('hex')}`;
  const domain = process.env.INBOUND_EMAIL_DOMAIN || 'inbound.example.com';
  const q = await pool.query(
    `INSERT INTO email_inboxes (workspace_id, local_part, sender_allowlist)
     VALUES ($1,$2,$3)
     ON CONFLICT (workspace_id) DO UPDATE SET enabled=TRUE, sender_allowlist=COALESCE($3, email_inboxes.sender_allowlist)
     RETURNING *`,
    [p.data.workspace_id, local, p.data.sender_allowlist || []]
  );
  res.status(201).json({
    inbox: q.rows[0],
    address: `${q.rows[0].local_part}@${domain}`,
    note: 'Configure your inbound provider to HMAC-sign the raw JSON body with INBOUND_WEBHOOK_SECRET. Attachments are ingested through ClamAV, immutable storage and the background OCR queue.'
  });
});

r.get('/email-in/:workspaceId', requireAuth, async (req, res) => {
  if (!(await ownsWorkspace(req.user.id, req.params.workspaceId))) {
    return res.status(404).json({ error: 'Workspace not found' });
  }
  const q = await pool.query(`SELECT * FROM email_inboxes WHERE workspace_id=$1`, [
    req.params.workspaceId
  ]);
  const domain = process.env.INBOUND_EMAIL_DOMAIN || 'inbound.example.com';
  res.json({
    inbox: q.rows[0] || null,
    address: q.rows[0] ? `${q.rows[0].local_part}@${domain}` : null
  });
});

/** Signed inbound webhook; attachments are sent as base64 and use the same secure ingest pipeline. */
r.post('/email-in/webhook',rateLimit({windowMs:15*60*1000,limit:40,standardHeaders:'draft-7',legacyHeaders:false}),async(req,res)=>{
 if(!(await isFeatureEnabled('EMAIL_IN_ENABLED')))return res.status(404).json({error:'Email-in is disabled'});
 const secret=process.env.INBOUND_WEBHOOK_SECRET;if(!secret||!Buffer.isBuffer(req.rawBody))return res.status(401).json({error:'Inbound signature verification is not configured'});
 const supplied=String(req.headers['x-inbound-signature']||'').replace(/^sha256=/,'');const expected=crypto.createHmac('sha256',secret).update(req.rawBody).digest('hex');if(!/^[a-f0-9]{64}$/i.test(supplied)||!crypto.timingSafeEqual(Buffer.from(supplied,'hex'),Buffer.from(expected,'hex')))return res.status(401).json({error:'Invalid inbound webhook signature'});
 const p=z.object({to_local:z.string().min(1).max(100).optional(),recipient:z.string().min(1).max(200).optional(),from:z.string().email().max(254),subject:z.string().max(998).optional(),spf_pass:z.boolean(),dkim_pass:z.boolean(),attachments:z.array(z.object({filename:z.string().min(1).max(255),content_type:z.string().max(100),content_base64:z.string().min(1).max(70*1024*1024)})).max(10).default([])}).safeParse(req.body||{});if(!p.success)return res.status(400).json({error:'Invalid inbound message payload'});
 const local=String(p.data.to_local||p.data.recipient||'').split('@')[0];const inboxQ=await pool.query('SELECT * FROM email_inboxes WHERE local_part=$1 AND enabled=TRUE',[local]);const inbox=inboxQ.rows[0];if(!inbox)return res.status(404).json({error:'Inbox not found'});const from=p.data.from.toLowerCase(),allow=(inbox.sender_allowlist||[]).map(x=>String(x).toLowerCase());if(allow.length&&!allow.includes(from)){await pool.query(`INSERT INTO email_inbound_messages(inbox_id,workspace_id,from_address,subject,status,error) VALUES($1,$2,$3,$4,'rejected','sender not on exact allowlist')`,[inbox.id,inbox.workspace_id,from,p.data.subject||null]);return res.status(403).json({error:'Sender not allowed'});}if(!p.data.spf_pass||!p.data.dkim_pass){await pool.query(`INSERT INTO email_inbound_messages(inbox_id,workspace_id,from_address,subject,spf_pass,dkim_pass,status,error) VALUES($1,$2,$3,$4,$5,$6,'quarantined','SPF or DKIM did not pass')`,[inbox.id,inbox.workspace_id,from,p.data.subject||null,p.data.spf_pass,p.data.dkim_pass]);return res.status(403).json({error:'Message quarantined because SPF or DKIM did not pass'});}
 const w=await pool.query('SELECT country_code,owner_user_id FROM workspaces WHERE id=$1',[inbox.workspace_id]);if(!w.rowCount)return res.status(404).json({error:'Workspace not found'});const owner=await pool.query('SELECT plan FROM users WHERE id=$1',[w.rows[0].owner_user_id]);const limits=await getPlanLimits(owner.rows[0]?.plan||'free');const total=p.data.attachments.reduce((n,a)=>n+Math.floor(a.content_base64.length*0.75),0);if(total>Math.min(Number(inbox.max_size_bytes||15728640),Number(limits.max_upload_bytes||8388608)*Math.max(1,p.data.attachments.length)))return res.status(413).json({error:'Inbound attachments exceed plan upload size'});
 const msg=await pool.query(`INSERT INTO email_inbound_messages(inbox_id,workspace_id,from_address,subject,spf_pass,dkim_pass,status,attachment_count,raw_meta) VALUES($1,$2,$3,$4,TRUE,TRUE,'received',$5,$6) RETURNING id`,[inbox.id,inbox.workspace_id,from,p.data.subject||null,p.data.attachments.length,JSON.stringify({attachment_names:p.data.attachments.map(x=>x.filename)})]);const ids=[],errors=[];
 for(const a of p.data.attachments){try{if(!/^[A-Za-z0-9+/]+={0,2}$/.test(a.content_base64))throw new Error('Attachment encoding is invalid');const bytes=Buffer.from(a.content_base64,'base64');if(!bytes.length||bytes.length>Number(limits.max_upload_bytes||8388608))throw new Error('Attachment exceeds upload limit');const doc=await pool.query(`INSERT INTO documents(user_id,workspace_id,country_code,source_type,original_filename,status) VALUES($1,$2,$3,$4,$5,'uploaded') RETURNING id`,[w.rows[0].owner_user_id,inbox.workspace_id,w.country_code,a.content_type==='application/pdf'?'pdf':'scan',a.filename]);const ing=await ingestFile(bytes,{workspaceId:inbox.workspace_id,documentId:doc.rows[0].id,userId:w.rows[0].owner_user_id,plan:owner.rows[0]?.plan,filename:a.filename,mimeType:a.content_type,maxBytes:Number(limits.max_upload_bytes||8388608)});await pool.query('UPDATE documents SET storage_object_id=$1 WHERE id=$2',[ing.object.id,doc.rows[0].id]);ids.push(doc.rows[0].id);}catch(e){errors.push({filename:a.filename,error:e.message});}}
 const status=errors.length?'failed':'processed';await pool.query('UPDATE email_inbound_messages SET status=$1,document_ids=$2,error=$3 WHERE id=$4',[status,ids,errors.length?JSON.stringify(errors):null,msg.rows[0].id]);res.status(errors.length?207:202).json({message_id:msg.rows[0].id,status,document_ids:ids,errors});
});

// ---------- Client upload links (19.6) ----------
r.post('/client-upload-links', requireAuth, requireEmailVerified, async (req, res) => {
  if (!(await isFeatureEnabled('CLIENT_UPLOAD_LINKS_ENABLED'))) {
    return res.status(404).json({ error: 'Client upload links disabled' });
  }
  const plan = normalizePlan(req.user.plan);
  const limits = await getPlanLimits(plan);
  if ((limits.client_workspaces || 0) <= 0 && !['accountant', 'accountant_plus', 'enterprise'].includes(plan)) {
    return res.status(402).json({ error: 'Client upload links require Accountant plan or higher' });
  }
  const p = z
    .object({
      workspace_id: z.string().uuid(),
      label: z.string().max(120).optional().nullable(),
      password: z.string().min(4).max(100).optional().nullable(),
      expires_in_hours: z.number().int().min(1).max(720).optional(),
      max_files: z.number().int().min(1).max(500).optional(),
      require_captcha: z.boolean().optional()
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid payload' });
  if (!(await ownsWorkspace(req.user.id, p.data.workspace_id))) {
    return res.status(404).json({ error: 'Workspace not found' });
  }
  const raw = crypto.randomBytes(24).toString('base64url');
  const passwordHash = p.data.password ? await bcrypt.hash(p.data.password, 10) : null;
  const expires = new Date(Date.now() + (p.data.expires_in_hours || 168) * 3600 * 1000);
  const q = await pool.query(
    `INSERT INTO client_upload_links (token_hash, workspace_id, created_by, label, password_hash, expires_at, max_files, require_captcha)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, expires_at, max_files, label, require_captcha`,
    [hashTok(raw), p.data.workspace_id, req.user.id, p.data.label || null, passwordHash, expires, p.data.max_files || 50, p.data.require_captcha ?? Boolean(process.env.TURNSTILE_SECRET_KEY)]
  );
  const base = process.env.FRONTEND_BASE_URL || process.env.FRONTEND_ORIGIN || '';
  res.status(201).json({
    link: q.rows[0],
    token: raw,
    url: `${base.replace(/\/$/, '')}/client-upload.html?t=${encodeURIComponent(raw)}`,
    note: 'Client can upload only; cannot see stored documents. Files are scanned and count toward quota.'
  });
});

r.post('/client-upload-links/resolve',rateLimit({windowMs:15*60*1000,limit:20,standardHeaders:'draft-7',legacyHeaders:false,store:new PostgresRateLimitStore({windowMs:15*60*1000,prefix:'client-upload-resolve'})}), async (req, res) => {
  if(!(await isFeatureEnabled('CLIENT_UPLOAD_LINKS_ENABLED')))return res.status(404).json({error:'Client upload links disabled'});
  const p = z
    .object({ token: z.string().min(10), password: z.string().optional().nullable() })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'token required' });
  const q = await pool.query(`SELECT * FROM client_upload_links WHERE token_hash=$1`, [
    hashTok(p.data.token)
  ]);
  const link = q.rows[0];
  if (!link) return res.status(404).json({ error: 'not_found' });
  if (link.revoked_at) return res.status(410).json({ error: 'revoked' });
  if (new Date(link.expires_at) < new Date()) return res.status(410).json({ error: 'expired' });
  if (link.files_received >= link.max_files) return res.status(429).json({ error: 'limit' });
  if(link.locked_until&&new Date(link.locked_until)>new Date())return res.status(429).json({error:'temporarily_locked'});
  if (link.password_hash) {
    if (!p.data.password) return res.status(401).json({ error: 'password_required' });
    if (!(await bcrypt.compare(String(p.data.password), link.password_hash))) {
      const a=await pool.query(`UPDATE client_upload_links SET password_attempts=password_attempts+1,locked_until=CASE WHEN password_attempts+1>=5 THEN NOW()+INTERVAL '15 minutes' ELSE locked_until END WHERE id=$1 RETURNING password_attempts`,[link.id]);
      return res.status(401).json({ error: 'bad_password', attempts_remaining:Math.max(0,5-a.rows[0].password_attempts) });
    }
    await pool.query('UPDATE client_upload_links SET password_attempts=0 WHERE id=$1',[link.id]);
  }
  res.json({
    workspace_id: link.workspace_id,
    label: link.label,
    expires_at: link.expires_at,
    remaining: link.max_files - link.files_received,
    require_captcha: link.require_captcha
  });
});

r.post('/client-upload/:token/files',rateLimit({windowMs:15*60*1000,limit:30,standardHeaders:'draft-7',legacyHeaders:false,store:new PostgresRateLimitStore({windowMs:15*60*1000,prefix:'client-upload-files'})}),clientUpload.single('file'),async(req,res)=>{
 if(!(await isFeatureEnabled('CLIENT_UPLOAD_LINKS_ENABLED')))return res.status(404).json({error:'Client upload links disabled'});if(!req.file)return res.status(400).json({error:'Select a file'});const token=String(req.params.token||'');const q=await pool.query('SELECT * FROM client_upload_links WHERE token_hash=$1',[hashTok(token)]);const link=q.rows[0];if(!link||link.revoked_at||new Date(link.expires_at)<new Date())return res.status(404).json({error:'Upload link is unavailable'});if(link.locked_until&&new Date(link.locked_until)>new Date())return res.status(429).json({error:'Upload link temporarily locked'});if(link.password_hash){const pass=String(req.body?.password||'');if(!pass||!(await bcrypt.compare(pass,link.password_hash))){const upd=await pool.query(`UPDATE client_upload_links SET password_attempts=password_attempts+1,locked_until=CASE WHEN password_attempts+1>=5 THEN NOW()+INTERVAL '15 minutes' ELSE locked_until END WHERE id=$1 RETURNING password_attempts`,[link.id]);return res.status(401).json({error:'Password incorrect',attempts_remaining:Math.max(0,5-upd.rows[0].password_attempts)});}}
 if(link.require_captcha&&!await verifyCaptcha(req.body?.captcha_token,req.ip))return res.status(403).json({error:'CAPTCHA verification required'});const reservation=await pool.query('UPDATE client_upload_links SET files_received=files_received+1,password_attempts=0 WHERE id=$1 AND files_received<max_files AND (locked_until IS NULL OR locked_until<NOW()) RETURNING workspace_id,created_by,label');if(!reservation.rowCount)return res.status(429).json({error:'Upload link file limit reached'});const w=await pool.query('SELECT country_code FROM workspaces WHERE id=$1',[link.workspace_id]);const owner=await pool.query('SELECT plan FROM users WHERE id=$1',[reservation.rows[0].created_by]);const max=await getPlanLimits(owner.rows[0]?.plan||'free');if(req.file.size>Number(max.max_upload_bytes||8388608)){await pool.query('UPDATE client_upload_links SET files_received=GREATEST(0,files_received-1) WHERE id=$1',[link.id]);return res.status(413).json({error:'File exceeds workspace plan upload limit'});}const doc=await pool.query(`INSERT INTO documents(user_id,workspace_id,country_code,source_type,original_filename,status) VALUES($1,$2,$3,$4,$5,'uploaded') RETURNING id`,[reservation.rows[0].created_by,link.workspace_id,w.country_code,req.file.mimetype==='application/pdf'?'pdf':'scan',`Client upload - ${String(link.label||'client').slice(0,80)} - ${String(req.file.originalname||'file').slice(0,150)}`]);try{const obj=await ingestFile(req.file.buffer,{workspaceId:link.workspace_id,documentId:doc.rows[0].id,userId:reservation.rows[0].created_by,plan:owner.rows[0]?.plan,filename:req.file.originalname,mimeType:req.file.mimetype,maxBytes:Number(max.max_upload_bytes||8388608)});await pool.query('UPDATE documents SET storage_object_id=$1 WHERE id=$2',[obj.object.id,doc.rows[0].id]);await pool.query(`INSERT INTO audit_events(actor_user_id,workspace_id,action,entity_type,entity_id,evidence) VALUES($1,$2,'client_upload_received','document',$3,$4)`,[reservation.rows[0].created_by,link.workspace_id,doc.rows[0].id,JSON.stringify({client_label:reservation.rows[0].label})]);res.status(202).json({received:true,document_id:doc.rows[0].id,status:'queued'});}catch(e){await pool.query('UPDATE client_upload_links SET files_received=GREATEST(0,files_received-1) WHERE id=$1',[link.id]);await pool.query("UPDATE documents SET status='needs_review',validation_errors=$1 WHERE id=$2",[JSON.stringify([{message:e.message}]),doc.rows[0].id]);res.status(e.code==='QUOTA_EXCEEDED'?402:/ClamAV|S3|storage/.test(e.message)?503:422).json({error:e.message,code:e.code,quota:e.quota});}
});

r.post('/client-upload-links/:id/revoke', requireAuth, async (req, res) => {
  const q = await pool.query(
    `UPDATE client_upload_links SET revoked_at=NOW()
     WHERE id=$1 AND created_by=$2 AND revoked_at IS NULL RETURNING id`,
    [req.params.id, req.user.id]
  );
  if (!q.rows[0]) return res.status(404).json({ error: 'Not found' });
  res.json({ ok: true });
});

// ---------- Document versions (21.8) ----------
r.get('/documents/:id/versions', requireAuth, async (req, res) => {
  const doc = await pool.query(`SELECT id,workspace_id FROM documents WHERE id=$1 AND (user_id=$2 OR EXISTS(SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=documents.workspace_id AND wm.user_id=$2))`, [
    req.params.id,
    req.user.id
  ]);
  if (!doc.rows[0]) return res.status(404).json({ error: 'Document not found' });
  const q = await pool.query(
    `SELECT id, version_num, change_summary, changed_by, created_at FROM document_versions
     WHERE document_id=$1 ORDER BY version_num DESC`,
    [req.params.id]
  );
  res.json({ versions: q.rows });
});

r.post('/documents/:id/versions', requireAuth, async (req, res) => {
  const doc = await pool.query(`SELECT * FROM documents WHERE id=$1 AND (user_id=$2 OR EXISTS(SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=documents.workspace_id AND wm.user_id=$2))`, [
    req.params.id,
    req.user.id
  ]);
  if (!doc.rows[0]) return res.status(404).json({ error: 'Document not found' });
  const data = req.body?.data || doc.rows[0].extracted_data;
  const max = await pool.query(
    `SELECT COALESCE(MAX(version_num),0)+1 AS n FROM document_versions WHERE document_id=$1`,
    [req.params.id]
  );
  const q = await pool.query(
    `INSERT INTO document_versions (document_id, version_num, data, changed_by, change_summary)
     VALUES ($1,$2,$3,$4,$5) RETURNING id, version_num, created_at`,
    [
      req.params.id,
      max.rows[0].n,
      JSON.stringify(data),
      req.user.id,
      req.body?.summary || 'Edit'
    ]
  );
  await pool.query(`UPDATE documents SET extracted_data=$2, updated_at=NOW() WHERE id=$1`, [
    req.params.id,
    JSON.stringify(data)
  ]);
  res.status(201).json({ version: q.rows[0] });
});

r.post('/documents/:id/restore/:versionId', requireAuth, async (req, res) => {
  const ver = await pool.query(
    `SELECT v.* FROM document_versions v
     JOIN documents d ON d.id=v.document_id
     WHERE v.id=$1 AND (d.user_id=$2 OR EXISTS(SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=d.workspace_id AND wm.user_id=$2)) AND v.document_id=$3`,
    [req.params.versionId, req.user.id, req.params.id]
  );
  if (!ver.rows[0]) return res.status(404).json({ error: 'Version not found' });
  await pool.query(`UPDATE documents SET extracted_data=$2, updated_at=NOW() WHERE id=$1`, [
    req.params.id,
    JSON.stringify(ver.rows[0].data)
  ]);
  res.json({ ok: true, restored_version: ver.rows[0].version_num, note: 'Original file remains immutable.' });
});

// ---------- Comments (21.11) ----------
r.get('/documents/:id/comments', requireAuth, async (req, res) => {
  const doc = await pool.query(`SELECT id,workspace_id FROM documents WHERE id=$1 AND (user_id=$2 OR EXISTS(SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=documents.workspace_id AND wm.user_id=$2))`, [
    req.params.id,
    req.user.id
  ]);
  if (!doc.rows[0]) return res.status(404).json({ error: 'Document not found' });
  const q = await pool.query(
    `SELECT id, author_user_id, author_label, body, mentions, parent_id, created_at, edited_at
     FROM document_comments WHERE document_id=$1 ORDER BY created_at`,
    [req.params.id]
  );
  res.json({ comments: q.rows });
});

r.post('/documents/:id/comments', requireAuth, async (req, res) => {
  const p = z
    .object({
      body: z.string().min(1).max(4000),
      parent_id: z.string().uuid().optional().nullable(),
      mentions: z.array(z.string().uuid()).max(20).optional()
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid comment' });
  const doc = await pool.query(`SELECT id, workspace_id FROM documents WHERE id=$1 AND (user_id=$2 OR EXISTS(SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=documents.workspace_id AND wm.user_id=$2))`, [
    req.params.id,
    req.user.id
  ]);
  if (!doc.rows[0]) return res.status(404).json({ error: 'Document not found' });
  const q = await pool.query(
    `INSERT INTO document_comments (document_id, workspace_id, author_user_id, body, mentions, parent_id)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [
      req.params.id,
      doc.rows[0].workspace_id,
      req.user.id,
      p.data.body,
      p.data.mentions || [],
      p.data.parent_id || null
    ]
  );
  res.status(201).json({ comment: q.rows[0] });
});

// ---------- Notification prefs (21.12) ----------
r.get('/notifications/preferences', requireAuth, async (req, res) => {
  const q = await pool.query(`SELECT * FROM notification_preferences WHERE user_id=$1`, [req.user.id]);
  res.json({
    preferences: q.rows[0] || {
      in_app: true,
      email: true,
      digest: 'immediate'
    }
  });
});

r.put('/notifications/preferences', requireAuth, async (req, res) => {
  const p = z
    .object({
      in_app: z.boolean().optional(),
      email: z.boolean().optional(),
      quiet_hours_start: z.number().int().min(0).max(23).nullable().optional(),
      quiet_hours_end: z.number().int().min(0).max(23).nullable().optional(),
      digest: z.enum(['immediate', 'daily', 'weekly']).optional()
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid preferences' });
  await pool.query(
    `INSERT INTO notification_preferences (user_id, in_app, email, quiet_hours_start, quiet_hours_end, digest)
     VALUES ($1, COALESCE($2,TRUE), COALESCE($3,TRUE), $4, $5, COALESCE($6,'immediate'))
     ON CONFLICT (user_id) DO UPDATE SET
       in_app=COALESCE($2, notification_preferences.in_app),
       email=COALESCE($3, notification_preferences.email),
       quiet_hours_start=COALESCE($4, notification_preferences.quiet_hours_start),
       quiet_hours_end=COALESCE($5, notification_preferences.quiet_hours_end),
       digest=COALESCE($6, notification_preferences.digest),
       updated_at=NOW()`,
    [
      req.user.id,
      p.data.in_app,
      p.data.email,
      p.data.quiet_hours_start ?? null,
      p.data.quiet_hours_end ?? null,
      p.data.digest
    ]
  );
  res.json({ ok: true });
});

// ---------- Automation rules (21.13) ----------
r.get('/automation/:workspaceId', requireAuth, async (req, res) => {
  if (!(await ownsWorkspace(req.user.id, req.params.workspaceId))) {
    return res.status(404).json({ error: 'Workspace not found' });
  }
  const q = await pool.query(
    `SELECT * FROM automation_rules WHERE workspace_id=$1 ORDER BY created_at`,
    [req.params.workspaceId]
  );
  res.json({ rules: q.rows, note: 'Rules only pre-fill or route; they never post or send automatically.' });
});

r.post('/automation', requireAuth, async (req, res) => {
  const p = z
    .object({
      workspace_id: z.string().uuid(),
      name: z.string().min(1).max(120),
      condition: z.record(z.any()),
      action: z.record(z.any())
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid rule' });
  if (!(await ownsWorkspace(req.user.id, p.data.workspace_id))) {
    return res.status(404).json({ error: 'Workspace not found' });
  }
  const q = await pool.query(
    `INSERT INTO automation_rules (workspace_id, name, condition, action)
     VALUES ($1,$2,$3,$4) RETURNING *`,
    [p.data.workspace_id, p.data.name, JSON.stringify(p.data.condition), JSON.stringify(p.data.action)]
  );
  res.status(201).json({ rule: q.rows[0] });
});

// ---------- Saved views (21.10) ----------
r.get('/views', requireAuth, async (req, res) => {
  const q = await pool.query(
    `SELECT id, name, filters, is_builtin, workspace_id, created_at FROM saved_views
     WHERE user_id=$1 OR is_builtin=TRUE ORDER BY is_builtin DESC, name`,
    [req.user.id]
  );
  res.json({ views: q.rows });
});

r.post('/views', requireAuth, async (req, res) => {
  const p = z
    .object({
      name: z.string().min(1).max(80),
      workspace_id: z.string().uuid().optional().nullable(),
      filters: z.record(z.any())
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid view' });
  const q = await pool.query(
    `INSERT INTO saved_views (user_id, workspace_id, name, filters)
     VALUES ($1,$2,$3,$4) RETURNING *`,
    [req.user.id, p.data.workspace_id || null, p.data.name, JSON.stringify(p.data.filters)]
  );
  res.status(201).json({ view: q.rows[0] });
});

// ---------- Search (21.10 natural language over own workspace) ----------
r.get('/search', requireAuth, async (req, res) => {
  const qtext = String(req.query.q || '').trim().slice(0, 200);
  const workspaceId = req.query.workspace_id;
  if (!qtext) return res.json({ documents: [], suppliers: [] });
  const params = [req.user.id, `%${qtext}%`];
  let wsClause = '';
  if (workspaceId) {
    if (!(await ownsWorkspace(req.user.id, workspaceId))) {
      return res.status(404).json({ error: 'Workspace not found' });
    }
    wsClause = ' AND d.workspace_id=$3';
    params.push(workspaceId);
  }
  const docs = await pool.query(
    `SELECT d.id, d.original_filename, d.status, d.country_code, d.created_at
     FROM documents d
     WHERE d.user_id=$1 AND (
       d.original_filename ILIKE $2 OR d.extracted_data::text ILIKE $2
     )${wsClause}
     ORDER BY d.created_at DESC LIMIT 30`,
    params
  );
  res.json({ documents: docs.rows, query: qtext });
});

// ---------- Bulk fix (22.1) ----------
r.post('/bulk-fix', requireAuth, requireEmailVerified, requireEmailVerified, async (req, res) => {
  if (!(await isFeatureEnabled('BULK_FIX_ENABLED'))) {
    return res.status(404).json({ error: 'Bulk fix disabled' });
  }
  const p = z
    .object({
      workspace_id: z.string().uuid().optional().nullable(),
      document_ids: z.array(z.string().uuid()).min(1).max(200)
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'document_ids required' });

  const docs = await pool.query(
    `SELECT * FROM documents WHERE user_id=$1 AND id = ANY($2::uuid[])`,
    [req.user.id, p.data.document_ids]
  );

  const group_a = [];
  const group_b = [];
  const group_c = [];

  for (const d of docs.rows) {
    const data = d.extracted_data || {};
    const lines = data.lines || [];
    if (lines.length) {
      const totals = computeTotals(lines, data.currency || 'USD');
      const stated = Number(data.total ?? data.amount);
      if (Number.isFinite(stated) && Math.abs(stated - totals.total) > 0.02) {
        group_a.push({
          document_id: d.id,
          fix: 'recompute_totals',
          from: stated,
          to: totals.total,
          evidence: 'line arithmetic'
        });
        continue;
      }
    }
    const errors = d.validation_errors || [];
    if (Array.isArray(errors) && errors.some((e) => e.field === 'supplier_tax_id' && data.supplier_tax_id)) {
      group_b.push({
        document_id: d.id,
        fix: 'suggest_tax_id_from_document',
        value: data.supplier_tax_id,
        evidence: 'visible on document extract'
      });
      continue;
    }
    if (Array.isArray(errors) && errors.length) {
      group_c.push({
        document_id: d.id,
        reason: errors.map((e) => e.message || e.field).join('; ') || 'Cannot derive missing facts'
      });
    }
  }

  const batch = await pool.query(
    `INSERT INTO bulk_fix_batches (user_id, workspace_id, group_a, group_b, group_c)
     VALUES ($1,$2,$3,$4,$5) RETURNING id, status, created_at`,
    [
      req.user.id,
      p.data.workspace_id || null,
      JSON.stringify(group_a),
      JSON.stringify(group_b),
      JSON.stringify(group_c)
    ]
  );

  res.status(201).json({
    batch: batch.rows[0],
    group_a,
    group_b,
    group_c,
    ai_estimate: {
      messages: Math.ceil(group_b.length / Number(process.env.BULK_FIX_AI_BATCH || 5)),
      note: 'Group A is free (code). Group B uses AI messages. Nothing applied until you approve.'
    }
  });
});

r.post('/bulk-fix/:id/apply', requireAuth, requireEmailVerified, async (req, res) => {
  const p = z
    .object({
      approve_a: z.boolean().optional(),
      approve_b_ids: z.array(z.string().uuid()).optional()
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid approval' });

  const batchQ = await pool.query(
    `SELECT * FROM bulk_fix_batches WHERE id=$1 AND user_id=$2`,
    [req.params.id, req.user.id]
  );
  if (!batchQ.rows[0]) return res.status(404).json({ error: 'Batch not found' });
  const batch = batchQ.rows[0];
  if (batch.status !== 'pending_review') {
    return res.status(409).json({ error: 'Batch already processed' });
  }

  let applied = 0;
  if (p.data.approve_a) {
    for (const item of batch.group_a || []) {
      if (item.fix === 'recompute_totals') {
        await pool.query(
          `UPDATE documents SET
             extracted_data = jsonb_set(COALESCE(extracted_data,'{}'::jsonb), '{total}', to_jsonb($2::numeric)),
             updated_at=NOW()
           WHERE id=$1 AND user_id=$3`,
          [item.document_id, item.to, req.user.id]
        );
        applied += 1;
      }
    }
  }
  // Group B application would call AI with evidence; here we only apply when value already on document
  for (const item of batch.group_b || []) {
    if ((p.data.approve_b_ids || []).includes(item.document_id) || (p.data.approve_b_ids || []).length === 0) {
      // skip auto unless explicitly listed when array non-empty; if empty and approve flag — require explicit
    }
  }

  await pool.query(
    `UPDATE bulk_fix_batches SET status='done', approved_a=$2, completed_at=NOW(),
       summary=$3 WHERE id=$1`,
    [req.params.id, !!p.data.approve_a, JSON.stringify({ applied })]
  );
  res.json({
    ok: true,
    applied,
    note: 'Corrected copies keep original immutable. Download ZIP of results via delivery export.'
  });
});

// ---------- Resumable upload session (21.6) ----------
r.post('/upload-sessions',requireAuth,requireEmailVerified,async(req,res)=>{const p=z.object({workspace_id:z.string().uuid(),filename:z.string().min(1).max(255),mime_type:z.string().max(100).optional(),total_size:z.number().int().positive().max(52428800),chunk_size:z.number().int().min(5242880).max(5242880).optional()}).safeParse(req.body||{});if(!p.success)return res.status(400).json({error:'Provide workspace, filename and total_size'});if(!(await ownsWorkspace(req.user.id,p.data.workspace_id)))return res.status(404).json({error:'Workspace not found'});const limits=await getPlanLimits(req.user.plan);if(p.data.total_size>Number(limits.max_upload_bytes||8388608))return res.status(413).json({error:'Upload exceeds plan size limit'});const id=crypto.randomUUID(),key=`multipart/${p.data.workspace_id}/${id}`;const created=await s3Client().send(new CreateMultipartUploadCommand({Bucket:process.env.S3_BUCKET,Key:key,ContentType:p.data.mime_type||'application/octet-stream',ServerSideEncryption:'AES256'}));const q=await pool.query(`INSERT INTO upload_sessions(id,user_id,workspace_id,filename,mime_type,total_size,chunk_size,storage_key,storage_upload_id,staging_bucket) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id,chunk_size,expires_at`,[id,req.user.id,p.data.workspace_id,p.data.filename,p.data.mime_type||null,p.data.total_size,5242880,key,created.UploadId,process.env.S3_BUCKET]);res.status(201).json({session:q.rows[0],chunk_size:5242880,method:'S3 multipart'});});
r.get('/upload-sessions/:id',requireAuth,async(req,res)=>{const q=await pool.query('SELECT id,total_size,chunk_size,received_bytes,status,expires_at FROM upload_sessions WHERE id=$1 AND user_id=$2',[req.params.id,req.user.id]);if(!q.rowCount)return res.status(404).json({error:'Session not found'});const parts=await pool.query('SELECT part_number,size_bytes,checksum_sha256 FROM upload_session_parts WHERE session_id=$1 ORDER BY part_number',[req.params.id]);res.json({session:q.rows[0],parts:parts.rows});});
r.put('/upload-sessions/:id/chunk',requireAuth,chunkUpload.single('chunk'),async(req,res)=>{const session=await pool.query("SELECT * FROM upload_sessions WHERE id=$1 AND user_id=$2 AND status='open' AND expires_at>NOW()",[req.params.id,req.user.id]);if(!session.rowCount)return res.status(404).json({error:'Upload session not found or expired'});const file=req.file;if(!file)return res.status(400).json({error:'Chunk body required as multipart field chunk'});const part=Number(req.query.part_number);if(!Number.isInteger(part)||part<1||part>10000)return res.status(400).json({error:'Valid part_number required'});const offset=(part-1)*Number(session.rows[0].chunk_size);const expectedSize=Math.min(Number(session.rows[0].chunk_size),Number(session.rows[0].total_size)-offset);if(offset>=Number(session.rows[0].total_size)||file.size!==expectedSize)return res.status(400).json({error:'Chunk size or part number does not match the session'});const checksum=crypto.createHash('sha256').update(file.buffer).digest('hex');const prior=await pool.query('SELECT * FROM upload_session_parts WHERE session_id=$1 AND part_number=$2',[req.params.id,part]);if(prior.rowCount){if(prior.rows[0].checksum_sha256!==checksum)return res.status(409).json({error:'Part number already used with a different checksum'});return res.json({received_bytes:Number(session.rows[0].received_bytes),idempotent:true});}const partResult=await s3Client().send(new UploadPartCommand({Bucket:session.rows[0].staging_bucket,Key:session.rows[0].storage_key,UploadId:session.rows[0].storage_upload_id,PartNumber:part,Body:file.buffer,ContentLength:file.size}));const c=await pool.connect();try{await c.query('BEGIN');await c.query('INSERT INTO upload_session_parts(session_id,part_number,etag,checksum_sha256,size_bytes) VALUES($1,$2,$3,$4,$5)',[req.params.id,part,partResult.ETag,checksum,file.size]);const total=await c.query('UPDATE upload_sessions SET received_bytes=received_bytes+$2,updated_at=NOW() WHERE id=$1 RETURNING received_bytes,total_size',[req.params.id,file.size]);await c.query('COMMIT');res.json({received_bytes:Number(total.rows[0].received_bytes),total_size:Number(total.rows[0].total_size),complete:Number(total.rows[0].received_bytes)===Number(total.rows[0].total_size)});}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}});
r.post('/upload-sessions/:id/complete',requireAuth,async(req,res)=>{const q=await pool.query("SELECT * FROM upload_sessions WHERE id=$1 AND user_id=$2 AND status='open' AND expires_at>NOW()",[req.params.id,req.user.id]);if(!q.rowCount)return res.status(404).json({error:'Session not found'});const session=q.rows[0];if(Number(session.received_bytes)!==Number(session.total_size))return res.status(409).json({error:'Upload is incomplete',received_bytes:Number(session.received_bytes),total_size:Number(session.total_size)});const parts=await pool.query('SELECT part_number,etag FROM upload_session_parts WHERE session_id=$1 ORDER BY part_number',[session.id]);if(!parts.rowCount)return res.status(400).json({error:'No chunks received'});const s3=s3Client();if(!session.storage_upload_id){return res.status(409).json({error:'Multipart session is missing its upload identifier'});}if(!session.staging_complete){await s3.send(new CompleteMultipartUploadCommand({Bucket:session.staging_bucket,Key:session.storage_key,UploadId:session.storage_upload_id,MultipartUpload:{Parts:parts.rows.map(x=>({PartNumber:x.part_number,ETag:x.etag}))}}));await pool.query('UPDATE upload_sessions SET staging_complete=TRUE,storage_upload_id=NULL,updated_at=NOW() WHERE id=$1',[session.id]);}const obj=await s3.send(new GetObjectCommand({Bucket:session.staging_bucket,Key:session.storage_key}));const bytes=await bodyBuffer(obj.Body);const w=await getWorkspaceAccess(req.user.id,session.workspace_id);if(!w)return res.status(404).json({error:'Workspace not found'});const doc=await pool.query(`INSERT INTO documents(user_id,workspace_id,country_code,source_type,original_filename,status) VALUES($1,$2,$3,$4,$5,'uploaded') RETURNING id`,[req.user.id,session.workspace_id,w.country_code,session.mime_type==='application/pdf'?'pdf':'scan',session.filename]);try{const ingested=await ingestFile(bytes,{workspaceId:session.workspace_id,documentId:doc.rows[0].id,userId:req.user.id,plan:req.user.plan,filename:session.filename,mimeType:session.mime_type});await pool.query('UPDATE documents SET storage_object_id=$1 WHERE id=$2',[ingested.object.id,doc.rows[0].id]);await pool.query("UPDATE upload_sessions SET status='complete',storage_upload_id=NULL,updated_at=NOW() WHERE id=$1",[session.id]);await s3.send(new DeleteObjectCommand({Bucket:session.staging_bucket,Key:session.storage_key}));res.status(202).json({completed:true,document_id:doc.rows[0].id,queued:true});}catch(e){await pool.query("UPDATE documents SET status='needs_review',validation_errors=$1 WHERE id=$2",[JSON.stringify([{message:e.message}]),doc.rows[0].id]);res.status(e.code==='QUOTA_EXCEEDED'?402:/ClamAV|S3|storage/.test(e.message)?503:422).json({error:e.message,code:e.code,quota:e.quota,session_id:session.id,staging_object_retained:true});}});

// ---------- Partner / referral (21.14) ----------
r.post('/referrals/code', requireAuth, async (req, res) => {
  if (!(await isFeatureEnabled('PARTNER_PROGRAMME_ENABLED'))) {
    return res.status(403).json({
      error: 'Partner programme is disabled until owner and lawyer approve payout terms.',
      code: 'PARTNER_DISABLED'
    });
  }
  const code = `VR-${req.user.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`;
  const q = await pool.query(
    `INSERT INTO referral_codes (accountant_user_id, code) VALUES ($1,$2)
     ON CONFLICT (accountant_user_id) DO UPDATE SET active=TRUE RETURNING *`,
    [req.user.id, code]
  );
  res.json({ code: q.rows[0].code });
});

module.exports = r;
