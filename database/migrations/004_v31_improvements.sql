-- PROJECT ZERO X v3.1 additive migration
ALTER TABLE exception_alerts ADD COLUMN IF NOT EXISTS resolved_by UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE exception_alerts ADD COLUMN IF NOT EXISTS resolution_note TEXT;
ALTER TABLE intelligence_runs ADD COLUMN IF NOT EXISTS project_id UUID;
CREATE INDEX IF NOT EXISTS exception_alerts_open ON exception_alerts(user_id, resolved_at) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS workflow_recommendations_open ON workflow_recommendations(user_id, dismissed_at) WHERE dismissed_at IS NULL;
