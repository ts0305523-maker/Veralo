const express = require('express');
const { z } = require('zod');
const { requireAuth } = require('../middleware/auth');
const { reconcile, exceptionReport } = require('../services/reconciliation');
const {
  generateRecommendations,
  listRecommendations,
  dismissRecommendation
} = require('../services/recommendations');
const { pool } = require('../db');

const r = express.Router();

r.post('/run', requireAuth, async (req, res) => {
  const p = z.object({
    workspace_id: z.string().uuid().optional().nullable()
  }).safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid reconciliation request' });
  if (p.data.workspace_id) {
    const ws = await pool.query(
      'SELECT id FROM workspaces WHERE id=$1 AND owner_user_id=$2',
      [p.data.workspace_id, req.user.id]
    );
    if (!ws.rows[0]) return res.status(404).json({ error: 'Workspace not found' });
  }
  const result = await reconcile({
    userId: req.user.id,
    workspaceId: p.data.workspace_id || null
  });
  try {
    await generateRecommendations(req.user.id, p.data.workspace_id || null);
  } catch (_) { /* non-fatal */ }
  res.json(result);
});

r.get('/runs', requireAuth, async (req, res) => {
  const q = await pool.query(
    `SELECT id, workspace_id, status, summary, created_at
     FROM reconciliation_runs
     WHERE user_id = $1
     ORDER BY created_at DESC LIMIT 30`,
    [req.user.id]
  );
  res.json({ runs: q.rows });
});

r.get('/runs/:id', requireAuth, async (req, res) => {
  if (!z.string().uuid().safeParse(req.params.id).success) {
    return res.status(400).json({ error: 'Invalid run id' });
  }
  const run = await pool.query(
    'SELECT * FROM reconciliation_runs WHERE id=$1 AND user_id=$2',
    [req.params.id, req.user.id]
  );
  if (!run.rows[0]) return res.status(404).json({ error: 'Run not found' });
  const items = await pool.query(
    `SELECT * FROM reconciliation_items WHERE run_id=$1
     ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, id`,
    [req.params.id]
  );
  res.json({ run: run.rows[0], items: items.rows });
});

r.get('/exceptions', requireAuth, async (req, res) => {
  const workspaceId = req.query.workspace_id && z.string().uuid().safeParse(req.query.workspace_id).success
    ? req.query.workspace_id
    : null;
  const unresolvedOnly = req.query.all !== '1';
  const report = await exceptionReport({
    userId: req.user.id,
    workspaceId,
    unresolvedOnly
  });
  res.json(report);
});

r.post('/exceptions/:id/resolve', requireAuth, async (req, res) => {
  if (!z.string().uuid().safeParse(req.params.id).success) {
    return res.status(400).json({ error: 'Invalid alert id' });
  }
  const note = String(req.body?.note || '').slice(0, 500);
  const q = await pool.query(
    `UPDATE exception_alerts
     SET resolved_at = NOW(), resolved_by = $1, resolution_note = $2
     WHERE id = $3 AND user_id = $1 AND resolved_at IS NULL
     RETURNING *`,
    [req.user.id, note || null, req.params.id]
  );
  if (!q.rows[0]) return res.status(404).json({ error: 'Alert not found or already resolved' });
  res.json({ alert: q.rows[0] });
});

r.post('/recommendations/refresh', requireAuth, async (req, res) => {
  const workspaceId = req.body?.workspace_id && z.string().uuid().safeParse(req.body.workspace_id).success
    ? req.body.workspace_id
    : null;
  const list = await generateRecommendations(req.user.id, workspaceId);
  res.json({ recommendations: list });
});

r.get('/recommendations', requireAuth, async (req, res) => {
  const workspaceId = req.query.workspace_id && z.string().uuid().safeParse(req.query.workspace_id).success
    ? req.query.workspace_id
    : null;
  const list = await listRecommendations(req.user.id, workspaceId);
  res.json({ recommendations: list });
});

r.post('/recommendations/:id/dismiss', requireAuth, async (req, res) => {
  if (!z.string().uuid().safeParse(req.params.id).success) {
    return res.status(400).json({ error: 'Invalid recommendation id' });
  }
  const row = await dismissRecommendation(req.user.id, req.params.id);
  if (!row) return res.status(404).json({ error: 'Recommendation not found' });
  res.json({ ok: true });
});

module.exports = r;
