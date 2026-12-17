/**
 * Standard Invoice Maker API (spec section 20).
 * Government e-invoicing outputs are NOT available in v4.0.
 */
const r = require('express').Router();
const { z } = require('zod');
const { requireAuth, requireEmailVerified } = require('../middleware/auth');
const { pool } = require('../db');
const {
  createDraft,
  updateDraft,
  issueInvoice,
  canIssue,
  getMandateInfo,
  computeTotals
} = require('../services/invoice-maker');
const { consume, incrementUsage, normalizePlan, isFeatureEnabled } = require('../services/plans');
const { getWorkspaceAccess } = require('../services/workspace-access');

async function assertWorkspace(userId, workspaceId) {
  return await getWorkspaceAccess(userId,workspaceId);
}

const lineSchema = z.object({
  description: z.string().min(1).max(500),
  quantity: z.number().finite(),
  unit: z.string().max(40).optional(),
  unit_price: z.number().finite(),
  discount: z.number().finite().optional(),
  tax_rate: z.number().finite().optional().nullable(),
  tax_category: z.string().max(40).optional().nullable()
});

const draftSchema = z.object({
  workspace_id: z.string().uuid(),
  country_code: z.string().min(2).max(8),
  doc_type: z.enum(['invoice', 'credit_note', 'proforma']).optional(),
  currency: z.string().min(3).max(3).optional(),
  language: z.string().min(2).max(8).optional(),
  seller: z.record(z.any()).optional(),
  buyer: z.record(z.any()).optional(),
  lines: z.array(lineSchema).optional(),
  issue_date: z.string().optional().nullable(),
  due_date: z.string().optional().nullable(),
  notes: z.string().max(4000).optional().nullable(),
  payment_terms: z.string().max(500).optional().nullable(),
  series_code: z.string().max(40).optional(),
  tax_flags: z.record(z.any()).optional(),
  fx: z.object({rate:z.number().positive().max(1e12),source:z.string().min(1).max(300),date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),base_currency:z.string().length(3).optional(),quote_currency:z.string().length(3).optional()}).optional().nullable()
});

r.get('/feature-status', requireAuth, async (req, res) => {
  const gov = await isFeatureEnabled('GOV_EINVOICING_ENABLED');
  const waitlist = await isFeatureEnabled('GOV_WAITLIST_ENABLED');
  res.json({
    gov_einvoicing_enabled: gov,
    gov_waitlist_enabled: waitlist,
    message: gov
      ? 'Government e-invoicing features are enabled.'
      : 'Government e-invoicing is not available yet. Coming in the next update. Standard invoices only.'
  });
});

r.get('/mandate/:countryCode', requireAuth, async (req, res) => {
  const info = await getMandateInfo(req.params.countryCode.toUpperCase());
  const gate = await canIssue(req.params.countryCode.toUpperCase(), false);
  res.json({
    ...info,
    issue_allowed: gate.allowed,
    needs_ack: !!gate.needs_ack,
    reason: gate.reason || null,
    banner: gate.banner || null,
    gov_einvoicing_enabled: await isFeatureEnabled('GOV_EINVOICING_ENABLED')
  });
});

r.post('/preview-totals', requireAuth, async (req, res) => {
  const lines = Array.isArray(req.body?.lines) ? req.body.lines : [];
  const currency = req.body?.currency || 'USD';
  res.json(computeTotals(lines, currency));
});

r.get('/', requireAuth, async (req, res) => {
  const workspaceId = req.query.workspace_id;
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id required' });
  const ws = await assertWorkspace(req.user.id, workspaceId);
  if (!ws) return res.status(404).json({ error: 'Workspace not found' });
  const q = await pool.query(
    `SELECT id, workspace_id, country_code, doc_type, status, series_code, invoice_number,
            issue_date, due_date, currency, language, totals, issued_at, created_at, updated_at
     FROM issued_invoices
     WHERE workspace_id = $1
     ORDER BY created_at DESC
     LIMIT 200`,
    [workspaceId]
  );
  res.json({ invoices: q.rows });
});

r.get('/:id', requireAuth, async (req, res) => {
  const q = await pool.query(
    `SELECT * FROM issued_invoices WHERE id = $1 AND (user_id=$2 OR EXISTS(SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=issued_invoices.workspace_id AND wm.user_id=$2))`,
    [req.params.id, req.user.id]
  );
  if (!q.rows[0]) return res.status(404).json({ error: 'Invoice not found' });
  res.json({ invoice: q.rows[0] });
});

r.post('/', requireAuth, async (req, res) => {
  const parsed = draftSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: 'Invalid payload', details: parsed.error.flatten() });
  const data = parsed.data;
  const ws = await assertWorkspace(req.user.id, data.workspace_id);
  if (!ws) return res.status(404).json({ error: 'Workspace not found' });
  if(!['owner','admin','accountant'].includes(ws.role))return res.status(403).json({error:'Workspace accountant or manager role required'});

  // Drafts do not count toward quota (spec 20.14 / 22.2)
  const inv = await createDraft(req.user.id, data.workspace_id, data);
  res.status(201).json({
    invoice: inv,
    note: 'Draft created. Issuing assigns a number and counts toward your created-invoice quota.'
  });
});

r.patch('/:id', requireAuth, async (req, res) => {
  const result = await updateDraft(req.user.id, req.params.id, req.body || {});
  if (result.error === 'not_found') return res.status(404).json({ error: 'Invoice not found' });
  if (result.error === 'immutable') return res.status(409).json({ error: result.message });
  res.json({ invoice: result.invoice });
});

r.post('/:id/issue', requireAuth, requireEmailVerified, async (req, res) => {
  const plan = normalizePlan(req.user.plan);
  const quota = await consume(req.user.id, plan, 'created_invoices', 1);
  if (!quota.ok) return res.status(402).json({ error: 'Monthly invoice quota exceeded', ...quota });

  const mandate_ack = !!(req.body && req.body.mandate_ack);
  let result;
  try { result = await issueInvoice(req.user.id, req.params.id, { mandate_ack }); }
  catch (error) { await incrementUsage(req.user.id, 'created_invoices', -1); throw error; }
  if (result.error) await incrementUsage(req.user.id, 'created_invoices', -1);
  if (result.error === 'not_found') return res.status(404).json({ error: 'Invoice not found' });
  if (result.error === 'already_issued') return res.status(409).json({ error: 'Already issued' });
  if (result.error === 'validation') return res.status(400).json({ error: result.message });
  if (result.error === 'mandate_blocked') return res.status(403).json({
    error: result.reason, needs_ack: !!result.needs_ack, mandate: result.mandate, banner: result.banner || null,
    gov_einvoicing: 'Government e-invoicing is not available yet. Coming in the next update.'
  });

  res.json({
    invoice: result.invoice,
    mandate: result.mandate,
    disclaimer:
      'VERALO is a validation and preparation aid, not tax, legal or accounting advice. You are the issuer and responsible for invoice content.'
  });
});

r.post('/:id/cancel', requireAuth, async (req, res) => {
  const q = await pool.query(
    `UPDATE issued_invoices SET status = 'cancelled', cancelled_at = NOW(), updated_at = NOW()
     WHERE id = $1 AND user_id = $2 AND status = 'issued'
     RETURNING id, status, invoice_number`,
    [req.params.id, req.user.id]
  );
  if (!q.rows[0]) return res.status(404).json({ error: 'Issued invoice not found or already cancelled' });
  res.json({
    invoice: q.rows[0],
    note: 'Cancelled invoices stay on record. Numbers are never reused. Prefer a credit note for tax corrections.'
  });
});

// Customers
r.get('/meta/customers', requireAuth, async (req, res) => {
  const workspaceId = req.query.workspace_id;
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id required' });
  const ws = await assertWorkspace(req.user.id, workspaceId);
  if (!ws) return res.status(404).json({ error: 'Workspace not found' });
  const q = await pool.query(
    `SELECT id, name, tax_id, address, email, country_code FROM invoice_customers WHERE workspace_id = $1 ORDER BY name`,
    [workspaceId]
  );
  res.json({ customers: q.rows });
});

r.post('/meta/customers', requireAuth, async (req, res) => {
  const p = z
    .object({
      workspace_id: z.string().uuid(),
      name: z.string().min(1).max(200),
      tax_id: z.string().max(80).optional().nullable(),
      address: z.record(z.any()).optional(),
      email: z.string().email().optional().nullable(),
      country_code: z.string().max(8).optional().nullable()
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid customer' });
  const ws = await assertWorkspace(req.user.id, p.data.workspace_id);
  if (!ws) return res.status(404).json({ error: 'Workspace not found' });
  const q = await pool.query(
    `INSERT INTO invoice_customers (workspace_id, name, tax_id, address, email, country_code)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [
      p.data.workspace_id,
      p.data.name,
      p.data.tax_id || null,
      JSON.stringify(p.data.address || {}),
      p.data.email || null,
      p.data.country_code || null
    ]
  );
  res.status(201).json({ customer: q.rows[0] });
});

// Waitlist for government e-invoicing (never takes payment)
r.post('/gov-waitlist', requireAuth, async (req, res) => {
  const enabled = await isFeatureEnabled('GOV_WAITLIST_ENABLED');
  if (!enabled) return res.status(404).json({ error: 'Waitlist is not enabled' });
  const p = z
    .object({
      country_code: z.string().min(2).max(8),
      contact_consent: z.boolean(),
      price_answer: z.string().max(40).optional().nullable()
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid waitlist entry' });
  if (!p.data.contact_consent) return res.status(400).json({ error: 'Consent required' });
  await pool.query(
    `INSERT INTO gov_waitlist (country_code, org_id, user_id, contact_email, contact_consent, price_answer)
     VALUES ($1,$2,$3,$4,TRUE,$5)`,
    [p.data.country_code.toUpperCase(), req.user.id, req.user.id, req.user.email || null, p.data.price_answer || null]
  );
  res.status(201).json({
    ok: true,
    message: 'You will be notified when government e-invoicing is available for this country. No payment was taken.'
  });
});

module.exports = r;
