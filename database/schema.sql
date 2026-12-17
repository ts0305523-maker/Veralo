-- PROJECT ZERO X v2 — Full Schema
-- Country packs + InvoiceBridge + Platform

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Users
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','owner')),
  plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free','weekly','monthly','annual')),
  country_code TEXT DEFAULT 'KE',
  language TEXT DEFAULT 'en',
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  stripe_customer_id TEXT UNIQUE,
  paystack_customer_id TEXT UNIQUE,
  flutterwave_customer_id TEXT UNIQUE,
  stripe_subscription_id TEXT UNIQUE,
  subscription_status TEXT NOT NULL DEFAULT 'inactive',
  current_period_end TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Password reset tokens
CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Email verification tokens
CREATE TABLE IF NOT EXISTS email_verification_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Workspaces (multi-client for accounting offices)
CREATE TABLE IF NOT EXISTS workspaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  country_code TEXT NOT NULL DEFAULT 'KE',
  client_ref TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS workspaces_owner ON workspaces(owner_user_id);

-- Country packs (data-driven rules)
CREATE TABLE IF NOT EXISTS country_packs (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  currency TEXT NOT NULL,
  language_default TEXT NOT NULL DEFAULT 'en',
  e_invoice_system TEXT,
  mandatory_from DATE,
  tax_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  export_formats JSONB NOT NULL DEFAULT '[]'::jsonb,
  rules JSONB NOT NULL DEFAULT '{}'::jsonb,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Documents (InvoiceBridge core)
CREATE TABLE IF NOT EXISTS documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID REFERENCES workspaces(id) ON DELETE SET NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL DEFAULT 'KE',
  source_type TEXT NOT NULL CHECK (source_type IN ('pdf','scan','camera','ksef','etims','manual','import')),
  original_filename TEXT,
  storage_path TEXT,
  status TEXT NOT NULL DEFAULT 'uploaded' CHECK (status IN (
    'uploaded','extracting','extracted','validated','needs_review','approved','exported','rejected','duplicate'
  )),
  extracted_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  validation_errors JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_duplicate BOOLEAN NOT NULL DEFAULT FALSE,
  duplicate_of UUID REFERENCES documents(id),
  confidence NUMERIC(5,4),
  human_reviewed BOOLEAN NOT NULL DEFAULT FALSE,
  reviewed_by UUID REFERENCES users(id),
  reviewed_at TIMESTAMPTZ,
  export_format TEXT,
  exported_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS documents_user ON documents(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS documents_workspace ON documents(workspace_id);
CREATE INDEX IF NOT EXISTS documents_status ON documents(status);

-- AI provider keys (18 slots: 6 providers × 3)
CREATE TABLE IF NOT EXISTS ai_provider_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL CHECK (provider IN ('google','groq','openrouter','mistral','cloudflare','openai')),
  slot INTEGER NOT NULL CHECK (slot BETWEEN 1 AND 3),
  encrypted_value TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  last_used_at TIMESTAMPTZ,
  failure_count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(provider, slot)
);

-- Usage / token tracking
CREATE TABLE IF NOT EXISTS usage_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  provider TEXT,
  model TEXT,
  task TEXT,
  input_tokens INTEGER DEFAULT 0,
  output_tokens INTEGER DEFAULT 0,
  success BOOLEAN NOT NULL DEFAULT FALSE,
  error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS usage_user_date ON usage_events(user_id, created_at DESC);

-- Analytics
CREATE TABLE IF NOT EXISTS analytics_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  anonymous_id TEXT,
  event_name TEXT NOT NULL,
  page TEXT,
  device_class TEXT,
  country_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS analytics_date ON analytics_events(created_at DESC);

-- Billing events (idempotency)
CREATE TABLE IF NOT EXISTS billing_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  provider TEXT DEFAULT 'stripe',
  processed_at TIMESTAMPTZ DEFAULT NOW()
);

-- Audit logs
CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Seed country packs
INSERT INTO country_packs (code, name, currency, language_default, e_invoice_system, mandatory_from, tax_fields, export_formats, rules) VALUES
('KE', 'Kenya', 'KES', 'en', 'eTIMS', '2024-01-01',
 '{"tin":"required","vat":"optional","invoice_number":"required","date":"required","total":"required","supplier_name":"required","buyer_name":"required"}'::jsonb,
 '["etims_xml","csv","pdf"]'::jsonb,
 '{"expense_deductible_requires_etims":true,"camera_capture":true,"phone_first":true}'::jsonb),
('NG', 'Nigeria', 'NGN', 'en', 'National e-Invoicing', '2026-07-01',
 '{"tin":"required","vat":"optional","invoice_number":"required","date":"required","total":"required","supplier_name":"required","buyer_name":"required"}'::jsonb,
 '["xml","csv","pdf"]'::jsonb,
 '{"medium_taxpayers_from":"2026-07-01","small_businesses_from":"2027-01-01","data_residency_check":true}'::jsonb),
('PL', 'Poland', 'PLN', 'pl', 'KSeF', '2026-02-01',
 '{"nip":"required","vat":"required","invoice_number":"required","date":"required","total":"required","net":"required","vat_amount":"required","seller_name":"required","buyer_name":"required"}'::jsonb,
 '["fa3_xml","csv","pdf"]'::jsonb,
 '{"ksef_receiving_mandatory":true,"seller_issues_only":true,"temporary_exemption_pln_10000":true}'::jsonb),
('EG', 'Egypt', 'EGP', 'ar', 'ETA e-Invoicing', '2023-01-01',
 '{"tax_id":"required","vat":"required","invoice_number":"required","date":"required","total":"required"}'::jsonb,
 '["xml","csv"]'::jsonb,
 '{"b2b_mandatory":true,"b2g_mandatory":true}'::jsonb)
ON CONFLICT (code) DO NOTHING;
