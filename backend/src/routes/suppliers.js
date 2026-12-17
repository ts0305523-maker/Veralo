const r = require('express').Router();
const { z } = require('zod');
const { requireAuth } = require('../middleware/auth');
const { pool } = require('../db');
const { getWorkspaceAccess } = require('../services/workspace-access');
const {
  findSupplier,
  upsertSupplier,
  checkBankChange,
  acknowledgeBankChange
} = require('../services/supplier-memory');

async function ownsWorkspace(userId, workspaceId) {
  return Boolean(await getWorkspaceAccess(userId,workspaceId));
}

r.get('/', requireAuth, async (req, res) => {
  const workspaceId = req.query.workspace_id;
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id required' });
  if (!(await ownsWorkspace(req.user.id, workspaceId))) return res.status(404).json({ error: 'Workspace not found' });
  const q = await pool.query(
    `SELECT id, canonical_name, name_variants, tax_id, default_category, default_account,
            default_tax_code, bank_account_masked, last_seen_at, updated_at
     FROM supplier_memory WHERE workspace_id=$1 ORDER BY canonical_name`,
    [workspaceId]
  );
  res.json({ suppliers: q.rows });
});

r.post('/', requireAuth, async (req, res) => {
  const p = z
    .object({
      workspace_id: z.string().uuid(),
      name: z.string().min(1).max(200),
      tax_id: z.string().max(80).optional().nullable(),
      default_category: z.string().max(80).optional().nullable(),
      default_account: z.string().max(80).optional().nullable(),
      default_tax_code: z.string().max(40).optional().nullable(),
      bank_account: z.string().max(80).optional().nullable()
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid supplier' });
  if (!(await ownsWorkspace(req.user.id, p.data.workspace_id))) {
    return res.status(404).json({ error: 'Workspace not found' });
  }
  const access=await getWorkspaceAccess(req.user.id,p.data.workspace_id);if(!['owner','admin','accountant'].includes(access?.role))return res.status(403).json({error:'Workspace accountant or manager role required'});
  const row = await upsertSupplier(p.data.workspace_id, p.data);
  res.status(201).json({
    supplier: {
      id: row.id,
      canonical_name: row.canonical_name,
      tax_id: row.tax_id,
      bank_account_masked: row.bank_account_masked
    }
  });
});

r.post('/bank-check', requireAuth, async (req, res) => {
  const p = z
    .object({
      workspace_id: z.string().uuid(),
      document_id: z.string().uuid(),
      supplier_name: z.string().optional().nullable(),
      supplier_tax_id: z.string().optional().nullable(),
      bank_account: z.string().min(4).max(80)
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid payload' });
  if (!(await ownsWorkspace(req.user.id, p.data.workspace_id))) {
    return res.status(404).json({ error: 'Workspace not found' });
  }
  const result = await checkBankChange(
    p.data.workspace_id,
    p.data.document_id,
    p.data.supplier_name,
    p.data.supplier_tax_id,
    p.data.bank_account
  );
  res.json(result);
});

r.post('/bank-ack', requireAuth, async (req, res) => {
  const p = z
    .object({
      document_id: z.string().uuid(),
      supplier_memory_id: z.string().uuid().optional().nullable(),
      previous_masked: z.string().optional().nullable(),
      new_masked: z.string().optional().nullable(),
      note: z.string().max(500).optional().nullable()
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid payload' });
  await acknowledgeBankChange(
    req.user.id,
    p.data.document_id,
    p.data.supplier_memory_id,
    p.data.note,
    p.data.previous_masked,
    p.data.new_masked
  );
  res.json({
    ok: true,
    message: 'Acknowledgement recorded. Export/sync may proceed. Decision is audit-logged.'
  });
});

r.get('/suggest', requireAuth, async (req, res) => {
  const workspaceId = req.query.workspace_id;
  const name = req.query.name;
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id required' });
  if (!(await ownsWorkspace(req.user.id, workspaceId))) return res.status(404).json({ error: 'Workspace not found' });
  const supplier = await findSupplier(workspaceId, { name, taxId: req.query.tax_id });
  if (!supplier) return res.json({ suggestion: null });
  res.json({
    suggestion: {
      id: supplier.id,
      name: supplier.canonical_name,
      tax_id: supplier.tax_id,
      default_category: supplier.default_category,
      default_account: supplier.default_account,
      default_tax_code: supplier.default_tax_code,
      bank_account_masked: supplier.bank_account_masked
    },
    note: 'Suggestions pre-fill only. Nothing is posted without user approval.'
  });
});

module.exports = r;
