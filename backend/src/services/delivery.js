/**
 * Delivery of corrected copies and exports (spec 19.3).
 * a) workspace download  b) share link  c) email with link  d) accounting auto-sync
 */
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { pool } = require('../db');
const { sendMail } = require('./email');

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

async function createShareLink({
  userId,
  workspaceId,
  documentIds,
  password,
  expiresInHours = 72,
  maxDownloads = null,
  label = null
}) {
  const raw = crypto.randomBytes(24).toString('base64url');
  const tokenHash = hashToken(raw);
  const passwordHash = password ? await bcrypt.hash(String(password), 10) : null;
  const expiresAt = new Date(Date.now() + expiresInHours * 3600 * 1000);

  const q = await pool.query(
    `INSERT INTO share_links (token_hash, user_id, workspace_id, document_ids, password_hash, expires_at, max_downloads, label)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, expires_at, max_downloads, label, created_at`,
    [tokenHash, userId, workspaceId || null, documentIds, passwordHash, expiresAt, maxDownloads, label]
  );

  await pool.query(
    `INSERT INTO delivery_events (user_id, workspace_id, channel, document_ids, status, meta)
     VALUES ($1,$2,'share_link',$3,'sent',$4)`,
    [userId, workspaceId || null, documentIds, JSON.stringify({ share_link_id: q.rows[0].id })]
  );

  return { ...q.rows[0], token: raw };
}

async function resolveShareLink(rawToken, password) {
  const tokenHash = hashToken(rawToken);
  const q = await pool.query(`SELECT * FROM share_links WHERE token_hash=$1`, [tokenHash]);
  const link = q.rows[0];
  if (!link) return { error: 'not_found' };
  if (link.revoked_at) return { error: 'revoked' };
  if (new Date(link.expires_at) < new Date()) return { error: 'expired' };
  if (link.max_downloads != null && link.download_count >= link.max_downloads) return { error: 'limit' };
  if (link.password_hash) {
    if (!password) return { error: 'password_required' };
    const ok = await bcrypt.compare(String(password), link.password_hash);
    if (!ok) return { error: 'bad_password' };
  }
  await pool.query(
    `UPDATE share_links SET view_count = view_count + 1 WHERE id=$1`,
    [link.id]
  );
  return { link };
}

async function recordShareDownload(linkId) {
  await pool.query(
    `UPDATE share_links SET download_count = download_count + 1 WHERE id=$1`,
    [linkId]
  );
}

async function revokeShareLink(userId, linkId) {
  const q = await pool.query(
    `UPDATE share_links SET revoked_at = NOW() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING id`,
    [linkId, userId]
  );
  return q.rows[0] || null;
}

async function emailDocumentsWithLink({
  userId,
  workspaceId,
  documentIds,
  recipientEmail,
  message,
  frontendBase
}) {
  const share = await createShareLink({
    userId,
    workspaceId,
    documentIds,
    expiresInHours: 168,
    label: 'email-delivery'
  });
  const base = frontendBase || process.env.FRONTEND_BASE_URL || process.env.FRONTEND_ORIGIN || '';
  const url = `${base.replace(/\/$/, '')}/share.html?t=${encodeURIComponent(share.token)}`;

  const subject = 'Documents shared via VERALO';
  const text = `${message || 'You have been sent documents.'}\n\nDownload (link expires): ${url}\n\nVERALO is a validation and preparation aid, not tax, legal or accounting advice.`;

  let status = 'queued';
  let error = null;
  try {
    await sendMail({ to: recipientEmail, subject, text });
    status = 'sent';
  } catch (e) {
    status = 'failed';
    error = e.code === 'SMTP_NOT_CONFIGURED'
      ? 'Email delivery is not configured (SMTP_* env vars). Share link was still created.'
      : e.message;
  }

  await pool.query(
    `INSERT INTO delivery_events (user_id, workspace_id, channel, document_ids, recipient, status, meta)
     VALUES ($1,$2,'email',$3,$4,$5,$6)`,
    [
      userId,
      workspaceId || null,
      documentIds,
      recipientEmail,
      status,
      JSON.stringify({ share_link_id: share.id, error })
    ]
  );

  return { status, url, share_id: share.id, error };
}

async function logDownload(userId, workspaceId, documentIds) {
  await pool.query(
    `INSERT INTO delivery_events (user_id, workspace_id, channel, document_ids, status)
     VALUES ($1,$2,'download',$3,'downloaded')`,
    [userId, workspaceId || null, documentIds]
  );
}

module.exports = {
  createShareLink,
  resolveShareLink,
  recordShareDownload,
  revokeShareLink,
  emailDocumentsWithLink,
  logDownload
};
