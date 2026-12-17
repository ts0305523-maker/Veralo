/**
 * Accounting connectors (spec 8, 19.1).
 * OAuth live push only after credentials + provider approval.
 * Export CSV always available (STEP 1).
 */
const r = require('express').Router();
const { z } = require('zod');
const { requireAuth, requireEmailVerified } = require('../middleware/auth');
const { pool } = require('../db');
const { encrypt, decrypt } = require('../security/crypto');
const {
  normalizePlan, getPlanLimits, getAllowedProviders, requiredPlanFor, getPlanForUser
} = require('../services/plans');
const { writeAudit } = require('../services/audit');

const PROVIDERS = ['quickbooks', 'xero', 'fakturownia', 'wfirma', 'infakt', 'ifirma', 'generic_api'];
const PROVIDER_INFO = {
  quickbooks: { label: 'QuickBooks Online', website_url: 'https://quickbooks.intuit.com/' },
  xero: { label: 'Xero', website_url: 'https://www.xero.com/' },
  fakturownia: { label: 'Fakturownia', website_url: 'https://fakturownia.pl/' },
  wfirma: { label: 'wFirma', website_url: 'https://wfirma.pl/' },
  infakt: { label: 'inFakt', website_url: 'https://www.infakt.pl/' },
  ifirma: { label: 'iFirma', website_url: 'https://www.ifirma.pl/' },
  generic_api: { label: 'Generic API adapter', website_url: null }
};

async function providerPlanCheck(plan, provider) {
  const allowed = await getAllowedProviders(plan);
  if (allowed.includes(provider)) return null;
  return {
    error: 'This integration is not included in your plan.',
    code: 'PROVIDER_NOT_IN_PLAN',
    provider,
    required_plan: await requiredPlanFor(provider)
  };
}

async function safeConnectionWrite(res, provider, operation) {
  try {
    return await operation();
  } catch (error) {
    if (error.code === '23505' &&
        error.constraint === 'oauth_connections_workspace_provider_org_unique') {
      res.status(409).json({
        error: 'This provider is already connected for this workspace.',
        code: 'PROVIDER_WORKSPACE_ALREADY_CONNECTED',
        provider
      });
      return null;
    }
    throw error;
  }
}

function oauthConfigured(provider) {
  if (provider === 'quickbooks') {
    return Boolean(process.env.QBO_CLIENT_ID && process.env.QBO_CLIENT_SECRET && process.env.QBO_REDIRECT_URI);
  }
  if (provider === 'xero') {
    return Boolean(process.env.XERO_CLIENT_ID && process.env.XERO_CLIENT_SECRET && process.env.XERO_REDIRECT_URI);
  }
  return false;
}

r.get('/providers', requireAuth, requireEmailVerified, async (req, res) => {
  const plan = await getPlanForUser(req.user.id, req.user.plan);
  const [allowedProviders, limits, connections] = await Promise.all([
    getAllowedProviders(plan),
    getPlanLimits(plan),
    pool.query(
      `SELECT c.provider,c.status,c.meta FROM oauth_connections c
       WHERE c.user_id IN (
         SELECT m.user_id FROM organisation_members m
         WHERE m.organisation_id=(SELECT organisation_id FROM organisation_members WHERE user_id=$1 ORDER BY CASE WHEN role='owner' THEN 0 ELSE 1 END,joined_at ASC LIMIT 1)
       ) OR c.user_id=$1
       ORDER BY c.updated_at DESC`,
      [req.user.id]
    )
  ]);
  const groupedConnections = new Map();
  for (const connection of connections.rows) {
    const group = groupedConnections.get(connection.provider) || [];
    group.push(connection);
    groupedConnections.set(connection.provider, group);
  }
  const providers = await Promise.all(PROVIDERS.map(async (provider) => {
    const group = groupedConnections.get(provider) || [];
    let status = 'unavailable';
    if (group.some((connection) => connection.status === 'authorized')) status = 'connected';
    else if (group.some((connection) => connection.status === 'paused_not_in_plan' &&
      connection.meta?.paused_reason === 'connection_limit')) status = 'paused - connection limit';
    else if (group.some((connection) => connection.status === 'paused_not_in_plan')) status = 'paused - not in your plan';
    else if (group.some((connection) => connection.status === 'awaiting_credentials')) status = 'awaiting credentials';
    else if (group.some((connection) => connection.status === 'awaiting_provider_approval')) status = 'awaiting provider approval';
    else if (group.some((connection) => ['error','token_expired'].includes(connection.status))) status = 'error';
    else if (provider === 'generic_api') status = 'awaiting credentials';
    else if (['quickbooks','xero'].includes(provider)) status = 'awaiting provider approval';
    return {
      provider,
      label: PROVIDER_INFO[provider].label,
      website_url: PROVIDER_INFO[provider].website_url,
      allowed: allowedProviders.includes(provider),
      required_plan: await requiredPlanFor(provider),
      status
    };
  }));
  res.json({
    providers,
    connections_used: Number((await pool.query(
      `SELECT COUNT(*)::int AS count FROM oauth_connections c
       WHERE (c.user_id IN (
         SELECT m.user_id FROM organisation_members m
         WHERE m.organisation_id=(SELECT organisation_id FROM organisation_members WHERE user_id=$1 ORDER BY CASE WHEN role='owner' THEN 0 ELSE 1 END,joined_at ASC LIMIT 1)
       ) OR c.user_id=$1)
       AND c.status NOT IN ('revoked','error','paused_not_in_plan')`,
      [req.user.id]
    )).rows[0].count),
    connection_limit: Number(limits.connectors ?? 0) < 0 ? 'custom' : Number(limits.connectors ?? 0)
  });
});

r.get('/', requireAuth, requireEmailVerified, async (req, res) => {
  const registry = await pool.query(
    `SELECT code, name, category, status, capabilities, official_docs_url, operator_guide
     FROM integration_registry WHERE category='accounting' ORDER BY name`
  );
  const conns = await pool.query(
    `SELECT c.id,c.workspace_id,c.provider,c.status,c.meta,c.external_account_name,
            c.last_sync_at,c.last_error,c.created_at,c.updated_at,u.email AS connected_by
     FROM oauth_connections c
     JOIN users u ON u.id=c.user_id
     WHERE c.user_id IN (
       SELECT m.user_id FROM organisation_members m
       WHERE m.organisation_id=(SELECT organisation_id FROM organisation_members
         WHERE user_id=$1 ORDER BY CASE WHEN role='owner' THEN 0 ELSE 1 END,joined_at ASC LIMIT 1)
     ) OR c.user_id=$1
     ORDER BY c.created_at DESC`,
    [req.user.id]
  );
  res.json({
    registry: registry.rows.map((row) => ({
      ...row,
      oauth_env_configured: oauthConfigured(row.code),
      live_push: row.status === 'operational' || row.status === 'production_enabled',
      export_available: true,
      note:
        row.status === 'adapter_unavailable' || row.status === 'not_implemented'
          ? 'CSV export works now. Live OAuth sync requires provider app credentials and approval — status stays honest until then.'
          : null
    })),
    connections: conns.rows
  });
});

r.post('/connect', requireAuth, requireEmailVerified, async (req, res) => {
  const p = z
    .object({
      provider: z.enum(PROVIDERS),
      workspace_id: z.string().uuid().optional().nullable(),
      // generic_api only
      api_base_url: z.string().url().optional(),
      api_token: z.string().max(500).optional()
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid connect payload' });

  const plan = await getPlanForUser(req.user.id, req.user.plan);
  const limits = await getPlanLimits(plan);
  const provider = p.data.provider;
  const providerError = await providerPlanCheck(plan, provider);
  if (providerError) return res.status(402).json(providerError);

  const existingCount = await pool.query(
    `SELECT COUNT(*)::int AS count FROM oauth_connections c
     WHERE (c.user_id IN (
       SELECT m.user_id FROM organisation_members m
       WHERE m.organisation_id=(SELECT organisation_id FROM organisation_members WHERE user_id=$1 ORDER BY CASE WHEN role='owner' THEN 0 ELSE 1 END,joined_at ASC LIMIT 1)
     ) OR c.user_id=$1)
       AND c.status NOT IN ('revoked','error','paused_not_in_plan')`,
    [req.user.id]
  );
  const existingProvider = await pool.query(
    `SELECT c.id,c.user_id,c.status,c.meta FROM oauth_connections c
     WHERE (c.user_id IN (
       SELECT m.user_id FROM organisation_members m
       WHERE m.organisation_id=(SELECT organisation_id FROM organisation_members WHERE user_id=$1 ORDER BY CASE WHEN role='owner' THEN 0 ELSE 1 END,joined_at ASC LIMIT 1)
     ) OR c.user_id=$1)
       AND c.provider=$2 AND c.status NOT IN ('revoked','error')
       AND COALESCE(c.workspace_id,'00000000-0000-0000-0000-000000000000'::uuid)
         =COALESCE($3::uuid,'00000000-0000-0000-0000-000000000000'::uuid)
     ORDER BY CASE WHEN c.user_id=$1 THEN 1 ELSE 0 END,c.updated_at DESC
     LIMIT 1`,
    [req.user.id, provider, p.data.workspace_id || null]
  );
  const connectionLimit = Number(limits.connectors ?? 0);
  if (existingProvider.rowCount && existingProvider.rows[0].user_id !== req.user.id) {
    return res.status(409).json({
      error: 'This provider is already connected for this workspace by another organisation member.',
      code: 'PROVIDER_WORKSPACE_ALREADY_CONNECTED',
      provider
    });
  }
  if (existingProvider.rowCount &&
      existingProvider.rows[0].status === 'paused_not_in_plan' &&
      existingProvider.rows[0].meta?.paused_reason === 'connection_limit' &&
      connectionLimit >= 0) {
    const otherCount = await pool.query(
      `SELECT COUNT(*)::int AS count FROM oauth_connections c
       WHERE (c.user_id IN (
         SELECT m.user_id FROM organisation_members m
         WHERE m.organisation_id=(SELECT organisation_id FROM organisation_members
           WHERE user_id=$1 ORDER BY CASE WHEN role='owner' THEN 0 ELSE 1 END,joined_at ASC LIMIT 1)
       ) OR c.user_id=$1)
         AND c.status NOT IN ('revoked','error','paused_not_in_plan') AND c.id<>$2`,
      [req.user.id, existingProvider.rows[0].id]
    );
    if (Number(otherCount.rows[0].count) >= connectionLimit) {
      return res.status(402).json({
        error: 'Your plan connection limit is already in use.',
        code: 'CONNECTOR_LIMIT',
        limit: connectionLimit
      });
    }
  }
  if (!existingProvider.rowCount && connectionLimit >= 0 &&
      Number(existingCount.rows[0].count) >= connectionLimit) {
    return res.status(402).json({
      error: 'Connector limit reached.',
      code: 'CONNECTOR_LIMIT',
      used: Number(existingCount.rows[0].count),
      limit: connectionLimit
    });
  }

  // Polish tools: preserve an existing row; do not create a second null-workspace row.
  if (['fakturownia', 'wfirma', 'infakt', 'ifirma'].includes(provider)) {
    if (existingProvider.rowCount && existingProvider.rows[0].status !== 'paused_not_in_plan') {
      return res.json({
        connection: existingProvider.rows[0],
        message: 'This provider already has a connection record. Live sync remains unavailable until its official adapter and credentials are verified.'
      });
    }
    const meta = JSON.stringify({ note: 'Implement against current official API; then store encrypted credentials.' });
    const q = existingProvider.rowCount
      ? await pool.query(
          `UPDATE oauth_connections SET status='adapter_unavailable',meta=$2,updated_at=NOW()
           WHERE id=$1 RETURNING id,provider,status`,
          [existingProvider.rows[0].id, meta]
        )
      : await safeConnectionWrite(res, provider, () => pool.query(
          `INSERT INTO oauth_connections (user_id,workspace_id,provider,status,meta)
           VALUES ($1,$2,$3,'adapter_unavailable',$4)
           RETURNING id,provider,status`,
          [req.user.id,p.data.workspace_id||null,provider,meta]
        ));
    if (!q) return;
    return res.status(existingProvider.rowCount ? 200 : 201).json({
      connection: q.rows[0],
      message: 'Record saved. Live adapter is not implemented yet — use CSV export. Status is adapter_unavailable, not operational.'
    });
  }

  if (provider === 'generic_api') {
    if (!p.data.api_base_url || !p.data.api_token) {
      return res.status(400).json({ error: 'api_base_url and api_token required for generic_api' });
    }
    let tokenEnc;
    try {
      tokenEnc = encrypt(p.data.api_token);
    } catch {
      return res.status(503).json({ error: 'ENCRYPTION_KEY not configured' });
    }
    const meta = JSON.stringify({ api_base_url: p.data.api_base_url });
    const q = existingProvider.rowCount
      ? await pool.query(
          `UPDATE oauth_connections
           SET status='awaiting_credentials',access_token_enc=$2,meta=$3,updated_at=NOW()
           WHERE id=$1 RETURNING id,provider,status`,
          [existingProvider.rows[0].id,tokenEnc,meta]
        )
      : await safeConnectionWrite(res, provider, () => pool.query(
          `INSERT INTO oauth_connections (user_id,workspace_id,provider,status,access_token_enc,meta)
           VALUES ($1,$2,'generic_api','awaiting_credentials',$3,$4)
           RETURNING id,provider,status`,
          [req.user.id,p.data.workspace_id||null,tokenEnc,meta]
        ));
    if (!q) return;
    return res.status(201).json({
      connection: q.rows[0],
      message: 'Credentials stored encrypted. Push adapter still requires mapping config and a successful test before status becomes operational.'
    });
  }

  // QBO / Xero OAuth start
  if (existingProvider.rowCount && existingProvider.rows[0].status === 'authorized') {
    return res.json({
      connection: existingProvider.rows[0],
      authorize_url: null,
      message: 'This provider is already connected for this workspace.'
    });
  }
  if (!oauthConfigured(provider)) {
    const meta = JSON.stringify({ reason: 'OAuth client ID/secret/redirect not set in environment' });
    const q = existingProvider.rowCount
      ? await pool.query(
          `UPDATE oauth_connections SET status='awaiting_provider_approval',meta=$2,updated_at=NOW()
           WHERE id=$1 RETURNING id,provider,status`,
          [existingProvider.rows[0].id,meta]
        )
      : await safeConnectionWrite(res, provider, () => pool.query(
          `INSERT INTO oauth_connections (user_id,workspace_id,provider,status,meta)
           VALUES ($1,$2,$3,'awaiting_provider_approval',$4)
           RETURNING id,provider,status`,
          [req.user.id,p.data.workspace_id||null,provider,meta]
        ));
    if (!q) return;
    return res.status(201).json({
      connection: q.rows[0],
      authorize_url: null,
      message:
        'Awaiting provider approval / credentials. Set QBO_* or XERO_* env vars after app registration. CSV export remains available. Never reports success without a real provider response.'
    });
  }

  // Build authorize URL (sandbox/production from env)
  let authorizeUrl = null;
  if (provider === 'quickbooks') {
    const scope = encodeURIComponent('com.intuit.quickbooks.accounting');
    const redirect = encodeURIComponent(process.env.QBO_REDIRECT_URI);
    const state = Buffer.from(JSON.stringify({ uid: req.user.id, ws: p.data.workspace_id || null })).toString('base64url');
    authorizeUrl = `https://appcenter.intuit.com/connect/oauth2?client_id=${process.env.QBO_CLIENT_ID}&response_type=code&scope=${scope}&redirect_uri=${redirect}&state=${state}`;
  } else if (provider === 'xero') {
    const redirect = encodeURIComponent(process.env.XERO_REDIRECT_URI);
    const state = Buffer.from(JSON.stringify({ uid: req.user.id, ws: p.data.workspace_id || null })).toString('base64url');
    authorizeUrl = `https://login.xero.com/identity/connect/authorize?response_type=code&client_id=${process.env.XERO_CLIENT_ID}&redirect_uri=${redirect}&scope=${encodeURIComponent('openid profile email accounting.transactions offline_access')}&state=${state}`;
  }

  const pending = existingProvider.rowCount
    ? await pool.query(
        `UPDATE oauth_connections SET status='awaiting_credentials',updated_at=NOW()
         WHERE id=$1 RETURNING id`,
        [existingProvider.rows[0].id]
      )
    : await safeConnectionWrite(res, provider, () => pool.query(
        `INSERT INTO oauth_connections (user_id,workspace_id,provider,status)
         VALUES ($1,$2,$3,'awaiting_credentials')`,
        [req.user.id,p.data.workspace_id||null,provider]
      ));
  if (!pending) return;

  res.json({
    authorize_url: authorizeUrl,
    message: 'Open authorize_url to complete OAuth. Tokens are stored encrypted. Live push only after token exchange succeeds.'
  });
});

/** OAuth callback — exchanges code; does not fake success */
r.post('/oauth/callback', requireAuth, requireEmailVerified, async (req, res) => {
  const p = z
    .object({
      provider: z.enum(['quickbooks', 'xero']),
      code: z.string().min(1),
      state: z.string().optional(),
      realm_id: z.string().optional().nullable()
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Invalid callback' });
  const callbackPlan = await getPlanForUser(req.user.id, req.user.plan);
  const callbackProviderError = await providerPlanCheck(callbackPlan, p.data.provider);
  if (callbackProviderError) return res.status(402).json(callbackProviderError);
  if (!oauthConfigured(p.data.provider)) {
    return res.status(503).json({ error: 'OAuth client not configured', status: 'awaiting_provider_approval' });
  }

  // Token exchange must call the real provider. Without a successful response we keep status honest.
  return res.status(501).json({
    error:
      'Token exchange adapter is present as a stub. Wire the current official token endpoint, store encrypted tokens, then set status to authorized only after a successful response.',
    provider: p.data.provider,
    next_steps: [
      'Exchange authorization code at the provider token URL',
      'Encrypt access_token and refresh_token',
      'Store realm_id / tenant id',
      'Run a test API call before marking operational'
    ]
  });
});

r.post('/:id/sync', requireAuth, requireEmailVerified, async (req, res) => {
  const q = await pool.query(
    `SELECT * FROM oauth_connections WHERE id=$1 AND user_id=$2`,
    [req.params.id, req.user.id]
  );
  if (!q.rows[0]) return res.status(404).json({ error: 'Connection not found' });
  const conn = q.rows[0];
  if (conn.status === 'paused_not_in_plan') {
    return res.status(402).json({
      error: 'This connection is paused because it is not included in the current plan.',
      code: 'PROVIDER_NOT_IN_PLAN',
      provider: conn.provider,
      required_plan: await requiredPlanFor(conn.provider)
    });
  }
  if (conn.status !== 'authorized' && conn.status !== 'operational') {
    return res.status(501).json({
      error: 'Sync requires an authorized connection. Current status is not operational.',
      status: conn.status,
      hint: 'Use POST /api/delivery/export/:provider for CSV export in the meantime.'
    });
  }
  return res.status(501).json({
    error: 'Live sync adapter not fully implemented for this provider.',
    provider: conn.provider
  });
});

r.delete('/:id', requireAuth, requireEmailVerified, async (req, res) => {
  const q = await pool.query(
    `UPDATE oauth_connections SET status='revoked', access_token_enc=NULL, refresh_token_enc=NULL, updated_at=NOW()
     WHERE id=$1 AND user_id=$2 RETURNING id, provider, status`,
    [req.params.id, req.user.id]
  );
  if (!q.rows[0]) return res.status(404).json({ error: 'Connection not found' });
  res.json({ connection: q.rows[0], message: 'Tokens cleared and connection revoked.' });
});

r.get('/:id/history', requireAuth, requireEmailVerified, async (req, res) => {
  const own = await pool.query(`SELECT id FROM oauth_connections WHERE id=$1 AND user_id=$2`, [
    req.params.id,
    req.user.id
  ]);
  if (!own.rows[0]) return res.status(404).json({ error: 'Connection not found' });
  const h = await pool.query(
    `SELECT id, direction, status, items_count, details, created_at FROM sync_history
     WHERE connection_id=$1 ORDER BY created_at DESC LIMIT 50`,
    [req.params.id]
  );
  res.json({ history: h.rows });
});

module.exports = r;
