-- 013: organisation tenancy, collaboration, evidence-backed fixes and audit trail.
BEGIN;
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS organisation_id UUID;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS ocr_metadata JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE users ADD COLUMN IF NOT EXISTS subscription_cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS subscription_cancel_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS organisations (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 plan_id TEXT NOT NULL DEFAULT 'free', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='workspaces_organisation_fk') THEN ALTER TABLE workspaces ADD CONSTRAINT workspaces_organisation_fk FOREIGN KEY(organisation_id) REFERENCES organisations(id) ON DELETE SET NULL; END IF; END $$;
CREATE TABLE IF NOT EXISTS organisation_members (
 organisation_id UUID NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
 user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 role TEXT NOT NULL CHECK(role IN ('owner','admin','accountant','reviewer','member','viewer')),
 invited_by UUID REFERENCES users(id), joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY(organisation_id,user_id)
);
CREATE TABLE IF NOT EXISTS workspace_members (
 workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 role TEXT NOT NULL CHECK(role IN ('owner','admin','accountant','reviewer','viewer')),
 added_by UUID REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY(workspace_id,user_id)
);
CREATE TABLE IF NOT EXISTS organisation_invites (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organisation_id UUID NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
 email_normalized TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','accountant','reviewer','member','viewer')),
 token_hash TEXT NOT NULL UNIQUE, expires_at TIMESTAMPTZ NOT NULL, accepted_at TIMESTAMPTZ,
 invited_by UUID NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS customer_records (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 customer_name TEXT NOT NULL, customer_ref TEXT, reviewer_user_id UUID REFERENCES users(id), reviewer_status TEXT NOT NULL DEFAULT 'unassigned'
 CHECK(reviewer_status IN ('unassigned','pending','in_review','approved','changes_requested')),
 reviewer_notes TEXT, created_by UUID REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS central_audit_log (
 id BIGSERIAL PRIMARY KEY, organisation_id UUID REFERENCES organisations(id) ON DELETE SET NULL,
 workspace_id UUID REFERENCES workspaces(id) ON DELETE SET NULL, actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
 action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT, ip_address INET, user_agent TEXT,
 evidence JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS central_audit_org_date ON central_audit_log(organisation_id,created_at DESC);
CREATE INDEX IF NOT EXISTS central_audit_workspace_date ON central_audit_log(workspace_id,created_at DESC);

CREATE TABLE IF NOT EXISTS fix_proposals (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE, created_by UUID REFERENCES users(id),
 status TEXT NOT NULL DEFAULT 'proposed' CHECK(status IN ('proposed','approved','rejected','applied')),
 proposal JSONB NOT NULL, evidence JSONB NOT NULL DEFAULT '[]'::jsonb, corrected_snapshot JSONB, corrected_document_id UUID REFERENCES documents(id) ON DELETE SET NULL,
 reviewed_by UUID REFERENCES users(id), reviewed_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS workspace_comments (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 document_id UUID REFERENCES documents(id) ON DELETE CASCADE, user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 4000), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS saved_views (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, filters JSONB NOT NULL DEFAULT '{}'::jsonb,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE(workspace_id,user_id,name)
);
CREATE TABLE IF NOT EXISTS user_notifications (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 type TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, read_at TIMESTAMPTZ, data JSONB NOT NULL DEFAULT '{}'::jsonb,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS email_in_settings (
 organisation_id UUID PRIMARY KEY REFERENCES organisations(id) ON DELETE CASCADE,
 inbound_address TEXT UNIQUE, enabled BOOLEAN NOT NULL DEFAULT FALSE, verified_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Existing workspace owners become organisation owners; one organisation per legacy owner.
INSERT INTO organisations(name,owner_user_id,plan_id)
 SELECT 'Workspace of '||COALESCE(u.email,'user'),u.id,COALESCE(u.plan,'free') FROM users u
 WHERE EXISTS(SELECT 1 FROM workspaces w WHERE w.owner_user_id=u.id)
 AND NOT EXISTS(SELECT 1 FROM organisations o WHERE o.owner_user_id=u.id)
 ON CONFLICT DO NOTHING;
INSERT INTO organisation_members(organisation_id,user_id,role)
 SELECT id,owner_user_id,'owner' FROM organisations ON CONFLICT DO NOTHING;
UPDATE workspaces w SET organisation_id=o.id FROM organisations o WHERE o.owner_user_id=w.owner_user_id AND w.organisation_id IS NULL;
INSERT INTO workspace_members(workspace_id,user_id,role)
 SELECT id,owner_user_id,'owner' FROM workspaces ON CONFLICT DO NOTHING;
-- Additional quota dimensions. -1 means unlimited; 0 means disabled.
INSERT INTO plan_limits(plan_id,limit_key,limit_value) VALUES
 ('free','overage_cap',0),('solo','overage_cap',0),('professional','overage_cap',0),
 ('accountant','overage_cap',0),('accountant_plus','overage_cap',0),('enterprise','overage_cap',-1),
 ('free','connectors_per_month',0),('solo','connectors_per_month',0),('professional','connectors_per_month',1),
 ('accountant','connectors_per_month',15),('accountant_plus','connectors_per_month',50),('enterprise','connectors_per_month',-1)
ON CONFLICT(plan_id,limit_key) DO NOTHING;
COMMIT;
