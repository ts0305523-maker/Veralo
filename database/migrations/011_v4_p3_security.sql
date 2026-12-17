-- VERALO v4.0 P3 + security leftovers
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Refresh tokens for HttpOnly cookie auth (security 10.1)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  family_id UUID NOT NULL,              -- rotation family; reuse detection
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  replaced_by UUID,
  user_agent TEXT,
  ip_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS refresh_tokens_user ON refresh_tokens(user_id) WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------------------
-- 2. Email-in inbox (19.5)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS email_inboxes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE UNIQUE,
  local_part TEXT NOT NULL UNIQUE,       -- before @inbound domain
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  sender_allowlist TEXT[] NOT NULL DEFAULT '{}',
  max_size_bytes INT NOT NULL DEFAULT 15728640,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  rotated_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS email_inbound_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  inbox_id UUID NOT NULL REFERENCES email_inboxes(id) ON DELETE CASCADE,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  from_address TEXT,
  subject TEXT,
  spf_pass BOOLEAN,
  dkim_pass BOOLEAN,
  status TEXT NOT NULL DEFAULT 'received'
    CHECK (status IN ('received','quarantined','processed','failed','rejected')),
  attachment_count INT NOT NULL DEFAULT 0,
  document_ids UUID[],
  error TEXT,
  raw_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- 3. Client upload links (19.6)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS client_upload_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash TEXT NOT NULL UNIQUE,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT,
  password_hash TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  max_files INT NOT NULL DEFAULT 50,
  files_received INT NOT NULL DEFAULT 0,
  require_captcha BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- 4. Document versions / undo (21.8)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS document_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_num INT NOT NULL,
  data JSONB NOT NULL,
  changed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  change_summary TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (document_id, version_num)
);

-- ---------------------------------------------------------------------------
-- 5. Comments / @mentions (21.11)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS document_comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  workspace_id UUID REFERENCES workspaces(id) ON DELETE CASCADE,
  author_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  author_label TEXT,                    -- for client upload guests
  body TEXT NOT NULL,
  mentions UUID[] NOT NULL DEFAULT '{}',
  parent_id UUID REFERENCES document_comments(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  edited_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS document_comments_doc ON document_comments(document_id, created_at);

-- ---------------------------------------------------------------------------
-- 6. Notification preferences (21.12)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  in_app BOOLEAN NOT NULL DEFAULT TRUE,
  email BOOLEAN NOT NULL DEFAULT TRUE,
  quiet_hours_start INT,                -- 0-23 UTC
  quiet_hours_end INT,
  digest TEXT NOT NULL DEFAULT 'immediate'
    CHECK (digest IN ('immediate','daily','weekly')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- 7. Automation rules (21.13)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS automation_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  condition JSONB NOT NULL,             -- e.g. {supplier_name, total_above}
  action JSONB NOT NULL,                -- e.g. {set_category, require_approval}
  last_fired_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- 8. Saved views (21.10)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS saved_views (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id UUID REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  filters JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_builtin BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Builtin views are created per-user on first GET /api/p3/views if missing (see route).

-- ---------------------------------------------------------------------------
-- 9. Partner programme (21.14) — config only until owner/lawyer approve payouts
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS referral_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accountant_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE UNIQUE,
  code TEXT NOT NULL UNIQUE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS referrals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code_id UUID NOT NULL REFERENCES referral_codes(id) ON DELETE CASCADE,
  referred_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE UNIQUE,
  status TEXT NOT NULL DEFAULT 'signed_up'
    CHECK (status IN ('signed_up','subscribed','credited','blocked')),
  credit_cents INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- 10. Upload chunks (21.6 resumable)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS upload_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id UUID REFERENCES workspaces(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime_type TEXT,
  total_size BIGINT NOT NULL,
  chunk_size INT NOT NULL DEFAULT 1048576,
  received_bytes BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','complete','aborted','expired')),
  storage_key TEXT,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- 11. Bulk fix batches (22.1)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bulk_fix_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id UUID REFERENCES workspaces(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending_review'
    CHECK (status IN ('pending_review','applying','done','cancelled')),
  group_a JSONB NOT NULL DEFAULT '[]'::jsonb,  -- code-fixable
  group_b JSONB NOT NULL DEFAULT '[]'::jsonb,  -- AI-proposed
  group_c JSONB NOT NULL DEFAULT '[]'::jsonb,  -- unfixable
  approved_a BOOLEAN NOT NULL DEFAULT FALSE,
  approved_b_ids UUID[] NOT NULL DEFAULT '{}',
  summary JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

-- ---------------------------------------------------------------------------
-- 12. Key rotation audit (10.1)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS key_rotation_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key_name TEXT NOT NULL,               -- ENCRYPTION_KEY, JWT_SECRET, ...
  rotated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Feature flags for P3
INSERT INTO feature_flags (key, enabled, description) VALUES
  ('EMAIL_IN_ENABLED', TRUE, 'Per-workspace email-in addresses'),
  ('CLIENT_UPLOAD_LINKS_ENABLED', TRUE, 'Accountant client upload links'),
  ('BULK_FIX_ENABLED', TRUE, 'Bulk fix-all for wrong invoices'),
  ('PARTNER_PROGRAMME_ENABLED', FALSE, 'Referral credits — owner/lawyer must approve before enable')
ON CONFLICT (key) DO NOTHING;

COMMIT;
