-- v4.0 completion foundation. Additive only; v3.1 rollback is deploy-only because
-- legacy code ignores these new tables/columns. Do not edit migrations 001-011.
BEGIN;
ALTER TABLE processing_jobs DROP CONSTRAINT IF EXISTS processing_jobs_job_type_check;
ALTER TABLE processing_jobs ADD CONSTRAINT processing_jobs_job_type_check CHECK(job_type IN ('scan','rasterise','ocr','extract','classify','validate','export','bulk_fix','retention_delete','pack_research','pack_source_check','email_send','digest','sync','retention','malware_scan','backup_test'));
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_plan_check;
UPDATE users SET plan='professional' WHERE plan IN ('weekly','monthly','annual');
ALTER TABLE users ADD CONSTRAINT users_plan_check CHECK(plan IN ('free','solo','professional','accountant','accountant_plus','enterprise'));
ALTER TABLE users ALTER COLUMN country_code DROP DEFAULT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS billing_country CHAR(2);
ALTER TABLE users ADD COLUMN IF NOT EXISTS pricing_group CHAR(1);
ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_last_event_created BIGINT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS grace_until TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS paid_plan_before_past_due TEXT;
ALTER TABLE billing_events ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE billing_events ADD COLUMN IF NOT EXISTS stripe_created BIGINT;
ALTER TABLE billing_events ADD COLUMN IF NOT EXISTS payload JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE workspaces ALTER COLUMN country_code DROP DEFAULT;
ALTER TABLE documents ALTER COLUMN country_code DROP DEFAULT;
ALTER TABLE upload_sessions ADD COLUMN IF NOT EXISTS storage_upload_id TEXT;
ALTER TABLE upload_sessions ADD COLUMN IF NOT EXISTS staging_bucket TEXT;
ALTER TABLE upload_sessions ADD COLUMN IF NOT EXISTS staging_complete BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE upload_sessions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE TABLE IF NOT EXISTS upload_session_parts(session_id UUID NOT NULL REFERENCES upload_sessions(id) ON DELETE CASCADE,part_number INT NOT NULL,etag TEXT NOT NULL,checksum_sha256 TEXT NOT NULL,size_bytes BIGINT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),PRIMARY KEY(session_id,part_number));
ALTER TABLE client_upload_links ADD COLUMN IF NOT EXISTS password_attempts SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE client_upload_links ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;
ALTER TABLE client_upload_links ADD COLUMN IF NOT EXISTS require_captcha BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE document_objects ADD COLUMN IF NOT EXISTS upload_status TEXT NOT NULL DEFAULT 'stored';
ALTER TABLE document_objects ADD COLUMN IF NOT EXISTS scan_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE document_objects ADD COLUMN IF NOT EXISTS quarantined_at TIMESTAMPTZ;
ALTER TABLE document_objects ADD COLUMN IF NOT EXISTS page_count INT;
ALTER TABLE document_objects ADD COLUMN IF NOT EXISTS detected_language TEXT;
ALTER TABLE processing_jobs ADD COLUMN IF NOT EXISTS progress SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE processing_jobs ADD COLUMN IF NOT EXISTS step_name TEXT;
ALTER TABLE processing_jobs ADD COLUMN IF NOT EXISTS heartbeat_at TIMESTAMPTZ;
UPDATE processing_jobs SET heartbeat_at=COALESCE(heartbeat_at,locked_at,updated_at,created_at) WHERE status='running';
ALTER TABLE processing_jobs ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
ALTER TABLE processing_jobs ADD COLUMN IF NOT EXISTS dead_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS processing_jobs_idempotency ON processing_jobs(idempotency_key) WHERE idempotency_key IS NOT NULL;
ALTER TABLE rule_reports ADD COLUMN IF NOT EXISTS reporting_workspace_id UUID REFERENCES workspaces(id) ON DELETE SET NULL;
ALTER TABLE rule_reports ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE UNIQUE INDEX IF NOT EXISTS rule_reports_one_per_workspace_rule_doc ON rule_reports(COALESCE(reporting_workspace_id,workspace_id),country_code,rule_id,COALESCE(document_id,'00000000-0000-0000-0000-000000000000'::uuid)) WHERE status IN ('open','flagged');
CREATE INDEX IF NOT EXISTS rule_reports_distinct_workspace ON rule_reports(country_code,rule_id,created_at) WHERE status IN ('open','flagged');
ALTER TABLE documents ADD COLUMN IF NOT EXISTS validation_findings JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS pack_version_id UUID;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS assurance_tier SMALLINT NOT NULL DEFAULT 1;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS storage_object_id UUID;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS document_type TEXT NOT NULL DEFAULT 'invoice';
ALTER TABLE documents ADD COLUMN IF NOT EXISTS fx_rate NUMERIC(24,12);
ALTER TABLE documents ADD COLUMN IF NOT EXISTS fx_source TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS fx_rate_date DATE;
CREATE TABLE IF NOT EXISTS ai_tool_calls (id UUID PRIMARY KEY DEFAULT gen_random_uuid(),user_id UUID REFERENCES users(id) ON DELETE SET NULL,workspace_id UUID REFERENCES workspaces(id) ON DELETE SET NULL,document_id UUID REFERENCES documents(id) ON DELETE SET NULL,proposal JSONB NOT NULL,status TEXT NOT NULL DEFAULT 'proposed',created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE TABLE IF NOT EXISTS provider_requests (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), provider TEXT NOT NULL, key_slot TEXT, task TEXT NOT NULL,
 plan TEXT, user_id UUID REFERENCES users(id) ON DELETE SET NULL, success BOOLEAN NOT NULL,
 tokens_in BIGINT NOT NULL DEFAULT 0, tokens_out BIGINT NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS provider_requests_month ON provider_requests(provider,created_at);
CREATE TABLE IF NOT EXISTS quota_alerts(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,period_ym TEXT NOT NULL,meter TEXT NOT NULL,threshold SMALLINT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),UNIQUE(user_id,period_ym,meter,threshold));
CREATE TABLE IF NOT EXISTS ai_capacity_alerts (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), provider TEXT NOT NULL, period_ym TEXT NOT NULL,
 threshold SMALLINT NOT NULL, sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE(provider,period_ym,threshold)
);
CREATE TABLE IF NOT EXISTS fx_rates (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), base_currency CHAR(3) NOT NULL, quote_currency CHAR(3) NOT NULL,
 rate NUMERIC(24,12) NOT NULL CHECK(rate>0), source TEXT NOT NULL, rate_date DATE NOT NULL,
 retrieved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), requested_date DATE NOT NULL DEFAULT CURRENT_DATE, UNIQUE(base_currency,quote_currency,requested_date,source)
);
CREATE INDEX IF NOT EXISTS fx_rates_lookup ON fx_rates(base_currency,quote_currency,rate_date DESC);
CREATE TABLE IF NOT EXISTS reviewer_scopes (
 reviewer_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, country_code TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY(reviewer_user_id,country_code)
);
CREATE TABLE IF NOT EXISTS reviewer_profiles (
 user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, qualification TEXT NOT NULL,
 jurisdictions TEXT[] NOT NULL DEFAULT '{}', consent_public_credential BOOLEAN NOT NULL DEFAULT FALSE,
 terms_acknowledged_at TIMESTAMPTZ, totp_enabled BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS reviewer_invites (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), email TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
 country_codes TEXT[] NOT NULL, expires_at TIMESTAMPTZ NOT NULL, accepted_at TIMESTAMPTZ,
 created_by UUID REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS pack_rule_states (
 country_code TEXT NOT NULL, rule_id TEXT NOT NULL, disabled BOOLEAN NOT NULL DEFAULT FALSE,
 disabled_reason TEXT, updated_by UUID REFERENCES users(id), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY(country_code,rule_id)
);
CREATE TABLE IF NOT EXISTS pack_research_runs (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), country_code TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
 started_at TIMESTAMPTZ, completed_at TIMESTAMPTZ, summary JSONB NOT NULL DEFAULT '{}'::jsonb,
 error TEXT, created_by UUID REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS backup_runs (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), kind TEXT NOT NULL, status TEXT NOT NULL,
 size_bytes BIGINT, details JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_enc TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_normalized TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_extension_used BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS phone_verification_attempts(user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,phone_hash TEXT NOT NULL,phone_enc TEXT NOT NULL,attempts SMALLINT NOT NULL DEFAULT 0,expires_at TIMESTAMPTZ NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE TABLE IF NOT EXISTS phone_rate_limits(phone_hash TEXT PRIMARY KEY,request_count SMALLINT NOT NULL DEFAULT 0,window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),locked_until TIMESTAMPTZ,updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
UPDATE users SET email_normalized=LOWER(email) WHERE email_normalized IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS users_email_normalized_unique ON users(email_normalized) WHERE email_normalized IS NOT NULL;
CREATE TABLE IF NOT EXISTS trial_phone_claims (
 phone_hash TEXT PRIMARY KEY, user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE trial_feedback ADD COLUMN IF NOT EXISTS comment TEXT;
CREATE TABLE IF NOT EXISTS trial_feedback (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 rating SMALLINT CHECK(rating BETWEEN 1 AND 5), comment TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS csrf_tokens (
 user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, token_hash TEXT NOT NULL,
 expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO feature_flags(key,enabled,description) VALUES
 ('TRIAL_EXTENSION_ENABLED',TRUE,'One-time four-day trial extension'),
 ('STRIPE_TAX_ENABLED',FALSE,'Stripe Tax requires owner configuration'),
 ('EMAIL_IN_ENABLED',FALSE,'Email-in requires signed inbound provider'),
 ('CLIENT_UPLOAD_LINKS_ENABLED',FALSE,'Client upload links require CAPTCHA and file pipeline'),
 ('BULK_FIX_ENABLED',FALSE,'Bulk fix requires evidence-backed review flow'),
 ('PARTNER_PROGRAMME_ENABLED',FALSE,'Referral programme pending legal approval')
ON CONFLICT(key) DO NOTHING;
COMMIT;
