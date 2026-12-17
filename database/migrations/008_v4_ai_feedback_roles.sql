-- v4.0 AI feedback, trial ratings, reviewer role support
BEGIN;

-- Extend users role check to include reviewer, admin, accountant, member
-- (PostgreSQL CHECK constraints cannot be altered easily; add a new constraint after drop if needed)
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('user','member','accountant','admin','owner','reviewer'));

-- Reviewer country scope
CREATE TABLE IF NOT EXISTS reviewer_scopes (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL REFERENCES country_packs(code) ON DELETE CASCADE,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  granted_by UUID REFERENCES users(id),
  PRIMARY KEY (user_id, country_code)
);

-- Trial end feedback / ratings
CREATE TABLE IF NOT EXISTS trial_feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating SMALLINT CHECK (rating BETWEEN 1 AND 5),
  what_went_wrong TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- AI usage tracking (for plan limits)
CREATE TABLE IF NOT EXISTS ai_usage (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id UUID REFERENCES workspaces(id) ON DELETE SET NULL,
  tokens_in INT NOT NULL DEFAULT 0,
  tokens_out INT NOT NULL DEFAULT 0,
  model TEXT,
  purpose TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_user_month ON ai_usage(user_id, created_at);

-- Per-user AI preferences
CREATE TABLE IF NOT EXISTS ai_preferences (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  language TEXT DEFAULT 'en',
  tone TEXT DEFAULT 'professional',
  default_workspace_id UUID REFERENCES workspaces(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMIT;
