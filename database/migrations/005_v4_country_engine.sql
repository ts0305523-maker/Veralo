-- PROJECT ZERO X / VERALO v4.0 — Country Engine
-- Additive, idempotent. Extends existing country_packs / country_pack_versions.
-- Run under existing advisory lock pattern.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Extend country_packs with assurance tier and lifecycle
-- ---------------------------------------------------------------------------
ALTER TABLE country_packs
  ADD COLUMN IF NOT EXISTS assurance_tier SMALLINT NOT NULL DEFAULT 1
    CHECK (assurance_tier IN (1, 2, 3)),
  ADD COLUMN IF NOT EXISTS tier_changed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS tier_reason TEXT,
  ADD COLUMN IF NOT EXISTS currency_default TEXT,
  ADD COLUMN IF NOT EXISTS languages TEXT[] DEFAULT ARRAY['en']::TEXT[],
  ADD COLUMN IF NOT EXISTS tax_system TEXT,
  ADD COLUMN IF NOT EXISTS regional_group TEXT,
  ADD COLUMN IF NOT EXISTS has_level2 BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS pack_status TEXT NOT NULL DEFAULT 'tier_1_active'
    CHECK (pack_status IN (
      'researching','sources_collected','configuring','gate_testing',
      'tier_1_active','tier_2_active','awaiting_review','tier_3_active',
      'update_required','suspended','retired'
    )),
  ADD COLUMN IF NOT EXISTS current_version_id UUID;

-- Backfill currency_default from existing currency column where present
UPDATE country_packs
SET currency_default = COALESCE(currency_default, currency)
WHERE currency_default IS NULL AND currency IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. country_pack_versions extensions
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS country_pack_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  country_code TEXT NOT NULL REFERENCES country_packs(code) ON DELETE CASCADE,
  version_label TEXT NOT NULL,
  rules JSONB NOT NULL DEFAULT '{}'::jsonb,
  schema_version TEXT NOT NULL DEFAULT '1.0',
  changelog TEXT,
  supersedes_version_id UUID,
  gates_result JSONB,
  test_summary JSONB,
  content_hash TEXT,
  effective_from DATE,
  effective_to DATE,
  active BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by UUID
);

-- Add missing columns if table already existed from earlier drafts (003 used "version")
ALTER TABLE country_pack_versions
  ADD COLUMN IF NOT EXISTS version_label TEXT,
  ADD COLUMN IF NOT EXISTS schema_version TEXT DEFAULT '1.0',
  ADD COLUMN IF NOT EXISTS changelog TEXT,
  ADD COLUMN IF NOT EXISTS supersedes_version_id UUID,
  ADD COLUMN IF NOT EXISTS gates_result JSONB,
  ADD COLUMN IF NOT EXISTS test_summary JSONB,
  ADD COLUMN IF NOT EXISTS content_hash TEXT,
  ADD COLUMN IF NOT EXISTS effective_from DATE,
  ADD COLUMN IF NOT EXISTS effective_to DATE,
  ADD COLUMN IF NOT EXISTS active BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS created_by UUID;

-- Backfill version_label from legacy "version" column when present
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'country_pack_versions' AND column_name = 'version'
  ) THEN
    UPDATE country_pack_versions
    SET version_label = COALESCE(version_label, version)
    WHERE version_label IS NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_cpv_country ON country_pack_versions(country_code);
CREATE INDEX IF NOT EXISTS idx_cpv_active ON country_pack_versions(country_code, active) WHERE active = TRUE;

-- ---------------------------------------------------------------------------
-- 3. pack_sources
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pack_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  country_code TEXT NOT NULL REFERENCES country_packs(code) ON DELETE CASCADE,
  url TEXT NOT NULL,
  authority_name TEXT,
  source_type TEXT NOT NULL DEFAULT 'official'
    CHECK (source_type IN ('official','trusted_api','secondary')),
  language TEXT DEFAULT 'en',
  publication_date DATE,
  effective_date DATE,
  retrieved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  content_hash TEXT,
  snapshot_ref TEXT,
  trust_level SMALLINT DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','stale','superseded','rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pack_sources_country ON pack_sources(country_code);

-- ---------------------------------------------------------------------------
-- 4. pack_rule_provenance
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pack_rule_provenance (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_id TEXT NOT NULL,
  version_id UUID NOT NULL REFERENCES country_pack_versions(id) ON DELETE CASCADE,
  source_id UUID REFERENCES pack_sources(id) ON DELETE SET NULL,
  quote_or_locator TEXT,
  confidence NUMERIC(4,3),
  corroborated_by UUID[] DEFAULT ARRAY[]::UUID[],
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_prp_version ON pack_rule_provenance(version_id);

-- ---------------------------------------------------------------------------
-- 5. pack_tests
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pack_tests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id UUID NOT NULL REFERENCES country_pack_versions(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  input_invoice JSONB NOT NULL,
  expected_result JSONB NOT NULL,
  origin TEXT NOT NULL DEFAULT 'generated_property'
    CHECK (origin IN ('official_example','generated_property','generated_defect','reviewer','user_report')),
  last_result JSONB,
  last_run_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pack_tests_version ON pack_tests(version_id);

-- ---------------------------------------------------------------------------
-- 6. pack_gate_runs
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pack_gate_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id UUID NOT NULL REFERENCES country_pack_versions(id) ON DELETE CASCADE,
  gate_name TEXT NOT NULL,
  passed BOOLEAN NOT NULL,
  details JSONB,
  run_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pgr_version ON pack_gate_runs(version_id);

-- ---------------------------------------------------------------------------
-- 7. pack_reviews (human expert)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pack_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id UUID NOT NULL REFERENCES country_pack_versions(id) ON DELETE CASCADE,
  reviewer_user_id UUID NOT NULL REFERENCES users(id),
  decision TEXT NOT NULL CHECK (decision IN ('approve','reject','request_changes')),
  notes TEXT,
  checklist JSONB,
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ,
  qualification_statement TEXT
);
CREATE INDEX IF NOT EXISTS idx_pack_reviews_version ON pack_reviews(version_id);

-- ---------------------------------------------------------------------------
-- 8. pack_change_events
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pack_change_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  country_code TEXT NOT NULL REFERENCES country_packs(code) ON DELETE CASCADE,
  source_id UUID REFERENCES pack_sources(id) ON DELETE SET NULL,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  old_hash TEXT,
  new_hash TEXT,
  diff_summary TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','processed','ignored','alerted'))
);
CREATE INDEX IF NOT EXISTS idx_pce_country ON pack_change_events(country_code);

-- ---------------------------------------------------------------------------
-- 9. rule_reports (user "wrong result" signals)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rule_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID REFERENCES workspaces(id) ON DELETE SET NULL,
  document_id UUID,
  country_code TEXT,
  rule_id TEXT,
  comment TEXT,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','flagged','resolved','dismissed')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_rule_reports_rule ON rule_reports(country_code, rule_id, status);

-- ---------------------------------------------------------------------------
-- 10. trusted_source_registry (owner-approved)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS trusted_source_registry (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_name TEXT NOT NULL UNIQUE,
  coverage TEXT,
  trust_level SMALLINT NOT NULL DEFAULT 1,
  license_status TEXT NOT NULL DEFAULT 'proposed'
    CHECK (license_status IN ('proposed','approved','rejected','expired')),
  docs_url TEXT,
  owner_approved_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- 11. site_config (brand + contact channels)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS site_config (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO site_config (key, value) VALUES
  ('brand_name', 'VERALO'),
  ('brand_tagline', 'Invoices verified for every country.'),
  ('support_email', ''),
  ('fb_page_url', ''),
  ('whatsapp_channel_url', ''),
  ('whatsapp_number', '')
ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 12. jurisdictions (subnational — US states, CA provinces, etc.)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS jurisdictions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_code TEXT NOT NULL REFERENCES country_packs(code) ON DELETE CASCADE,
  code TEXT NOT NULL,          -- e.g. US-CA, CA-ON
  name TEXT NOT NULL,
  tax_system TEXT,
  rules JSONB NOT NULL DEFAULT '{}'::jsonb,
  assurance_tier SMALLINT NOT NULL DEFAULT 1 CHECK (assurance_tier IN (1,2,3)),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (parent_code, code)
);
CREATE INDEX IF NOT EXISTS idx_jurisdictions_parent ON jurisdictions(parent_code);

-- ---------------------------------------------------------------------------
-- 13. Seed the 67 jurisdictions at Tier 1 (identity only)
-- ---------------------------------------------------------------------------
-- Africa (15)
INSERT INTO country_packs (code, name, currency, currency_default, language_default, languages, regional_group, tax_system, assurance_tier, pack_status, active)
VALUES
  ('ZA','South Africa','ZAR','ZAR','en',ARRAY['en','af','zu'],'SADC','VAT',1,'tier_1_active',TRUE),
  ('KE','Kenya','KES','KES','en',ARRAY['en','sw'],'EAC','VAT',1,'tier_1_active',TRUE),
  ('NG','Nigeria','NGN','NGN','en',ARRAY['en'],'ECOWAS','VAT',1,'tier_1_active',TRUE),
  ('EG','Egypt','EGP','EGP','ar',ARRAY['ar','en'],'MENA','VAT',1,'tier_1_active',TRUE),
  ('GH','Ghana','GHS','GHS','en',ARRAY['en'],'ECOWAS','VAT',1,'tier_1_active',TRUE),
  ('RW','Rwanda','RWF','RWF','en',ARRAY['en','fr','rw'],'EAC','VAT',1,'tier_1_active',TRUE),
  ('UG','Uganda','UGX','UGX','en',ARRAY['en'],'EAC','VAT',1,'tier_1_active',TRUE),
  ('TZ','Tanzania','TZS','TZS','en',ARRAY['en','sw'],'EAC','VAT',1,'tier_1_active',TRUE),
  ('ZM','Zambia','ZMW','ZMW','en',ARRAY['en'],'SADC','VAT',1,'tier_1_active',TRUE),
  ('BW','Botswana','BWP','BWP','en',ARRAY['en'],'SADC','VAT',1,'tier_1_active',TRUE),
  ('NA','Namibia','NAD','NAD','en',ARRAY['en'],'SADC','VAT',1,'tier_1_active',TRUE),
  ('MA','Morocco','MAD','MAD','ar',ARRAY['ar','fr'],'MENA','VAT',1,'tier_1_active',TRUE),
  ('CI','Côte d''Ivoire','XOF','XOF','fr',ARRAY['fr'],'WAEMU','VAT',1,'tier_1_active',TRUE),
  ('SN','Senegal','XOF','XOF','fr',ARRAY['fr'],'WAEMU','VAT',1,'tier_1_active',TRUE),
  ('MU','Mauritius','MUR','MUR','en',ARRAY['en','fr'],'SADC','VAT',1,'tier_1_active',TRUE)
ON CONFLICT (code) DO UPDATE SET
  currency_default = COALESCE(country_packs.currency_default, EXCLUDED.currency_default),
  languages = COALESCE(country_packs.languages, EXCLUDED.languages),
  regional_group = COALESCE(country_packs.regional_group, EXCLUDED.regional_group),
  tax_system = COALESCE(country_packs.tax_system, EXCLUDED.tax_system),
  assurance_tier = COALESCE(country_packs.assurance_tier, 1),
  pack_status = COALESCE(NULLIF(country_packs.pack_status,''), 'tier_1_active'),
  active = TRUE;

-- Europe (30)
INSERT INTO country_packs (code, name, currency, currency_default, language_default, languages, regional_group, tax_system, assurance_tier, pack_status, active)
VALUES
  ('DE','Germany','EUR','EUR','de',ARRAY['de','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('FR','France','EUR','EUR','fr',ARRAY['fr','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('IT','Italy','EUR','EUR','it',ARRAY['it','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('ES','Spain','EUR','EUR','es',ARRAY['es','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('NL','Netherlands','EUR','EUR','nl',ARRAY['nl','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('BE','Belgium','EUR','EUR','nl',ARRAY['nl','fr','de','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('PT','Portugal','EUR','EUR','pt',ARRAY['pt','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('IE','Ireland','EUR','EUR','en',ARRAY['en','ga'],'EU','VAT',1,'tier_1_active',TRUE),
  ('AT','Austria','EUR','EUR','de',ARRAY['de','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('SE','Sweden','SEK','SEK','sv',ARRAY['sv','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('DK','Denmark','DKK','DKK','da',ARRAY['da','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('FI','Finland','EUR','EUR','fi',ARRAY['fi','sv','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('PL','Poland','PLN','PLN','pl',ARRAY['pl','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('GR','Greece','EUR','EUR','el',ARRAY['el','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('CZ','Czechia','CZK','CZK','cs',ARRAY['cs','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('RO','Romania','RON','RON','ro',ARRAY['ro','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('HU','Hungary','HUF','HUF','hu',ARRAY['hu','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('BG','Bulgaria','BGN','BGN','bg',ARRAY['bg','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('HR','Croatia','EUR','EUR','hr',ARRAY['hr','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('SK','Slovakia','EUR','EUR','sk',ARRAY['sk','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('SI','Slovenia','EUR','EUR','sl',ARRAY['sl','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('EE','Estonia','EUR','EUR','et',ARRAY['et','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('LV','Latvia','EUR','EUR','lv',ARRAY['lv','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('LT','Lithuania','EUR','EUR','lt',ARRAY['lt','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('LU','Luxembourg','EUR','EUR','fr',ARRAY['fr','de','lb','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('CY','Cyprus','EUR','EUR','el',ARRAY['el','en'],'EU','VAT',1,'tier_1_active',TRUE),
  ('MT','Malta','EUR','EUR','en',ARRAY['en','mt'],'EU','VAT',1,'tier_1_active',TRUE),
  ('GB','United Kingdom','GBP','GBP','en',ARRAY['en'],'UK','VAT',1,'tier_1_active',TRUE),
  ('NO','Norway','NOK','NOK','no',ARRAY['no','en'],'EEA','VAT',1,'tier_1_active',TRUE),
  ('CH','Switzerland','CHF','CHF','de',ARRAY['de','fr','it','en'],'EFTA','VAT',1,'tier_1_active',TRUE)
ON CONFLICT (code) DO UPDATE SET
  currency_default = COALESCE(country_packs.currency_default, EXCLUDED.currency_default),
  languages = COALESCE(country_packs.languages, EXCLUDED.languages),
  regional_group = COALESCE(country_packs.regional_group, EXCLUDED.regional_group),
  tax_system = COALESCE(country_packs.tax_system, EXCLUDED.tax_system),
  assurance_tier = COALESCE(country_packs.assurance_tier, 1),
  pack_status = COALESCE(NULLIF(country_packs.pack_status,''), 'tier_1_active'),
  active = TRUE;

-- Americas (10)
INSERT INTO country_packs (code, name, currency, currency_default, language_default, languages, regional_group, tax_system, assurance_tier, pack_status, active)
VALUES
  ('US','United States','USD','USD','en',ARRAY['en'],'NA','Sales tax (state/local)',1,'tier_1_active',TRUE),
  ('CA','Canada','CAD','CAD','en',ARRAY['en','fr'],'NA','GST/HST/PST/QST',1,'tier_1_active',TRUE),
  ('MX','Mexico','MXN','MXN','es',ARRAY['es','en'],'LATAM','VAT (IVA)',1,'tier_1_active',TRUE),
  ('BR','Brazil','BRL','BRL','pt',ARRAY['pt','en'],'LATAM','ICMS/ISS/PIS/COFINS',1,'tier_1_active',TRUE),
  ('AR','Argentina','ARS','ARS','es',ARRAY['es','en'],'LATAM','VAT (IVA)',1,'tier_1_active',TRUE),
  ('CL','Chile','CLP','CLP','es',ARRAY['es','en'],'LATAM','VAT (IVA)',1,'tier_1_active',TRUE),
  ('CO','Colombia','COP','COP','es',ARRAY['es','en'],'LATAM','VAT (IVA)',1,'tier_1_active',TRUE),
  ('PE','Peru','PEN','PEN','es',ARRAY['es','en'],'LATAM','VAT (IGV)',1,'tier_1_active',TRUE),
  ('CR','Costa Rica','CRC','CRC','es',ARRAY['es','en'],'LATAM','VAT (IVA)',1,'tier_1_active',TRUE),
  ('DO','Dominican Republic','DOP','DOP','es',ARRAY['es','en'],'LATAM','VAT (ITBIS)',1,'tier_1_active',TRUE)
ON CONFLICT (code) DO UPDATE SET
  currency_default = COALESCE(country_packs.currency_default, EXCLUDED.currency_default),
  languages = COALESCE(country_packs.languages, EXCLUDED.languages),
  regional_group = COALESCE(country_packs.regional_group, EXCLUDED.regional_group),
  tax_system = COALESCE(country_packs.tax_system, EXCLUDED.tax_system),
  assurance_tier = COALESCE(country_packs.assurance_tier, 1),
  pack_status = COALESCE(NULLIF(country_packs.pack_status,''), 'tier_1_active'),
  active = TRUE;

-- Asia and Middle East (12)
INSERT INTO country_packs (code, name, currency, currency_default, language_default, languages, regional_group, tax_system, assurance_tier, pack_status, active)
VALUES
  ('IN','India','INR','INR','en',ARRAY['en','hi'],'SAARC','GST',1,'tier_1_active',TRUE),
  ('SG','Singapore','SGD','SGD','en',ARRAY['en','zh','ms','ta'],'ASEAN','GST',1,'tier_1_active',TRUE),
  ('MY','Malaysia','MYR','MYR','en',ARRAY['en','ms'],'ASEAN','SST',1,'tier_1_active',TRUE),
  ('ID','Indonesia','IDR','IDR','id',ARRAY['id','en'],'ASEAN','VAT',1,'tier_1_active',TRUE),
  ('PH','Philippines','PHP','PHP','en',ARRAY['en','fil'],'ASEAN','VAT',1,'tier_1_active',TRUE),
  ('TH','Thailand','THB','THB','th',ARRAY['th','en'],'ASEAN','VAT',1,'tier_1_active',TRUE),
  ('VN','Vietnam','VND','VND','vi',ARRAY['vi','en'],'ASEAN','VAT',1,'tier_1_active',TRUE),
  ('JP','Japan','JPY','JPY','ja',ARRAY['ja','en'],'APAC','Consumption tax',1,'tier_1_active',TRUE),
  ('KR','South Korea','KRW','KRW','ko',ARRAY['ko','en'],'APAC','VAT',1,'tier_1_active',TRUE),
  ('AE','United Arab Emirates','AED','AED','ar',ARRAY['ar','en'],'GCC','VAT',1,'tier_1_active',TRUE),
  ('SA','Saudi Arabia','SAR','SAR','ar',ARRAY['ar','en'],'GCC','VAT',1,'tier_1_active',TRUE),
  ('TR','Türkiye','TRY','TRY','tr',ARRAY['tr','en'],'MENA','VAT',1,'tier_1_active',TRUE)
ON CONFLICT (code) DO UPDATE SET
  currency_default = COALESCE(country_packs.currency_default, EXCLUDED.currency_default),
  languages = COALESCE(country_packs.languages, EXCLUDED.languages),
  regional_group = COALESCE(country_packs.regional_group, EXCLUDED.regional_group),
  tax_system = COALESCE(country_packs.tax_system, EXCLUDED.tax_system),
  assurance_tier = COALESCE(country_packs.assurance_tier, 1),
  pack_status = COALESCE(NULLIF(country_packs.pack_status,''), 'tier_1_active'),
  active = TRUE;

-- Mark Level-2 candidates (e-invoicing mandates known; connector availability separate)
UPDATE country_packs SET has_level2 = TRUE
WHERE code IN ('PL','KE','EG','SA','IT','IN','MX','BR');

-- Proposed trusted sources (owner must approve license_status)
INSERT INTO trusted_source_registry (provider_name, coverage, trust_level, license_status, docs_url, notes) VALUES
  ('EU VIES', 'EU VAT number validation', 3, 'proposed', 'https://ec.europa.eu/taxation_customs/vies/', 'Official EU service; check current terms of use'),
  ('UK HMRC VAT Check', 'UK VAT number validation', 3, 'proposed', 'https://www.gov.uk/check-uk-vat-number', 'Official HMRC; check API terms'),
  ('EU Taxes in Europe Database', 'EU VAT rates', 3, 'proposed', 'https://ec.europa.eu/taxation_customs/tedb/', 'Official Commission database'),
  ('National tax authority portals', 'Per-country official guidance', 3, 'proposed', NULL, 'Prefer official government domains; snapshot required')
ON CONFLICT (provider_name) DO NOTHING;

COMMIT;
