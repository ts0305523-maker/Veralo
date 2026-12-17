const r = require('express').Router();
const { requireAuth, requireEmailVerified } = require('../middleware/auth');
const { pool } = require('../db');
const { z } = require('zod');
const { getPlanLimits } = require('../services/plans');
const { writeAudit } = require('../services/audit');
const { getWorkspaceAccess } = require('../services/workspace-access');

r.get('/', requireAuth, async (req, res) => {
  const q = await pool.query(
    `SELECT w.*, (SELECT COUNT(*) FROM documents d WHERE d.workspace_id = w.id) AS document_count
     FROM workspaces w LEFT JOIN workspace_members wm ON wm.workspace_id=w.id WHERE (w.owner_user_id=$1 OR wm.user_id=$1) GROUP BY w.id ORDER BY w.created_at DESC`,
    [req.user.id]
  );
  res.json({ workspaces: q.rows });
});

r.post('/', requireAuth, requireEmailVerified, async (req, res) => {
  const schema = z.object({
    name: z.string().min(1).max(120),
    country_code: z.string().length(2),
    client_ref: z.string().max(100).optional(),
    notes: z.string().max(1000).optional()
  });
  const p = schema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: 'Invalid workspace data' });
  const limits=await getPlanLimits(req.user.plan);
  const count=await pool.query('SELECT COUNT(*)::int n FROM workspaces WHERE owner_user_id=$1',[req.user.id]);
  if(Number(limits.workspaces??1)>=0 && Number(count.rows[0].n)>=Number(limits.workspaces??1)+Math.max(0,Number(limits.overage_cap||0))) return res.status(402).json({error:'Workspace limit reached',code:'WORKSPACE_LIMIT_REACHED'});
  const pack = await pool.query('SELECT code FROM country_packs WHERE code=$1 AND active=TRUE',[p.data.country_code.toUpperCase()]);
  if (!pack.rows[0]) return res.status(400).json({ error: 'This country pack is not active. Draft packs are not approved for invoice validation.' });
  const q = await pool.query(
    `INSERT INTO workspaces(owner_user_id, name, country_code, client_ref, notes)
     VALUES($1,$2,$3,$4,$5) RETURNING *`,
    [req.user.id, p.data.name, p.data.country_code.toUpperCase(), p.data.client_ref || null, p.data.notes || null]
  );
  let org=await pool.query('SELECT id FROM organisations WHERE owner_user_id=$1 ORDER BY created_at LIMIT 1',[req.user.id]);
  if(!org.rowCount){org=await pool.query('INSERT INTO organisations(name,owner_user_id,plan_id) VALUES($1,$2,$3) RETURNING id',[`Organisation of ${req.user.email}`,req.user.id,req.user.plan]);await pool.query("INSERT INTO organisation_members(organisation_id,user_id,role) VALUES($1,$2,'owner') ON CONFLICT DO NOTHING",[org.rows[0].id,req.user.id]);}
  await pool.query('UPDATE workspaces SET organisation_id=$1 WHERE id=$2',[org.rows[0].id,q.rows[0].id]);
  await pool.query("INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'owner') ON CONFLICT DO NOTHING",[q.rows[0].id,req.user.id]);
  await pool.query(`INSERT INTO workspace_members(workspace_id,user_id,role) SELECT $1,user_id,CASE role WHEN 'admin' THEN 'admin' WHEN 'accountant' THEN 'accountant' WHEN 'reviewer' THEN 'reviewer' ELSE 'viewer' END FROM organisation_members WHERE organisation_id=$2 AND user_id<>$3 ON CONFLICT(workspace_id,user_id) DO NOTHING`,[q.rows[0].id,org.rows[0].id,req.user.id]);
  await writeAudit({organisationId:org.rows[0].id,workspaceId:q.rows[0].id,actorUserId:req.user.id,action:'workspace_created',entityType:'workspace',entityId:q.rows[0].id,req});
  res.status(201).json({ workspace: q.rows[0] });
});


r.patch('/:id', requireAuth, async (req, res) => {
  if (!z.string().uuid().safeParse(req.params.id).success)
    return res.status(400).json({ error: 'Invalid workspace ID' });
  const p = z.object({
    name: z.string().min(1).max(120).optional(),
    client_ref: z.string().max(100).nullable().optional(),
    notes: z.string().max(1000).nullable().optional()
  }).refine(v => Object.keys(v).length > 0).safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid workspace update' });
  const v = p.data;
  const q = await pool.query(
    `UPDATE workspaces SET name=COALESCE($1,name),
       client_ref=CASE WHEN $2 THEN $3 ELSE client_ref END,
       notes=CASE WHEN $4 THEN $5 ELSE notes END,
       updated_at=NOW()
     WHERE id=$6 AND (owner_user_id=$7 OR EXISTS(SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=workspaces.id AND wm.user_id=$7 AND wm.role IN ('owner','admin','accountant'))) RETURNING *`,
    [v.name || null, Object.hasOwn(v,'client_ref'), v.client_ref ?? null,
      Object.hasOwn(v,'notes'), v.notes ?? null, req.params.id, req.user.id]
  );
  if (!q.rows[0]) return res.status(404).json({ error: 'Workspace not found' });
  res.json({ workspace: q.rows[0] });
});

module.exports = r;
