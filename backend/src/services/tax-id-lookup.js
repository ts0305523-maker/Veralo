/**
 * Live tax-ID lookup (spec 21.1).
 * Official free services only. Cache 24h. Degrade gracefully — never claim "valid" on downtime.
 * A lookup is not a legal guarantee.
 */
const { pool } = require('../db');

const CACHE_HOURS = 24;

function normalizeTaxId(country, taxId) {
  return String(taxId || '')
    .replace(/[\s.\-]/g, '')
    .toUpperCase();
}

/** Format-only checks (not live). Labelled separately. */
function formatCheck(country, taxId) {
  const id = normalizeTaxId(country, taxId);
  if (!id) return { ok: false, reason: 'empty' };
  const rules = {
    PL: /^\d{10}$/,
    DE: /^DE\d{9}$|^[0-9]{9}$/,
    GB: /^GB\d{9}(\d{3})?$|^GB(GD|HA)\d{3}$/,
    FR: /^FR[A-Z0-9]{2}\d{9}$/,
    NL: /^NL\d{9}B\d{2}$/,
    IT: /^IT\d{11}$/,
    ES: /^ES[A-Z0-9]\d{7}[A-Z0-9]$/,
    KE: /^[A-Z]?\d{9,11}[A-Z]?$/i,
    US: /^\d{2}-?\d{7}$|^\d{9}$/
  };
  const re = rules[String(country).toUpperCase()];
  if (!re) return { ok: null, reason: 'no_format_rule', normalized: id, label: 'format not checked for this country' };
  return { ok: re.test(id), normalized: id, label: re.test(id) ? 'format looks plausible' : 'format does not match expected pattern' };
}

async function getCached(country, normalized, source) {
  const q = await pool.query(
    `SELECT result, looked_up_at, expires_at FROM tax_id_lookup_cache
     WHERE country_code=$1 AND tax_id_normalized=$2 AND source=$3 AND expires_at > NOW()`,
    [country, normalized, source]
  );
  return q.rows[0] || null;
}

async function setCache(country, normalized, source, result) {
  const expires = new Date(Date.now() + CACHE_HOURS * 3600 * 1000);
  await pool.query(
    `INSERT INTO tax_id_lookup_cache (country_code, tax_id_normalized, source, result, expires_at)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (country_code, tax_id_normalized, source)
     DO UPDATE SET result=EXCLUDED.result, looked_up_at=NOW(), expires_at=EXCLUDED.expires_at`,
    [country, normalized, source, JSON.stringify(result), expires]
  );
}

/**
 * EU VIES SOAP-ish REST is awkward; use the JSON endpoint if available, else degrade.
 * Official: https://ec.europa.eu/taxation_customs/vies/
 */
async function lookupVies(countryCode, vatNumber) {
  const cc = String(countryCode).toUpperCase().slice(0, 2);
  const num = normalizeTaxId(cc, vatNumber).replace(new RegExp(`^${cc}`), '');
  const cached = await getCached(cc, normalizeTaxId(cc, vatNumber), 'vies');
  if (cached) {
    return { ...cached.result, cached: true, source: 'vies', looked_up_at: cached.looked_up_at };
  }

  // Try the unofficial-but-common REST mirror pattern; on failure return unknown.
  // Production should use official SOAP or an approved intermediary — owner must confirm terms.
  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 8000);
    const url = `https://ec.europa.eu/taxation_customs/vies/rest-api/ms/${cc}/vat/${encodeURIComponent(num)}`;
    const res = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    clearTimeout(t);
    if (!res.ok) {
      return {
        status: 'could_not_check',
        source: 'vies',
        message: 'VIES service unavailable or rate-limited. Format-only check may still apply.',
        disclaimer: 'A tax-ID lookup is not a legal guarantee.'
      };
    }
    const data = await res.json();
    const result = {
      status: data.isValid === true ? 'valid' : data.isValid === false ? 'invalid' : 'unknown',
      name: data.name || null,
      address: data.address || null,
      source: 'vies',
      disclaimer: 'A tax-ID lookup is not a legal guarantee. Check with a qualified professional.',
      raw_keys: Object.keys(data || {})
    };
    await setCache(cc, normalizeTaxId(cc, vatNumber), 'vies', result);
    return { ...result, cached: false };
  } catch {
    return {
      status: 'could_not_check',
      source: 'vies',
      message: 'Could not reach VIES. Try again later.',
      disclaimer: 'A tax-ID lookup is not a legal guarantee.'
    };
  }
}

/**
 * UK HMRC VAT number check — official API requires registration.
 * Without credentials: format-only + honest status.
 * https://developer.service.hmrc.gov.uk/api-documentation/docs/api/service/vat-registered-companies-api
 */
async function lookupHmrc(vatNumber) {
  const normalized = normalizeTaxId('GB', vatNumber);
  const cached = await getCached('GB', normalized, 'hmrc');
  if (cached) return { ...cached.result, cached: true, source: 'hmrc' };

  if (!process.env.HMRC_CLIENT_ID || !process.env.HMRC_CLIENT_SECRET) {
    const fmt = formatCheck('GB', vatNumber);
    return {
      status: 'could_not_check',
      source: 'hmrc',
      format: fmt,
      message: 'HMRC live check requires API credentials (HMRC_CLIENT_ID / HMRC_CLIENT_SECRET). Format-only result shown.',
      disclaimer: 'A tax-ID lookup is not a legal guarantee.'
    };
  }

  // When credentials exist, implement OAuth client-credentials + VAT check against current HMRC docs.
  return {
    status: 'could_not_check',
    source: 'hmrc',
    message: 'HMRC credentials present but live adapter still requires verification against current official docs before production use.',
    disclaimer: 'A tax-ID lookup is not a legal guarantee.'
  };
}

const EU_VIES = new Set([
  'AT','BE','BG','CY','CZ','DE','DK','EE','EL','ES','FI','FR','HR','HU','IE','IT',
  'LT','LU','LV','MT','NL','PL','PT','RO','SE','SI','SK','XI'
]);

async function lookupTaxId(countryCode, taxId) {
  const cc = String(countryCode || '').toUpperCase();
  const fmt = formatCheck(cc, taxId);

  if (cc === 'GB' || cc === 'UK') {
    const live = await lookupHmrc(taxId);
    return { format: fmt, live, country_code: 'GB' };
  }
  if (EU_VIES.has(cc) || cc === 'GR') {
    const viesCc = cc === 'GR' ? 'EL' : cc;
    const live = await lookupVies(viesCc, taxId);
    return { format: fmt, live, country_code: viesCc };
  }

  return {
    format: fmt,
    live: {
      status: 'not_available',
      source: 'none',
      message: `No official free live lookup configured for ${cc}. Format-only result shown.`,
      disclaimer: 'A tax-ID lookup is not a legal guarantee.'
    },
    country_code: cc
  };
}

module.exports = { lookupTaxId, formatCheck, normalizeTaxId };
