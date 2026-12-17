-- VERALO v4.0 P2: accounting connectors, delivery, tax-ID lookup, alerts, onboarding
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Expand integration registry for QBO / Xero
-- ---------------------------------------------------------------------------
INSERT INTO integration_registry (code, name, category, country_code, official_docs_url, status, operator_guide, capabilities)
VALUES
  ('quickbooks', 'QuickBooks Online', 'accounting', NULL,
   'https://developer.intuit.com/app/developer/qbo/docs/get-started',
   'not_implemented',
   'STEP 1: CSV/IIF export matching QBO import templates (no approval needed). STEP 2: OAuth 2.0 — verify current Intuit developer terms, rate limits, app review. Until production access: status Awaiting provider approval. Env: QBO_CLIENT_ID, QBO_CLIENT_SECRET, QBO_REDIRECT_URI, QBO_ENVIRONMENT=sandbox|production.',
   '["export_csv","oauth_planned"]'::jsonb),
  ('xero', 'Xero', 'accounting', NULL,
   'https://developer.xero.com/documentation/',
   'not_implemented',
   'STEP 1: CSV export matching Xero import templates. STEP 2: OAuth 2.0 — verify current Xero app review and scopes. Env: XERO_CLIENT_ID, XERO_CLIENT_SECRET, XERO_REDIRECT_URI.',
   '["export_csv","oauth_planned"]'::jsonb),
  ('generic_api', 'Generic Accounting API', 'accounting', NULL, NULL, 'not_implemented',
   'Configurable REST adapter: base URL, auth header/token, invoice push endpoint. Owner supplies mapping JSON.',
   '["configurable"]'::jsonb)
ON CONFLICT (code) DO UPDATE SET operator_guide = EXCLUDED.operator_guide;

UPDATE integration_registry SET status = 'adapter_unavailable',
  capabilities = '["export_csv"]'::jsonb
WHERE code IN ('fakturownia','wfirma','infakt','ifirma','quickbooks','xero','generic_api')
  AND status = 'not_implemented';

-- ---------------------------------------------------------------------------
-- 2. OAuth connection state for QBO / Xero / Polish tools
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS oauth_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id UUID REFERENCES workspaces(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN (
    'quickbooks','xero','fakturownia','wfirma','infakt','ifirma','generic_api'
  )),
  status TEXT NOT NULL DEFAULT 'awaiting_credentials'
    CHECK (status IN (
      'awaiting_credentials','awaiting_provider_approval','authorized',
      'token_expired','revoked','error','adapter_unavailable'
    )),
  external_tenant_id TEXT,
  external_account_name TEXT,
  access_token_enc TEXT,          -- encrypted with ENCRYPTION_KEY
  refresh_token_enc TEXT,
  token_expires_at TIMESTAMPTZ,
  scopes TEXT[],
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_sync_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, workspace_id, provider)
);

CREATE TABLE IF NOT EXISTS sync_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id UUID NOT NULL REFERENCES oauth_connections(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('push','pull','export')),
  status TEXT NOT NULL CHECK (status IN ('success','partial','failed')),
  items_count INT NOT NULL DEFAULT 0,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- 3. Delivery: share links, email sends, download audit
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS share_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash TEXT NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id UUID REFERENCES workspaces(id) ON DELETE CASCADE,
  document_ids UUID[] NOT NULL,
  password_hash TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  max_downloads INT,
  view_count INT NOT NULL DEFAULT 0,
  download_count INT NOT NULL DEFAULT 0,
  label TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS share_links_user ON share_links(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS delivery_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id UUID REFERENCES workspaces(id) ON DELETE SET NULL,
  channel TEXT NOT NULL CHECK (channel IN ('download','share_link','email','accounting_sync')),
  document_ids UUID[],
  invoice_ids UUID[],
  recipient TEXT,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','sent','failed','bounced','opened','downloaded')),
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- 4. Supplier memory + bank-change alerts (19.4, 21.2)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS supplier_memory (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  canonical_name TEXT NOT NULL,
  name_variants TEXT[] NOT NULL DEFAULT '{}',
  tax_id TEXT,
  default_category TEXT,
  default_account TEXT,
  default_tax_code TEXT,
  bank_account_masked TEXT,
  bank_account_hash TEXT,           -- for comparison; full number encrypted separately if stored
  bank_account_enc TEXT,
  last_seen_at TIMESTAMPTZ,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS supplier_memory_ws ON supplier_memory(workspace_id);
CREATE INDEX IF NOT EXISTS supplier_memory_tax ON supplier_memory(workspace_id, tax_id) WHERE tax_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS bank_change_acknowledgements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  supplier_memory_id UUID REFERENCES supplier_memory(id) ON DELETE SET NULL,
  previous_masked TEXT,
  new_masked TEXT,
  acknowledged_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  note TEXT
);

-- ---------------------------------------------------------------------------
-- 5. Tax-ID live lookup cache (21.1)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tax_id_lookup_cache (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  country_code TEXT NOT NULL,
  tax_id_normalized TEXT NOT NULL,
  source TEXT NOT NULL,              -- vies, hmrc, format_only
  result JSONB NOT NULL,             -- valid/invalid/unknown + raw fields
  looked_up_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  UNIQUE (country_code, tax_id_normalized, source)
);

-- ---------------------------------------------------------------------------
-- 6. Rule-change notifications (21.3)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rule_change_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id UUID REFERENCES workspaces(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  pack_change_event_id UUID,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  effective_date DATE,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS rule_change_notifications_user ON rule_change_notifications(user_id, read_at, created_at DESC);

-- ---------------------------------------------------------------------------
-- 7. Session resume / "while you were away" (21.4, 21.5)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_session_state (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_workspace_id UUID,
  last_screen TEXT,
  filters JSONB NOT NULL DEFAULT '{}'::jsonb,
  open_document_id UUID,
  draft_blob JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS activity_feed (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id UUID REFERENCES workspaces(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,  -- document_processed, finding, email_in, client_upload, rule_change, job_failed, quota_warning
  title TEXT NOT NULL,
  body TEXT,
  ref_type TEXT,
  ref_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS activity_feed_user ON activity_feed(user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 8. Sample / demo workspace flag (21.9)
-- ---------------------------------------------------------------------------
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

-- ---------------------------------------------------------------------------
-- 9. Workspace auto-sync preference (19.3d)
-- ---------------------------------------------------------------------------
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS auto_sync_accounting BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS auto_approve_zero_findings BOOLEAN NOT NULL DEFAULT FALSE;

COMMIT;
