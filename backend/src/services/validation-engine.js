/**
 * Universal Validation Engine (v4.0)
 * Deterministic. No LLM in pass/fail decisions.
 * Findings always include: rule_id, severity, field, message key, source citation,
 * pack version, assurance tier.
 *
 * Tier 1 = universal arithmetic + presence checks only.
 * Country-specific rules run only when the pack has a cited official source.
 * Anything not sourced is severity "not_checked".
 */

'use strict';

const { pool } = require('../db');

const UNIVERSAL_RULES = [
  { id: 'univ.invoice_number', field: 'invoice_number', severity: 'error', msg: 'Invoice number is required' },
  { id: 'univ.date', field: 'invoice_date', severity: 'error', msg: 'Invoice date is required' },
  { id: 'univ.supplier_name', field: 'supplier_name', severity: 'error', msg: 'Supplier name is required' },
  { id: 'univ.currency', field: 'currency', severity: 'error', msg: 'Currency is required' },
  { id: 'univ.line_arithmetic', field: 'lines', severity: 'error', msg: 'Line amounts do not sum correctly' },
  { id: 'univ.totals_arithmetic', field: 'totals', severity: 'error', msg: 'Totals do not match line sums with correct rounding' },
  { id: 'univ.tax_consistency', field: 'tax', severity: 'warning', msg: 'Tax amount inconsistent with rate stated on the document' },
  { id: 'univ.credit_note_sign', field: 'totals', severity: 'error', msg: 'Credit note amounts should be negative or clearly marked' },
  { id: 'univ.duplicate', field: 'invoice_number', severity: 'warning', msg: 'Possible duplicate invoice number in workspace' }
];

/**
 * Load the effective pack version for a country on a given invoice date.
 */
async function loadPack(countryCode, invoiceDate) {
  if (!countryCode) return null;
  const code = String(countryCode).toUpperCase();
  const packQ = await pool.query(
    `SELECT code, name, currency, currency_default, languages, tax_system,
            regional_group, assurance_tier, pack_status, current_version_id,
            has_level2, rules, tax_fields, active
     FROM country_packs WHERE code = $1`,
    [code]
  );
  if (!packQ.rows[0]) return null;
  const pack = packQ.rows[0];

  let version = null;
  if (pack.current_version_id) {
    const vQ = await pool.query(
      `SELECT * FROM country_pack_versions WHERE id = $1`,
      [pack.current_version_id]
    );
    version = vQ.rows[0] || null;
  }

  // Date-effective fallback: prefer version effective on invoice date
  if (invoiceDate) {
    const dQ = await pool.query(
      `SELECT * FROM country_pack_versions
       WHERE country_code = $1
         AND (effective_from IS NULL OR effective_from <= $2::date)
         AND (effective_to IS NULL OR effective_to >= $2::date)
       ORDER BY effective_from DESC NULLS LAST
       LIMIT 1`,
      [code, invoiceDate]
    );
    if (dQ.rows[0]) version = dQ.rows[0];
  }

  return { pack, version };
}

/**
 * Round money according to currency minor units (simple; extend per ISO 4217).
 */
function roundMoney(amount, currency) {
  const code=String(currency||'').toUpperCase();
  const zeroDecimal = new Set(['BIF','CLP','DJF','GNF','ISK','JPY','KMF','KRW','PYG','RWF','UGX','UYI','VND','VUV','XAF','XOF','XPF']);
  const threeDecimal = new Set(['BHD','JOD','KWD','OMR','TND']);
  const places = zeroDecimal.has(code) ? 0 : threeDecimal.has(code) ? 3 : 2;
  const f = 10 ** places;
  return Math.round(Number(amount) * f) / f;
}

/**
 * Run universal + tier-aware country checks.
 * @param {object} extracted - fields from OCR / parse
 * @param {object} opts - { countryCode, workspaceId, invoiceDate }
 */
async function validateInvoice(extracted, opts = {}) {
  const findings = [];
  const countryCode = (opts.countryCode || extracted.country_code || '').toUpperCase();
  const { pack, version } = (await loadPack(countryCode, opts.invoiceDate || extracted.invoice_date)) || {};

  const tier = pack ? Number(pack.assurance_tier || 1) : 1;
  const packVersionLabel = version ? (version.version_label || version.version || version.id) : (pack ? 'legacy' : 'none');
  const rules = (version && version.rules) || (pack && pack.rules) || {};
  const ruleList = Array.isArray(rules.rules) ? rules.rules : [];
  const disabled = new Set();
  if (pack && ruleList.length) { try { const ds=await pool.query('SELECT rule_id FROM pack_rule_states WHERE country_code=$1 AND disabled=TRUE',[countryCode]); ds.rows.forEach(x=>disabled.add(x.rule_id)); } catch {} }

  // --- Universal presence checks ---
  const present = (v) => v !== undefined && v !== null && String(v).trim() !== '';

  if (!present(extracted.invoice_number)) {
    findings.push(makeFinding(UNIVERSAL_RULES[0], tier, packVersionLabel, null));
  }
  if (!present(extracted.invoice_date)) {
    findings.push(makeFinding(UNIVERSAL_RULES[1], tier, packVersionLabel, null));
  }
  if (!present(extracted.supplier_name)) {
    findings.push(makeFinding(UNIVERSAL_RULES[2], tier, packVersionLabel, null));
  }
  if (!present(extracted.currency)) {
    findings.push(makeFinding(UNIVERSAL_RULES[3], tier, packVersionLabel, null));
  }

  // --- Line & totals arithmetic ---
  const lines = Array.isArray(extracted.lines) ? extracted.lines : [];
  const currency = extracted.currency || (pack && pack.currency_default) || 'USD';
  let lineSum = 0;
  let arithmeticOk = true;
  for (const line of lines) {
    const qty = Number(line.quantity ?? 1);
    const unit = Number(line.unit_price ?? 0);
    const expected = roundMoney(qty * unit, currency);
    const actual = roundMoney(Number(line.amount ?? expected), currency);
    if (Math.abs(expected - actual) > 0.0001) {
      arithmeticOk = false;
    }
    lineSum += actual;
  }
  lineSum = roundMoney(lineSum, currency);

  if (lines.length && !arithmeticOk) {
    findings.push(makeFinding(UNIVERSAL_RULES[4], tier, packVersionLabel, null));
  }

  const statedSubtotal = extracted.subtotal != null ? roundMoney(extracted.subtotal, currency) : null;
  const statedTotal = extracted.total != null ? roundMoney(extracted.total, currency) : null;
  const statedTax = extracted.tax_amount != null ? roundMoney(extracted.tax_amount, currency) : null;

  if (statedSubtotal != null && lines.length && Math.abs(statedSubtotal - lineSum) > 0.01) {
    findings.push(makeFinding(
      { id: 'univ.totals_arithmetic', field: 'subtotal', severity: 'error',
        msg: `Subtotal ${statedSubtotal} does not match line sum ${lineSum}` },
      tier, packVersionLabel, null
    ));
  }

  // Tax consistency with rate STATED ON THE DOCUMENT (not with pack rate)
  if (statedTax != null && extracted.tax_rate != null && statedSubtotal != null) {
    const expectedTax = roundMoney(statedSubtotal * (Number(extracted.tax_rate) / 100), currency);
    if (Math.abs(expectedTax - statedTax) > 0.02) {
      findings.push(makeFinding(UNIVERSAL_RULES[6], tier, packVersionLabel, null, {
        expected: expectedTax, actual: statedTax
      }));
    }
  }

  // Credit note sign
  const docType = String(extracted.document_type || 'invoice').toLowerCase();
  if (docType.includes('credit') && statedTotal != null && statedTotal > 0) {
    findings.push(makeFinding(UNIVERSAL_RULES[7], tier, packVersionLabel, null));
  }

  // Duplicate detection (workspace scoped)
  if (opts.workspaceId && present(extracted.invoice_number)) {
    try {
      const dup = await pool.query(
        `SELECT id FROM documents
         WHERE workspace_id = $1
           AND (
             (extracted_data->>'invoice_number') = $2
             OR (extracted_data->'fields'->>'invoice_number') = $2
           )
           AND id IS DISTINCT FROM $3
         LIMIT 1`,
        [opts.workspaceId, String(extracted.invoice_number).trim(), opts.documentId || null]
      );
      if (dup.rows[0]) {
        findings.push(makeFinding(UNIVERSAL_RULES[8], tier, packVersionLabel, null));
      }
    } catch (_) {
      // documents table shape may vary; non-fatal
    }
  }

  // --- Country-specific rules (only if sourced) ---
  if (tier >= 2 && rules && typeof rules === 'object') {
    for (const id of disabled) findings.push({rule_id:id,severity:'not_checked',field:null,message:'This rule is temporarily suspended pending review.',source_citation:null,pack_version:packVersionLabel,assurance_tier:tier});
    const requiredFields = [...(rules.required_fields || []), ...ruleList.filter(x=>x.type==='required').map(x=>({field:x.field,source:x.quote_or_locator,rule_id:x.id}))];
    for (const f of requiredFields) {
      const field=f.field || f; const ruleId=f.rule_id || `country.required.${field}`;
      if (disabled.has(ruleId)) continue;
      if (!present(extracted[field])) {
        findings.push({
          rule_id: ruleId,
          severity: 'error',
          field,
          message: f.message || `Required field missing: ${field}`,
          source_citation: f.source || rules._source || null,
          pack_version: packVersionLabel,
          assurance_tier: tier
        });
      }
    }
    for (const rule of ruleList) {
      if (disabled.has(rule.id)) continue;
      if(rule.disputed||rule.verification_status==='disputed'||rule.verification_status==='unverified'){findings.push({rule_id:rule.id,severity:'not_checked',field:rule.field||null,message:rule.disputed?'Conflicting sources were found for this rule; it is excluded from automatic checks.':'This rule is not sufficiently corroborated by trusted sources.',source_citation:{source_id:rule.source_id,locator:rule.locator},pack_version:packVersionLabel,assurance_tier:tier});continue;}
      if (rule.type === 'conditional_required') {
        const condition=rule.value?.when||{}; const field=rule.field;
        const matches=Object.entries(condition).every(([k,v])=>k==='total_gt'?Number(extracted.total)>Number(v):k==='buyer_is_business'?Boolean(extracted.buyer_is_business)===Boolean(v):extracted[k]===v);
        if(matches && field && !present(extracted[field])) findings.push({rule_id:rule.id,severity:'error',field,message:`Required field missing: ${field}`,source_citation:{source_id:rule.source_id,locator:rule.locator},pack_version:packVersionLabel,assurance_tier:tier});
      }
      const invoiceDate=extracted.invoice_date||extracted.issue_date||opts.invoiceDate||null;
      if(rule.effective_from&&invoiceDate&&new Date(invoiceDate)<new Date(rule.effective_from+'T00:00:00Z'))continue;
      if(rule.effective_to&&invoiceDate&&new Date(invoiceDate)>new Date(rule.effective_to+'T23:59:59Z'))continue;
      if(rule.type==='tax_rate'&&extracted.tax_rate!=null){const expected=Number(rule.value?.rate??rule.value);if(Number.isFinite(expected)&&Math.abs(Number(extracted.tax_rate)-expected)>0.001)findings.push({rule_id:rule.id,severity:'warning',field:'tax_rate',message:`Tax rate differs from the sourced rate effective on the invoice date (${expected}%).`,source_citation:{source_id:rule.source_id,locator:rule.locator},pack_version:packVersionLabel,assurance_tier:tier});}
      if(rule.type==='tax_id_format'){const field=rule.field||'supplier_tax_id';const pattern=rule.value?.pattern||rule.value;if(extracted[field]&&typeof pattern==='string'){try{if(pattern.length>160||/\\[1-9]|\([^)]*[+*][^)]*\)[+*{]/.test(pattern))throw new Error('unsafe pattern');if(!new RegExp(pattern).test(String(extracted[field])))findings.push({rule_id:rule.id,severity:'error',field,message:'Tax ID format does not match the cited source pattern.',source_citation:{source_id:rule.source_id,locator:rule.locator},pack_version:packVersionLabel,assurance_tier:tier});}catch{findings.push({rule_id:rule.id,severity:'not_checked',field,message:'Tax ID format pattern could not be safely evaluated.',source_citation:{source_id:rule.source_id,locator:rule.locator},pack_version:packVersionLabel,assurance_tier:tier});}}}
      if(rule.type==='numbering_pattern'&&extracted.invoice_number){const pattern=rule.value?.pattern||rule.value;if(typeof pattern==='string'){try{if(pattern.length>160||/\\[1-9]|\([^)]*[+*][^)]*\)[+*{]/.test(pattern))throw new Error('unsafe pattern');if(!new RegExp(pattern).test(String(extracted.invoice_number)))findings.push({rule_id:rule.id,severity:'warning',field:'invoice_number',message:'Invoice number does not match the cited numbering pattern.',source_citation:{source_id:rule.source_id,locator:rule.locator},pack_version:packVersionLabel,assurance_tier:tier});}catch{findings.push({rule_id:rule.id,severity:'not_checked',field:'invoice_number',message:'Numbering pattern could not be safely evaluated.',source_citation:{source_id:rule.source_id,locator:rule.locator},pack_version:packVersionLabel,assurance_tier:tier});}}}
      if(rule.type==='accepted_format'&&rule.field&&present(extracted[rule.field])){const accepted=Array.isArray(rule.value)?rule.value:[rule.value];if(!accepted.includes(extracted[rule.field]))findings.push({rule_id:rule.id,severity:'warning',field:rule.field,message:`${rule.field} is outside the cited accepted formats.`,source_citation:{source_id:rule.source_id,locator:rule.locator},pack_version:packVersionLabel,assurance_tier:tier});}
      if(rule.type==='tax_breakdown'&&(!Array.isArray(extracted.tax_breakdown)||extracted.tax_breakdown.length===0)&&!present(extracted.tax_amount))findings.push({rule_id:rule.id,severity:'error',field:'tax_breakdown',message:'A tax breakdown is required by the cited rule.',source_citation:{source_id:rule.source_id,locator:rule.locator},pack_version:packVersionLabel,assurance_tier:tier});
      if(rule.type==='credit_note'&&docType.includes('credit')&&Number(extracted.total)>0)findings.push({rule_id:rule.id,severity:'warning',field:'total',message:'The cited credit-note rule expects a credit value or explicit reference to the original invoice.',source_citation:{source_id:rule.source_id,locator:rule.locator},pack_version:packVersionLabel,assurance_tier:tier});
    }
    // Tax ID format if official algorithm present
    if (rules.tax_id && rules.tax_id.checksum && extracted.supplier_tax_id) {
      const ok = runChecksum(rules.tax_id.checksum, extracted.supplier_tax_id);
      if (ok === null) { findings.push({rule_id:'country.tax_id_checksum',severity:'not_checked',field:'supplier_tax_id',message:'Tax ID checksum algorithm is not implemented or not recognised.',source_citation:rules.tax_id.source||null,pack_version:packVersionLabel,assurance_tier:tier}); }
      if (ok === false) {
        findings.push({
          rule_id: 'country.tax_id_checksum',
          severity: 'error',
          field: 'supplier_tax_id',
          message: 'Supplier tax ID failed official checksum',
          source_citation: rules.tax_id.source || null,
          pack_version: packVersionLabel,
          assurance_tier: tier
        });
      }
    }
  } else if (tier === 1) {
    // Explicitly mark country-specific areas as not_checked
    findings.push({
      rule_id: 'country.specific',
      severity: 'not_checked',
      field: null,
      message: 'Country-specific rules not yet verified for this jurisdiction (Basic checks only).',
      source_citation: null,
      pack_version: packVersionLabel,
      assurance_tier: 1
    });
  }

  const hasErrors = findings.some(f => f.severity === 'error');
  const mandate = rules.mandate_flag ? { model:rules.mandate_flag.model, scope:rules.mandate_flag.scope, start_date:rules.mandate_flag.effective_date||null, source:rules.mandate_flag.source_id, banner:'This country requires government e-invoicing for some or all businesses. A pass here does not mean the invoice was submitted or is valid with the tax authority.' } : null;
  return {
    country_code: countryCode,
    assurance_tier: tier,
    pack_version: packVersionLabel,
    pack_version_id: version?.id || null,
    pack_status: pack ? pack.pack_status : null,
    valid: !hasErrors,
    findings,
    mandate,
    disclaimer: 'VERALO is a validation and preparation aid, not tax, legal or accounting advice. Check requirements with a qualified professional.'
  };
}

function makeFinding(rule, tier, version, citation, extra) {
  return {
    rule_id: rule.id,
    severity: rule.severity,
    field: rule.field,
    message: rule.msg,
    source_citation: citation,
    pack_version: version,
    assurance_tier: tier,
    ...(extra || {})
  };
}

function runChecksum(algo, value) {
  if (!algo || !value) return null;
  const digits=String(value).replace(/\D/g,'');
  if (!digits) return false;
  if (algo==='luhn') { let sum=0,alt=false; for(let i=digits.length-1;i>=0;i--){let n=Number(digits[i]);if(alt){n*=2;if(n>9)n-=9;}sum+=n;alt=!alt;}return sum%10===0; }
  if (algo==='mod11') { if(digits.length<2)return false;const body=digits.slice(0,-1),check=Number(digits.at(-1));let sum=0,w=2;for(let i=body.length-1;i>=0;i--){sum+=Number(body[i])*w;w=w===7?2:w+1;}const expected=(11-(sum%11))%11;return expected<=9&&check===expected; }
  return null; // unknown or country-specific algorithm => not checked
}

module.exports = { validateInvoice, loadPack, UNIVERSAL_RULES, roundMoney, runChecksum };
