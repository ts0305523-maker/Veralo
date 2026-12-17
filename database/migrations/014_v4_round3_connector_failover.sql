-- 014: Round 3 connector entitlements and dual-backend safety.
-- Rollback note: drop trigger/function trg_sync_connector_plan, drop tables idempotency_keys,
-- rate_limit_counters, plan_connector_providers; restore plan_limits.connectors values to
-- the pre-migration values only if intentionally reverting this release.
BEGIN;

CREATE TABLE IF NOT EXISTS plan_connector_providers (
  plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN (
    'quickbooks','xero','fakturownia','wfirma','infakt','ifirma','generic_api'
  )),
  PRIMARY KEY (plan_id, provider)
);

INSERT INTO plan_connector_providers(plan_id, provider)
SELECT p.plan_id, v.provider
FROM (VALUES ('professional'),('accountant')) AS p(plan_id)
CROSS JOIN (VALUES ('fakturownia'),('wfirma'),('infakt'),('ifirma')) AS v(provider)
ON CONFLICT DO NOTHING;

INSERT INTO plan_connector_providers(plan_id, provider)
SELECT 'accountant_plus', provider
FROM (VALUES ('fakturownia'),('wfirma'),('infakt'),('ifirma'),
             ('quickbooks'),('xero'),('generic_api')) AS v(provider)
ON CONFLICT DO NOTHING;

INSERT INTO plan_connector_providers(plan_id, provider)
SELECT 'enterprise', provider
FROM (VALUES ('fakturownia'),('wfirma'),('infakt'),('ifirma'),
             ('quickbooks'),('xero'),('generic_api')) AS v(provider)
ON CONFLICT DO NOTHING;

UPDATE plan_limits SET limit_value = 15
 WHERE plan_id='accountant' AND limit_key='connectors';
UPDATE plan_limits SET limit_value = 50
 WHERE plan_id='accountant_plus' AND limit_key='connectors';
UPDATE plan_limits SET limit_value = 15
 WHERE plan_id='accountant' AND limit_key='connectors_per_month';
UPDATE plan_limits SET limit_value = 50
 WHERE plan_id='accountant_plus' AND limit_key='connectors_per_month';

-- Keep the machine state explicit; credentials remain encrypted while paused.
ALTER TABLE oauth_connections DROP CONSTRAINT IF EXISTS oauth_connections_status_check;
ALTER TABLE oauth_connections ADD CONSTRAINT oauth_connections_status_check CHECK (status IN (
  'awaiting_credentials','awaiting_provider_approval','authorized',
  'token_expired','revoked','error','adapter_unavailable','paused_not_in_plan'
));

CREATE INDEX IF NOT EXISTS oauth_connections_workspace_provider_idx
  ON oauth_connections(workspace_id,provider);

CREATE OR REPLACE FUNCTION enforce_one_provider_per_workspace()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  org UUID;
  lock_key TEXT;
BEGIN
  IF NEW.status IN ('revoked','error') THEN
    RETURN NEW;
  END IF;

  SELECT organisation_id INTO org
    FROM organisation_members
   WHERE user_id=NEW.user_id
   ORDER BY CASE WHEN role='owner' THEN 0 ELSE 1 END, joined_at ASC
   LIMIT 1;

  lock_key := COALESCE(NEW.workspace_id::text,org::text,NEW.user_id::text)
              || ':' || NEW.provider;
  PERFORM pg_advisory_xact_lock(hashtext(lock_key));

  IF EXISTS (
    SELECT 1
      FROM oauth_connections c
     WHERE c.id IS DISTINCT FROM NEW.id
       AND c.provider=NEW.provider
       AND c.status NOT IN ('revoked','error')
       AND (
         (NEW.workspace_id IS NOT NULL AND c.workspace_id=NEW.workspace_id)
         OR
         (NEW.workspace_id IS NULL AND c.workspace_id IS NULL AND (
           (org IS NOT NULL AND c.user_id IN (
             SELECT user_id FROM organisation_members WHERE organisation_id=org
           ))
           OR (org IS NULL AND c.user_id=NEW.user_id)
         ))
       )
  ) THEN
    RAISE EXCEPTION 'Provider already connected for this workspace'
      USING ERRCODE='23505', CONSTRAINT='oauth_connections_workspace_provider_org_unique';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_one_provider_per_workspace ON oauth_connections;
CREATE TRIGGER trg_one_provider_per_workspace
BEFORE INSERT OR UPDATE OF user_id,provider,workspace_id
ON oauth_connections
FOR EACH ROW EXECUTE FUNCTION enforce_one_provider_per_workspace();

CREATE TABLE IF NOT EXISTS idempotency_keys (
  id BIGSERIAL PRIMARY KEY,
  idempotency_key TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_status INTEGER,
  response_body JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  UNIQUE (idempotency_key, user_id, method, path)
);
CREATE INDEX IF NOT EXISTS idempotency_keys_expiry ON idempotency_keys(expires_at);

CREATE TABLE IF NOT EXISTS rate_limit_counters (
  window_start TIMESTAMPTZ NOT NULL,
  key TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY(window_start,key)
);
CREATE INDEX IF NOT EXISTS rate_limit_counters_expiry ON rate_limit_counters(expires_at);

CREATE OR REPLACE FUNCTION sync_connector_plan_entitlements()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  org UUID;
  org_owner UUID;
  connection_limit INTEGER;
  changed RECORD;
BEGIN
  IF NEW.plan IS DISTINCT FROM OLD.plan THEN
    SELECT o.id,o.owner_user_id INTO org,org_owner
      FROM organisations o
      JOIN organisation_members m ON m.organisation_id=o.id
     WHERE m.user_id=NEW.id
     ORDER BY CASE WHEN o.owner_user_id=NEW.id THEN 0 ELSE 1 END
     LIMIT 1;

    -- A member cannot change the organisation's subscription by editing their own user row.
    IF org IS NOT NULL AND org_owner <> NEW.id THEN
      RETURN NEW;
    END IF;

    IF org IS NOT NULL THEN
      UPDATE organisations SET plan_id=NEW.plan,updated_at=NOW() WHERE id=org;
    END IF;

    SELECT COALESCE((
      SELECT limit_value::integer FROM plan_limits
      WHERE plan_id=NEW.plan AND limit_key='connectors'
    ),0) INTO connection_limit;

    FOR changed IN
      UPDATE oauth_connections c
         SET status='paused_not_in_plan',
             meta=COALESCE(c.meta,'{}'::jsonb) ||
                  jsonb_build_object(
                    'paused_previous_status',
                    COALESCE(c.meta->>'paused_previous_status',c.status),
                    'paused_reason','not_in_plan'
                  ),
             updated_at=NOW()
       WHERE ((org IS NOT NULL AND c.user_id IN (
                 SELECT user_id FROM organisation_members WHERE organisation_id=org
               )) OR (org IS NULL AND c.user_id=NEW.id))
         AND c.status NOT IN ('revoked','error')
         AND (c.status <> 'paused_not_in_plan'
              OR c.meta->>'paused_reason' IS DISTINCT FROM 'not_in_plan')
         AND NOT EXISTS (
           SELECT 1 FROM plan_connector_providers pp
           WHERE pp.plan_id=NEW.plan AND pp.provider=c.provider
         )
       RETURNING c.id,c.provider
    LOOP
      INSERT INTO central_audit_log(organisation_id,actor_user_id,action,entity_type,entity_id,evidence)
      VALUES(org,NULL,'connector_paused_plan_downgrade','oauth_connection',changed.id::text,
             jsonb_build_object('provider',changed.provider,'new_plan',NEW.plan,'instance_id',current_setting('application_name',true)));
    END LOOP;

    FOR changed IN
      WITH ranked AS (
        SELECT c.id,
               ROW_NUMBER() OVER (ORDER BY c.created_at,c.id) AS position
          FROM oauth_connections c
         WHERE ((org IS NOT NULL AND c.user_id IN (
                   SELECT user_id FROM organisation_members WHERE organisation_id=org
                 )) OR (org IS NULL AND c.user_id=NEW.id))
           AND c.status NOT IN ('revoked','error')
           AND EXISTS (
             SELECT 1 FROM plan_connector_providers pp
             WHERE pp.plan_id=NEW.plan AND pp.provider=c.provider
           )
      )
      UPDATE oauth_connections c
         SET status='paused_not_in_plan',
             meta=COALESCE(c.meta,'{}'::jsonb) ||
                  jsonb_build_object(
                    'paused_previous_status',
                    COALESCE(c.meta->>'paused_previous_status',c.status),
                    'paused_reason','connection_limit'
                  ),
             updated_at=NOW()
        FROM ranked r
       WHERE c.id=r.id
         AND connection_limit >= 0
         AND r.position > connection_limit
         AND (c.status <> 'paused_not_in_plan'
              OR c.meta->>'paused_reason' IS DISTINCT FROM 'connection_limit')
       RETURNING c.id,c.provider
    LOOP
      INSERT INTO central_audit_log(organisation_id,actor_user_id,action,entity_type,entity_id,evidence)
      VALUES(org,NULL,'connector_paused_connection_limit','oauth_connection',changed.id::text,
             jsonb_build_object('provider',changed.provider,'new_plan',NEW.plan,
                                'connection_limit',connection_limit,
                                'instance_id',current_setting('application_name',true)));
    END LOOP;

    FOR changed IN
      WITH ranked AS (
        SELECT c.id,
               ROW_NUMBER() OVER (ORDER BY c.created_at,c.id) AS position
          FROM oauth_connections c
         WHERE ((org IS NOT NULL AND c.user_id IN (
                   SELECT user_id FROM organisation_members WHERE organisation_id=org
                 )) OR (org IS NULL AND c.user_id=NEW.id))
           AND c.status NOT IN ('revoked','error')
           AND EXISTS (
             SELECT 1 FROM plan_connector_providers pp
             WHERE pp.plan_id=NEW.plan AND pp.provider=c.provider
           )
      )
      UPDATE oauth_connections c
         SET status=CASE
               WHEN c.meta->>'paused_previous_status' IN ('authorized','awaiting_credentials',
                    'awaiting_provider_approval','token_expired','adapter_unavailable')
               THEN c.meta->>'paused_previous_status'
               ELSE 'awaiting_credentials'
             END,
             meta=c.meta - 'paused_previous_status' - 'paused_reason',
             updated_at=NOW()
        FROM ranked r
       WHERE c.id=r.id
         AND c.status='paused_not_in_plan'
         AND (connection_limit < 0 OR r.position <= connection_limit)
       RETURNING c.id,c.provider
    LOOP
      INSERT INTO central_audit_log(organisation_id,actor_user_id,action,entity_type,entity_id,evidence)
      VALUES(org,NULL,'connector_resumed_plan_upgrade','oauth_connection',changed.id::text,
             jsonb_build_object('provider',changed.provider,'new_plan',NEW.plan,'instance_id',current_setting('application_name',true)));
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_connector_plan ON users;
CREATE TRIGGER trg_sync_connector_plan
AFTER UPDATE OF plan ON users
FOR EACH ROW EXECUTE FUNCTION sync_connector_plan_entitlements();

COMMIT;
