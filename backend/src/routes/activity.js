/**
 * Resume + While you were away (spec 21.4, 21.5) + rule-change alerts (21.3)
 */
const r = require('express').Router();
const { z } = require('zod');
const { requireAuth } = require('../middleware/auth');
const { pool } = require('../db');

r.get('/resume', requireAuth, async (req, res) => {
  const q = await pool.query(`SELECT * FROM user_session_state WHERE user_id=$1`, [req.user.id]);
  res.json({ state: q.rows[0] || null, resumed: Boolean(q.rows[0]) });
});

r.put('/resume', requireAuth, async (req, res) => {
  const p = z
    .object({
      last_workspace_id: z.string().uuid().optional().nullable(),
      last_screen: z.string().max(120).optional().nullable(),
      filters: z.record(z.any()).optional(),
      open_document_id: z.string().uuid().optional().nullable(),
      draft_blob: z.record(z.any()).optional().nullable()
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid state' });

  await pool.query(
    `INSERT INTO user_session_state (user_id, last_workspace_id, last_screen, filters, open_document_id, draft_blob, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       last_workspace_id = COALESCE(EXCLUDED.last_workspace_id, user_session_state.last_workspace_id),
       last_screen = COALESCE(EXCLUDED.last_screen, user_session_state.last_screen),
       filters = COALESCE(EXCLUDED.filters, user_session_state.filters),
       open_document_id = COALESCE(EXCLUDED.open_document_id, user_session_state.open_document_id),
       draft_blob = COALESCE(EXCLUDED.draft_blob, user_session_state.draft_blob),
       updated_at = NOW()`,
    [
      req.user.id,
      p.data.last_workspace_id ?? null,
      p.data.last_screen ?? null,
      JSON.stringify(p.data.filters || {}),
      p.data.open_document_id ?? null,
      p.data.draft_blob ? JSON.stringify(p.data.draft_blob) : null
    ]
  );
  res.json({ ok: true });
});

r.get('/away', requireAuth, async (req, res) => {
  const since = req.query.since ? new Date(String(req.query.since)) : new Date(Date.now() - 7 * 86400000);
  const feed = await pool.query(
    `SELECT id, workspace_id, kind, title, body, ref_type, ref_id, created_at
     FROM activity_feed WHERE user_id=$1 AND created_at > $2
     ORDER BY created_at DESC LIMIT 100`,
    [req.user.id, since]
  );
  const rules = await pool.query(
    `SELECT id, country_code, title, body, effective_date, read_at, created_at
     FROM rule_change_notifications WHERE user_id=$1 AND created_at > $2
     ORDER BY created_at DESC LIMIT 50`,
    [req.user.id, since]
  );
  const jobs = await pool.query(
    `SELECT j.id, j.status, j.job_type, j.error_message AS error, j.created_at, j.updated_at
     FROM processing_jobs j
     LEFT JOIN workspaces w ON w.id = j.workspace_id
     WHERE (w.owner_user_id = $1 OR j.payload->>'user_id' = $1::text)
       AND j.status IN ('failed','dead') AND j.created_at > $2
     ORDER BY j.created_at DESC LIMIT 20`,
    [req.user.id, since]
  ).catch(() => ({ rows: [] }));

  res.json({
    activity: feed.rows,
    rule_changes: rules.rows,
    failed_jobs: jobs.rows,
    since
  });
});

r.post('/away/read', requireAuth, async (req, res) => {
  const p = z.object({ notification_ids: z.array(z.string().uuid()).max(100) }).safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'notification_ids required' });
  await pool.query(
    `UPDATE rule_change_notifications SET read_at=NOW()
     WHERE user_id=$1 AND id = ANY($2::uuid[]) AND read_at IS NULL`,
    [req.user.id, p.data.notification_ids]
  );
  res.json({ ok: true });
});

/** Fan-out rule change to affected workspaces (called by admin/pack pipeline) */
r.post('/rule-change-notify', requireAuth, async (req, res) => {
  if (req.user.role !== 'owner' && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Owner/admin only' });
  }
  const p = z
    .object({
      country_code: z.string().min(2).max(8),
      title: z.string().min(1).max(200),
      body: z.string().min(1).max(4000),
      effective_date: z.string().optional().nullable(),
      pack_change_event_id: z.string().uuid().optional().nullable()
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid payload' });

  const users = await pool.query(
    `SELECT DISTINCT w.owner_user_id AS user_id, w.id AS workspace_id
     FROM workspaces w
     WHERE w.country_code=$1
        OR EXISTS (
          SELECT 1 FROM documents d WHERE d.workspace_id=w.id AND d.country_code=$1
        )`,
    [p.data.country_code.toUpperCase()]
  );

  let n = 0;
  for (const row of users.rows) {
    await pool.query(
      `INSERT INTO rule_change_notifications
         (user_id, workspace_id, country_code, pack_change_event_id, title, body, effective_date)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        row.user_id,
        row.workspace_id,
        p.data.country_code.toUpperCase(),
        p.data.pack_change_event_id || null,
        p.data.title,
        p.data.body,
        p.data.effective_date || null
      ]
    );
    await pool.query(
      `INSERT INTO activity_feed (user_id, workspace_id, kind, title, body)
       VALUES ($1,$2,'rule_change',$3,$4)`,
      [row.user_id, row.workspace_id, p.data.title, p.data.body]
    );
    n += 1;
  }
  res.json({ notified_workspaces: n });
});

module.exports = r;
