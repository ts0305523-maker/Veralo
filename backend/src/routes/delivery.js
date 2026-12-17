/**
 * Delivery routes (spec 19.3): download log, share links, email-with-link.
 */
const r = require('express').Router();
const { z } = require('zod');
const rateLimit = require('express-rate-limit');
const { PostgresRateLimitStore } = require('../services/rate-limit-store');
const { requireAuth, requireEmailVerified } = require('../middleware/auth');
const { pool } = require('../db');
const {
  createShareLink,
  resolveShareLink,
  recordShareDownload,
  revokeShareLink,
  emailDocumentsWithLink,
  logDownload
} = require('../services/delivery');
const { exportForProvider } = require('../services/exports');
const { getPlanLimits, getAllowedProviders, getPlanForUser } = require('../services/plans');

const shareResolveLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  store: new PostgresRateLimitStore({ windowMs: 15 * 60 * 1000, prefix: 'share-resolve' })
});
const shareDownloadLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  store: new PostgresRateLimitStore({ windowMs: 15 * 60 * 1000, prefix: 'share-download' })
});


async function planAllows(user, feature, provider = null) {
  const plan = await getPlanForUser(user.id, user.plan);
  const limits = await getPlanLimits(plan);
  // Free: download only. Solo+: share + email. Professional+: connectors.
  if (feature === 'share' || feature === 'email') {
    return plan !== 'free';
  }
  if (feature === 'connectors') {
    const providers = await getAllowedProviders(plan);
    return provider ? providers.includes(provider) : providers.length > 0;
  }
  return true;
}

r.post('/download-log', requireAuth, requireEmailVerified, async (req, res) => {
  const p = z
    .object({
      workspace_id: z.string().uuid().optional().nullable(),
      document_ids: z.array(z.string().uuid()).min(1).max(200)
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid payload' });
  await logDownload(req.user.id, p.data.workspace_id, p.data.document_ids);
  res.json({ ok: true });
});

r.post('/share', requireAuth, requireEmailVerified, async (req, res) => {
  if (!(await planAllows(req.user, 'share'))) {
    return res.status(402).json({ error: 'Share links require Solo plan or higher.' });
  }
  const p = z
    .object({
      workspace_id: z.string().uuid().optional().nullable(),
      document_ids: z.array(z.string().uuid()).min(1).max(100),
      password: z.string().min(4).max(100).optional().nullable(),
      expires_in_hours: z.number().int().min(1).max(720).optional(),
      max_downloads: z.number().int().min(1).max(10000).optional().nullable(),
      label: z.string().max(120).optional().nullable()
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid share payload' });

  const share = await createShareLink({
    userId: req.user.id,
    workspaceId: p.data.workspace_id,
    documentIds: p.data.document_ids,
    password: p.data.password,
    expiresInHours: p.data.expires_in_hours || 72,
    maxDownloads: p.data.max_downloads ?? null,
    label: p.data.label
  });

  const base = process.env.FRONTEND_BASE_URL || process.env.FRONTEND_ORIGIN || '';
  res.status(201).json({
    share: {
      id: share.id,
      expires_at: share.expires_at,
      max_downloads: share.max_downloads,
      label: share.label
    },
    url: `${base.replace(/\/$/, '')}/share.html?t=${encodeURIComponent(share.token)}`,
    token: share.token,
    note: 'Recipient needs no account. Link is revocable and expiring.'
  });
});

r.get('/share/mine', requireAuth, requireEmailVerified, async (req, res) => {
  const q = await pool.query(
    `SELECT id, workspace_id, document_ids, expires_at, revoked_at, max_downloads,
            view_count, download_count, label, created_at
     FROM share_links WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100`,
    [req.user.id]
  );
  res.json({ links: q.rows });
});

r.post('/share/:id/revoke', requireAuth, requireEmailVerified, async (req, res) => {
  const row = await revokeShareLink(req.user.id, req.params.id);
  if (!row) return res.status(404).json({ error: 'Link not found or already revoked' });
  res.json({ ok: true, id: row.id });
});

/** Public resolve — no auth; token is the secret */
r.post('/share/resolve', shareResolveLimit, async (req, res) => {
  const p = z
    .object({ token: z.string().min(10).max(200), password: z.string().max(100).optional().nullable() })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'token required' });
  const result = await resolveShareLink(p.data.token, p.data.password);
  if (result.error === 'not_found') return res.status(404).json({ error: 'Link not found' });
  if (result.error === 'revoked') return res.status(410).json({ error: 'Link revoked' });
  if (result.error === 'expired') return res.status(410).json({ error: 'Link expired' });
  if (result.error === 'limit') return res.status(429).json({ error: 'Download limit reached' });
  if (result.error === 'password_required') return res.status(401).json({ error: 'Password required' });
  if (result.error === 'bad_password') return res.status(401).json({ error: 'Wrong password' });

  const ids = result.link.document_ids || [];
  const docs = await pool.query(
    `SELECT id, country_code, original_filename, status, extracted_data, created_at
     FROM documents WHERE id = ANY($1::uuid[])`,
    [ids]
  );
  res.json({
    documents: docs.rows,
    expires_at: result.link.expires_at,
    label: result.link.label
  });
});

r.post('/share/download', shareDownloadLimit, async (req, res) => {
  const p = z.object({ token: z.string().min(10), password: z.string().optional().nullable() }).safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'token required' });
  const result = await resolveShareLink(p.data.token, p.data.password);
  if (result.error) return res.status(400).json({ error: result.error });
  await recordShareDownload(result.link.id);
  res.json({ ok: true });
});

r.post('/email', requireAuth, requireEmailVerified, async (req, res) => {
  if (!(await planAllows(req.user, 'email'))) {
    return res.status(402).json({ error: 'Email delivery requires Solo plan or higher.' });
  }
  const p = z
    .object({
      workspace_id: z.string().uuid().optional().nullable(),
      document_ids: z.array(z.string().uuid()).min(1).max(50),
      recipient_email: z.string().email(),
      message: z.string().max(2000).optional().nullable()
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid email payload' });

  const result = await emailDocumentsWithLink({
    userId: req.user.id,
    workspaceId: p.data.workspace_id,
    documentIds: p.data.document_ids,
    recipientEmail: p.data.recipient_email,
    message: p.data.message
  });
  res.status(result.status === 'sent' ? 200 : 202).json(result);
});

/** Accounting CSV export (19.1 STEP 1 — no OAuth needed) */
r.post('/export/:provider', requireAuth, requireEmailVerified, async (req, res) => {
  const provider = req.params.provider;
  const allowed = ['quickbooks', 'xero', 'fakturownia', 'wfirma', 'infakt', 'ifirma', 'generic_api'];
  if (!allowed.includes(provider)) return res.status(400).json({ error: 'Unknown provider' });

  const planId = await getPlanForUser(req.user.id, req.user.plan);
  const planOrder = await pool.query('SELECT sort_order FROM plans WHERE id=$1 AND active=TRUE', [planId]);
  const sortOrder = Number(planOrder.rows[0]?.sort_order ?? 0);
  const requiredExportPlan = provider === 'generic_api' ? 'solo'
    : ['quickbooks','xero'].includes(provider) ? 'solo'
    : 'professional';
  const requiredOrder = Number((await pool.query(
    'SELECT sort_order FROM plans WHERE id=$1', [requiredExportPlan]
  )).rows[0]?.sort_order ?? 999);
  if (sortOrder < requiredOrder) {
    return res.status(402).json({
      error: 'This CSV export is not included in your plan.',
      code: 'EXPORT_NOT_IN_PLAN',
      provider,
      required_plan: requiredExportPlan
    });
  }

  const p = z
    .object({
      document_ids: z.array(z.string().uuid()).min(1).max(500).optional(),
      invoice_ids: z.array(z.string().uuid()).min(1).max(500).optional(),
      workspace_id: z.string().uuid().optional().nullable()
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Provide document_ids and/or invoice_ids' });

  const docs = [];
  if (p.data.document_ids?.length) {
    const q = await pool.query(
      `SELECT id, country_code, extracted_data, original_filename, status FROM documents
       WHERE user_id=$1 AND id = ANY($2::uuid[])`,
      [req.user.id, p.data.document_ids]
    );
    docs.push(...q.rows.map((row) => ({ ...row, lines: row.extracted_data?.lines })));
  }
  if (p.data.invoice_ids?.length) {
    const q = await pool.query(
      `SELECT id, country_code, invoice_number, issue_date, due_date, currency, seller, buyer, lines, totals, notes
       FROM issued_invoices WHERE user_id=$1 AND id = ANY($2::uuid[])`,
      [req.user.id, p.data.invoice_ids]
    );
    docs.push(...q.rows);
  }
  if (!docs.length) return res.status(404).json({ error: 'No documents found' });

  const file = exportForProvider(provider, docs);
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
  res.send(file.body);
});

module.exports = r;
