-- v4.0 Documents, storage metadata, job queue scaffolding
BEGIN;

-- Document processing jobs (Postgres-backed queue fallback when Redis unavailable)
CREATE TABLE IF NOT EXISTS processing_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID REFERENCES workspaces(id) ON DELETE CASCADE,
  document_id UUID,
  job_type TEXT NOT NULL CHECK (job_type IN (
    'ocr','validate','export','sync','retention','malware_scan','backup_test'
  )),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','running','succeeded','failed','dead','cancelled')),
  priority INT NOT NULL DEFAULT 100,
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 5,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  result JSONB,
  error_message TEXT,
  locked_at TIMESTAMPTZ,
  locked_by TEXT,
  run_after TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_jobs_status_run ON processing_jobs(status, run_after)
  WHERE status IN ('queued','running');

-- Object storage references (S3-compatible). Original files are immutable.
CREATE TABLE IF NOT EXISTS document_objects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  document_id UUID,
  storage_key TEXT NOT NULL,
  bucket TEXT,
  content_type TEXT,
  size_bytes BIGINT,
  content_hash TEXT,
  encryption TEXT DEFAULT 'sse',
  original_filename TEXT,
  version INT NOT NULL DEFAULT 1,
  is_original BOOLEAN NOT NULL DEFAULT TRUE,
  malware_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (malware_status IN ('pending','clean','infected','error','skipped')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_doc_objects_ws ON document_objects(workspace_id);

-- Retention policies per workspace
CREATE TABLE IF NOT EXISTS retention_policies (
  workspace_id UUID PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  retain_days INT NOT NULL DEFAULT 2555, -- ~7 years default; owner configurable
  delete_after_export BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Audit extension for v4 actions (if audit_events already exists, this is additive)
CREATE TABLE IF NOT EXISTS audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID,
  workspace_id UUID,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  before_state JSONB,
  after_state JSONB,
  evidence JSONB,
  ip INET,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_events(action, created_at DESC);

COMMIT;
