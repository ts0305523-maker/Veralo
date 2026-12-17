/**
 * Sample workspace + first-win checklist (spec 21.9).
 * Demo data never counts toward quota.
 */
const r = require('express').Router();
const { requireAuth } = require('../middleware/auth');
const { pool } = require('../db');

r.post('/sample-workspace', requireAuth, async (req, res) => {
  const existing = await pool.query(
    `SELECT id FROM workspaces WHERE owner_user_id=$1 AND is_demo=TRUE LIMIT 1`,
    [req.user.id]
  );
  if (existing.rows[0]) {
    return res.json({ workspace_id: existing.rows[0].id, created: false });
  }

  const ws = await pool.query(
    `INSERT INTO workspaces (owner_user_id, name, country_code, is_demo, notes)
     VALUES ($1, 'Demo workspace', 'DE', TRUE, 'Sample data for onboarding — does not count toward quota')
     RETURNING id`,
    [req.user.id]
  );
  const workspaceId = ws.rows[0].id;

  const samples = [
    {
      filename: 'sample-ok-invoice.pdf',
      status: 'extracted',
      extracted: {
        invoice_number: 'DEMO-1001',
        invoice_date: '2026-11-01',
        supplier_name: 'Demo Supplier GmbH',
        supplier_tax_id: 'DE123456789',
        currency: 'EUR',
        total: 119,
        net: 100,
        tax: 19,
        lines: [{ description: 'Consulting', quantity: 1, unit_price: 100, tax_rate: 19 }]
      },
      errors: []
    },
    {
      filename: 'sample-bad-total.pdf',
      status: 'needs_review',
      extracted: {
        invoice_number: 'DEMO-1002',
        invoice_date: '2026-11-02',
        supplier_name: 'Broken Maths Ltd',
        currency: 'EUR',
        total: 999,
        net: 100,
        tax: 19,
        lines: [{ description: 'Widget', quantity: 1, unit_price: 100, tax_rate: 19 }]
      },
      errors: [{ field: 'total', message: 'Totals do not match line arithmetic (demo finding)' }]
    },
    {
      filename: 'sample-missing-tax-id.pdf',
      status: 'needs_review',
      extracted: {
        invoice_number: 'DEMO-1003',
        invoice_date: '2026-11-03',
        supplier_name: 'No Tax Id SA',
        currency: 'EUR',
        total: 50
      },
      errors: [{ field: 'supplier_tax_id', message: 'Supplier tax ID missing (demo finding)' }]
    }
  ];

  for (const s of samples) {
    await pool.query(
      `INSERT INTO documents (
         user_id, workspace_id, country_code, source_type, original_filename,
         extracted_data, validation_errors, status, is_demo
       ) VALUES ($1,$2,'DE','manual',$3,$4,$5,$6,TRUE)`,
      [
        req.user.id,
        workspaceId,
        s.filename,
        JSON.stringify(s.extracted),
        JSON.stringify(s.errors),
        s.status
      ]
    );
  }

  await pool.query(
    `INSERT INTO activity_feed (user_id, workspace_id, kind, title, body)
     VALUES ($1,$2,'document_processed','Demo workspace ready','Open the demo invoices, fix a finding, and export.')`,
    [req.user.id, workspaceId]
  );

  res.status(201).json({
    workspace_id: workspaceId,
    created: true,
    checklist: [
      'Open the demo workspace',
      'Open sample-bad-total.pdf and review the finding',
      'Correct the total (or mark reviewed)',
      'Export CSV',
      'Delete the demo workspace when finished'
    ],
    note: 'Demo data never counts toward document quota.'
  });
});

r.delete('/sample-workspace', requireAuth, async (req, res) => {
  await pool.query(`DELETE FROM documents WHERE user_id=$1 AND is_demo=TRUE`, [req.user.id]);
  await pool.query(`DELETE FROM workspaces WHERE owner_user_id=$1 AND is_demo=TRUE`, [req.user.id]);
  res.json({ ok: true });
});

r.get('/checklist', requireAuth, async (req, res) => {
  const docs = await pool.query(
    `SELECT COUNT(*)::int AS n FROM documents WHERE user_id=$1 AND COALESCE(is_demo,FALSE)=FALSE`,
    [req.user.id]
  );
  const demo = await pool.query(
    `SELECT id FROM workspaces WHERE owner_user_id=$1 AND is_demo=TRUE LIMIT 1`,
    [req.user.id]
  );
  res.json({
    has_demo: Boolean(demo.rows[0]),
    real_documents: docs.rows[0].n,
    steps: [
      { id: 'demo', label: 'Create demo workspace', done: Boolean(demo.rows[0]) },
      { id: 'upload', label: 'Upload or open a document', done: docs.rows[0].n > 0 || Boolean(demo.rows[0]) },
      { id: 'finding', label: 'Review a finding', done: false },
      { id: 'export', label: 'Export CSV', done: false }
    ]
  });
});

module.exports = r;
