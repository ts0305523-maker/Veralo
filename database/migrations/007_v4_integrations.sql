-- v4.0 Integrations registry and connector status (honest states only)
BEGIN;

CREATE TABLE IF NOT EXISTS integration_registry (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,           -- e.g. ksef, etims, fakturownia
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('government','accounting','payment')),
  country_code TEXT,                  -- null = multi/generic
  official_docs_url TEXT,
  status TEXT NOT NULL DEFAULT 'not_implemented'
    CHECK (status IN (
      'not_implemented','configuration_required','awaiting_authorisation',
      'adapter_unavailable','service_unavailable','sandbox_connected',
      'sandbox_verified','certification_pending','certification_approved',
      'production_enabled','operational','degraded','suspended','retired'
    )),
  capabilities JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_health_check TIMESTAMPTZ,
  last_success_at TIMESTAMPTZ,
  health_details JSONB,
  operator_guide TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO integration_registry (code, name, category, country_code, official_docs_url, status, operator_guide) VALUES
  ('ksef', 'Poland KSeF', 'government', 'PL',
   'https://ksef.podatki.gov.pl/',
   'not_implemented',
   'Verify CURRENT official API version, FA schema, auth method, sandbox vs production URLs from https://ksef.podatki.gov.pl/. Production only after official testing/authorisation. Env: KSEF_API_BASE_URL, KSEF_CERTIFICATE_PATH, KSEF_CONNECTOR_ENABLED.'),
  ('etims', 'Kenya eTIMS', 'government', 'KE',
   'https://www.kra.go.ke/',
   'not_implemented',
   'Verify CURRENT KRA documentation (OSCU/VSCU/other). Sandbox testing and KRA approval required before production. Env: ETIMS_API_BASE_URL, ETIMS_API_KEY, ETIMS_CONNECTOR_ENABLED.'),
  ('fakturownia', 'Fakturownia', 'accounting', NULL, NULL, 'not_implemented',
   'Obtain API credentials from Fakturownia account. Implement real adapter against current official API before removing 501.'),
  ('wfirma', 'wFirma', 'accounting', NULL, NULL, 'not_implemented',
   'Obtain API credentials from wFirma. Implement real adapter against current official API before removing 501.'),
  ('infakt', 'inFakt', 'accounting', NULL, NULL, 'not_implemented',
   'Obtain API credentials from inFakt. Implement real adapter against current official API before removing 501.'),
  ('ifirma', 'iFirma', 'accounting', NULL, NULL, 'not_implemented',
   'Obtain API credentials from iFirma. Implement real adapter against current official API before removing 501.'),
  ('generic_api', 'Generic configurable API', 'accounting', NULL, NULL, 'not_implemented',
   'Configurable REST adapter; owner supplies base URL, auth scheme and field mappings.')
ON CONFLICT (code) DO NOTHING;

-- Connector credentials (encrypted at rest via existing ENCRYPTION_KEY pattern)
CREATE TABLE IF NOT EXISTS connector_credentials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID REFERENCES workspaces(id) ON DELETE CASCADE,
  integration_code TEXT NOT NULL REFERENCES integration_registry(code),
  encrypted_payload TEXT NOT NULL,  -- AES via crypto.js
  label TEXT,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (workspace_id, integration_code, label)
);

COMMIT;
