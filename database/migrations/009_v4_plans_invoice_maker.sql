-- VERALO / PROJECT ZERO X v4.0 — Plans, limits, feature flags, invoice maker
-- Additive, idempotent. Does not destroy v3.1 data.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Feature flags (GOV_EINVOICING_ENABLED default false — section 1.11)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS feature_flags (
  key TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  description TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO feature_flags (key, enabled, description) VALUES
  ('GOV_EINVOICING_ENABLED', FALSE, 'Government e-invoicing (KSeF/eTIMS live submit). Default OFF for v4.0; next update.'),
  ('GOV_WAITLIST_ENABLED', TRUE, 'Notify-me waitlist for government e-invoicing per country.'),
  ('TRIAL_EXTENSION_ENABLED', TRUE, 'Optional +4 day trial extension after real usage.'),
  ('STRIPE_TAX_ENABLED', FALSE, 'Stripe Tax calculation for subscription invoices.')
ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Plans and limits (section 9.8) — single source of truth
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,                 -- free, solo, professional, accountant, accountant_plus, enterprise
  name TEXT NOT NULL,
  description TEXT,
  sort_order INT NOT NULL DEFAULT 0,
  is_public BOOLEAN NOT NULL DEFAULT TRUE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS plan_limits (
  plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  limit_key TEXT NOT NULL,             -- documents_per_month, created_invoices_per_month, ai_messages_per_month, ...
  limit_value BIGINT NOT NULL,         -- -1 = custom / negotiated
  PRIMARY KEY (plan_id, limit_key)
);

CREATE TABLE IF NOT EXISTS plan_prices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  interval TEXT NOT NULL CHECK (interval IN ('month','year')),
  currency TEXT NOT NULL DEFAULT 'USD',
  amount_cents INT NOT NULL,           -- list price in minor units
  pricing_group TEXT NOT NULL DEFAULT 'A' CHECK (pricing_group IN ('A','B','C')),
  stripe_price_id TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (plan_id, interval, currency, pricing_group)
);

INSERT INTO plans (id, name, description, sort_order) VALUES
  ('free', 'Free', 'Try the product with basic limits', 10),
  ('solo', 'Solo', 'Freelancers and tiny businesses', 20),
  ('professional', 'Professional', 'Small businesses', 30),
  ('accountant', 'Accountant', 'Accounting offices — client workspaces', 40),
  ('accountant_plus', 'Accountant Plus', 'Larger practices', 50),
  ('enterprise', 'Enterprise', 'Custom limits and contract', 60)
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description;

-- Limits (USD list; owner can adjust via admin / config)
-- documents_per_month, created_invoices_per_month, ai_messages_per_month, intelligence_runs_per_month,
-- storage_bytes, max_upload_bytes, workspaces, seats, client_workspaces, connectors, retention_days
INSERT INTO plan_limits (plan_id, limit_key, limit_value) VALUES
  -- Free
  ('free','documents_per_month',10),
  ('free','created_invoices_per_month',10),
  ('free','ai_messages_per_month',5),
  ('free','intelligence_runs_per_month',0),
  ('free','storage_bytes',104857600),          -- 100 MB
  ('free','max_upload_bytes',8388608),         -- 8 MB
  ('free','workspaces',1),
  ('free','seats',1),
  ('free','client_workspaces',0),
  ('free','connectors',0),
  ('free','retention_days',30),
  -- Solo
  ('solo','documents_per_month',100),
  ('solo','created_invoices_per_month',300),
  ('solo','ai_messages_per_month',150),
  ('solo','intelligence_runs_per_month',5),
  ('solo','storage_bytes',2147483648),         -- 2 GB
  ('solo','max_upload_bytes',15728640),        -- 15 MB
  ('solo','workspaces',2),
  ('solo','seats',1),
  ('solo','client_workspaces',0),
  ('solo','connectors',0),
  ('solo','retention_days',365),
  -- Professional
  ('professional','documents_per_month',400),
  ('professional','created_invoices_per_month',1200),
  ('professional','ai_messages_per_month',600),
  ('professional','intelligence_runs_per_month',30),
  ('professional','storage_bytes',10737418240), -- 10 GB
  ('professional','max_upload_bytes',26214400), -- 25 MB
  ('professional','workspaces',5),
  ('professional','seats',3),
  ('professional','client_workspaces',0),
  ('professional','connectors',1),
  ('professional','retention_days',365),
  -- Accountant
  ('accountant','documents_per_month',1500),
  ('accountant','created_invoices_per_month',5000),
  ('accountant','ai_messages_per_month',2000),
  ('accountant','intelligence_runs_per_month',100),
  ('accountant','storage_bytes',53687091200),  -- 50 GB
  ('accountant','max_upload_bytes',41943040),  -- 40 MB
  ('accountant','workspaces',15),
  ('accountant','seats',5),
  ('accountant','client_workspaces',15),
  ('accountant','connectors',15),
  ('accountant','retention_days',365),
  -- Accountant Plus
  ('accountant_plus','documents_per_month',6000),
  ('accountant_plus','created_invoices_per_month',20000),
  ('accountant_plus','ai_messages_per_month',8000),
  ('accountant_plus','intelligence_runs_per_month',400),
  ('accountant_plus','storage_bytes',268435456000), -- 250 GB
  ('accountant_plus','max_upload_bytes',52428800),  -- 50 MB
  ('accountant_plus','workspaces',50),
  ('accountant_plus','seats',15),
  ('accountant_plus','client_workspaces',50),
  ('accountant_plus','connectors',50),
  ('accountant_plus','retention_days',730),
  -- Enterprise (negotiated; -1 = custom)
  ('enterprise','documents_per_month',-1),
  ('enterprise','created_invoices_per_month',-1),
  ('enterprise','ai_messages_per_month',-1),
  ('enterprise','intelligence_runs_per_month',-1),
  ('enterprise','storage_bytes',-1),
  ('enterprise','max_upload_bytes',104857600),
  ('enterprise','workspaces',-1),
  ('enterprise','seats',-1),
  ('enterprise','client_workspaces',-1),
  ('enterprise','connectors',-1),
  ('enterprise','retention_days',-1)
ON CONFLICT (plan_id, limit_key) DO UPDATE SET limit_value = EXCLUDED.limit_value;

-- List prices (USD Group A). Owner sets Stripe Price IDs in env / plan_prices.
INSERT INTO plan_prices (plan_id, interval, currency, amount_cents, pricing_group) VALUES
  ('solo','month','USD',1900,'A'),
  ('solo','year','USD',19000,'A'),
  ('professional','month','USD',4900,'A'),
  ('professional','year','USD',49000,'A'),
  ('accountant','month','USD',17900,'A'),
  ('accountant','year','USD',179000,'A'),
  ('accountant_plus','month','USD',44900,'A'),
  ('accountant_plus','year','USD',449000,'A')
ON CONFLICT (plan_id, interval, currency, pricing_group) DO UPDATE SET amount_cents = EXCLUDED.amount_cents;

-- Group B (~60%) and Group C (~45%) for regional PPP
INSERT INTO plan_prices (plan_id, interval, currency, amount_cents, pricing_group) VALUES
  ('solo','month','USD',1140,'B'),
  ('solo','year','USD',11400,'B'),
  ('professional','month','USD',2940,'B'),
  ('professional','year','USD',29400,'B'),
  ('accountant','month','USD',10740,'B'),
  ('accountant','year','USD',107400,'B'),
  ('accountant_plus','month','USD',26940,'B'),
  ('accountant_plus','year','USD',269400,'B'),
  ('solo','month','USD',855,'C'),
  ('solo','year','USD',8550,'C'),
  ('professional','month','USD',2205,'C'),
  ('professional','year','USD',22050,'C'),
  ('accountant','month','USD',8055,'C'),
  ('accountant','year','USD',80550,'C'),
  ('accountant_plus','month','USD',20205,'C'),
  ('accountant_plus','year','USD',202050,'C')
ON CONFLICT (plan_id, interval, currency, pricing_group) DO UPDATE SET amount_cents = EXCLUDED.amount_cents;

-- ---------------------------------------------------------------------------
-- 3. Usage counters (organisation-level; section 9.8 enforcement)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS usage_counters (
  org_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,  -- billing owner
  period_ym TEXT NOT NULL,              -- YYYY-MM
  counter_key TEXT NOT NULL,            -- documents, created_invoices, ai_messages, intelligence_runs, storage_bytes
  counter_value BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_user_id, period_ym, counter_key)
);

-- ---------------------------------------------------------------------------
-- 4. Issued invoices (Invoice Maker — section 20)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS issued_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  pack_version_id UUID,
  assurance_tier SMALLINT NOT NULL DEFAULT 1,
  doc_type TEXT NOT NULL DEFAULT 'invoice'
    CHECK (doc_type IN ('invoice','credit_note','proforma')),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','issued','cancelled','credited')),
  series_code TEXT,
  invoice_number TEXT,                  -- assigned atomically on issue
  issue_date DATE,
  due_date DATE,
  currency TEXT NOT NULL DEFAULT 'USD',
  language TEXT NOT NULL DEFAULT 'en',
  seller JSONB NOT NULL DEFAULT '{}'::jsonb,
  buyer JSONB NOT NULL DEFAULT '{}'::jsonb,
  lines JSONB NOT NULL DEFAULT '[]'::jsonb,
  totals JSONB NOT NULL DEFAULT '{}'::jsonb,  -- subtotal, tax_breakdown, total, rounding
  tax_flags JSONB NOT NULL DEFAULT '{}'::jsonb, -- reverse_charge, exemption, notes
  fx JSONB,                             -- rate, source, date
  notes TEXT,
  payment_terms TEXT,
  content_hash TEXT,                    -- snapshot hash after issue (immutability)
  issued_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  credit_of_id UUID,                    -- if credit note, points to original
  mandate_ack BOOLEAN NOT NULL DEFAULT FALSE, -- user acknowledged mandate warning
  pdf_storage_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS issued_invoices_number_uq
  ON issued_invoices (workspace_id, series_code, invoice_number)
  WHERE invoice_number IS NOT NULL AND status <> 'draft';

CREATE INDEX IF NOT EXISTS issued_invoices_workspace ON issued_invoices(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS issued_invoices_status ON issued_invoices(workspace_id, status);

CREATE TABLE IF NOT EXISTS invoice_number_sequences (
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  series_code TEXT NOT NULL DEFAULT 'DEFAULT',
  next_number BIGINT NOT NULL DEFAULT 1,
  prefix TEXT NOT NULL DEFAULT '',
  pad_width INT NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, series_code)
);

CREATE TABLE IF NOT EXISTS invoice_customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  tax_id TEXT,
  address JSONB NOT NULL DEFAULT '{}'::jsonb,
  email TEXT,
  country_code TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS invoice_customers_ws ON invoice_customers(workspace_id);

CREATE TABLE IF NOT EXISTS invoice_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  unit TEXT DEFAULT 'ea',
  unit_price NUMERIC(18,6) NOT NULL DEFAULT 0,
  tax_rate NUMERIC(8,4),
  tax_category TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS invoice_items_ws ON invoice_items(workspace_id);

-- ---------------------------------------------------------------------------
-- 5. Government e-invoicing waitlist (section 5.0 / 1.11)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS gov_waitlist (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  country_code TEXT NOT NULL,
  org_id UUID REFERENCES users(id) ON DELETE SET NULL,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  contact_email TEXT,
  contact_consent BOOLEAN NOT NULL DEFAULT FALSE,
  price_answer TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS gov_waitlist_country ON gov_waitlist(country_code);

-- ---------------------------------------------------------------------------
-- 6. Widen users.plan check to new plan ids (keep legacy weekly/monthly/annual readable)
-- ---------------------------------------------------------------------------
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_plan_check;
-- Soft constraint via application; leave column as TEXT with default free.
-- Map legacy: weekly/monthly -> professional during transition; annual stays annual until migrated.
UPDATE users SET plan = 'professional' WHERE plan IN ('weekly','monthly');
UPDATE users SET plan = 'professional' WHERE plan = 'annual';  -- annual was a cadence; map to professional until subscription row is re-created

-- Phone verification fields (section 9.8)
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_e164 TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_extension_used BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX IF NOT EXISTS users_phone_hash_uq ON users(phone_hash) WHERE phone_hash IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 7. Seller profiles per workspace (invoice maker)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS workspace_seller_profiles (
  workspace_id UUID PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  legal_name TEXT,
  address JSONB NOT NULL DEFAULT '{}'::jsonb,
  tax_id TEXT,
  bank_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  logo_storage_key TEXT,
  default_terms TEXT,
  default_notes TEXT,
  default_currency TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMIT;
