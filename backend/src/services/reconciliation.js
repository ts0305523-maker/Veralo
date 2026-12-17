function money(value) {
  if (value === null || value === undefined || value === '') return null;
  let raw = String(value).trim().replace(/[^\d,.-]/g, '');
  if (!raw || !/\d/.test(raw)) return null;
  const comma = raw.lastIndexOf(','), dot = raw.lastIndexOf('.');
  if (comma >= 0 && dot >= 0) {
    raw = comma > dot ? raw.replace(/\./g, '').replace(',', '.') : raw.replace(/,/g, '');
  } else if (comma >= 0) {
    const decimals = raw.length - comma - 1;
    raw = decimals > 0 && decimals <= 2 ? raw.replace(',', '.') : raw.replace(/,/g, '');
  } else if ((raw.match(/\./g) || []).length > 1) {
    const last = raw.lastIndexOf('.');
    raw = raw.slice(0, last).replace(/\./g, '') + raw.slice(last);
  }
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

const LOCAL_CURRENCIES = {
  KE: ['KES', 'KSH', 'KSHS'],
  NG: ['NGN', 'NAIRA'],
  PL: ['PLN', 'ZŁ', 'ZL'],
  EG: ['EGP', 'LE', 'L.E']
};

const FOREIGN_HINTS = [
  /vat\s*(?:id|number)?\s*[:#]?\s*(?:EU|DE|FR|NL|BE|IT|ES|AT|CZ|SK|HU|RO|BG|IE|PT|SE|DK|FI|LT|LV|EE|LU|MT|CY|SI|HR)/i,
  /(?:tax\s*id|vat|uid|btw|mwst|iva|nif|nip)\s*[:#]?\s*[A-Z]{2}[A-Z0-9]{8,}/i,
  /(?:currency|waluta|devise)\s*[:#]?\s*(USD|EUR|GBP|CHF|JPY|CNY|INR|AED|SAR)/i
];

function detectForeignSupplier(doc, workspaceCountry) {
  const d = doc.extracted_data || {};
  const text = String(d.raw_text || d.raw_text_lines?.join('\n') || JSON.stringify(d)).toUpperCase();
  const currency = String(d.currency || '').toUpperCase().replace(/[^A-Z]/g, '');
  const local = LOCAL_CURRENCIES[workspaceCountry] || [];
  const flags = [];

  if (currency && local.length && !local.includes(currency) && !['', 'LOCAL'].includes(currency)) {
    flags.push({
      code: 'FOREIGN_CURRENCY',
      severity: 'warning',
      message: `Invoice currency ${currency} differs from local pack currencies (${local.join(', ')}). Review foreign-supplier handling.`,
      details: { currency, workspace_country: workspaceCountry }
    });
  }

  for (const re of FOREIGN_HINTS) {
    if (re.test(text)) {
      flags.push({
        code: 'FOREIGN_SUPPLIER_HINT',
        severity: 'info',
        message: 'Text patterns suggest a non-local supplier or cross-border VAT reference. Confirm country-specific treatment before booking.',
        details: {}
      });
      break;
    }
  }

  const countryHint = String(d.supplier_country || d.country || '').toUpperCase();
  if (countryHint && workspaceCountry && countryHint !== workspaceCountry && countryHint.length === 2) {
    flags.push({
      code: 'FOREIGN_SUPPLIER_COUNTRY',
      severity: 'warning',
      message: `Supplier country ${countryHint} differs from workspace country ${workspaceCountry}.`,
      details: { supplier_country: countryHint, workspace_country: workspaceCountry }
    });
  }

  return flags;
}

function inspectDocument(doc, workspaceCountry = null) {
  const d = doc.extracted_data || {};
  const issues = [];
  const flags = [];
  const supplier = String(d.supplier_name || d.seller_name || '').trim().toLowerCase();
  const number = String(d.invoice_number || '').trim().toLowerCase();
  const total = money(d.total);
  const net = money(d.net);
  const vat = money(d.vat_amount);

  if (!number) issues.push({ severity: 'critical', code: 'MISSING_INVOICE_NUMBER', message: 'Invoice number is missing.' });
  if (!supplier) issues.push({ severity: 'critical', code: 'MISSING_SUPPLIER', message: 'Supplier name is missing.' });
  if (!d.date) issues.push({ severity: 'warning', code: 'MISSING_DATE', message: 'Invoice date is missing.' });
  if (total === null && (net !== null || vat !== null)) {
    issues.push({ severity: 'warning', code: 'MISSING_TOTAL', message: 'Total amount is missing while net/VAT values are present.' });
  }
  if (total !== null && net !== null && vat !== null && Math.abs((net + vat) - total) > 0.02) {
    issues.push({
      severity: 'critical',
      code: 'TOTAL_MISMATCH',
      message: 'Net plus VAT does not equal total.',
      details: { net, vat, total, delta: total - (net + vat) }
    });
  }
  if (total !== null && total < 0) {
    flags.push({ code: 'NEGATIVE_TOTAL', severity: 'warning', message: 'Negative total requires review.' });
  }
  if (total !== null && total === 0) {
    flags.push({ code: 'ZERO_TOTAL', severity: 'info', message: 'Invoice total is zero.' });
  }
  if (d.date && !Number.isNaN(Date.parse(d.date))) {
    const ageDays = (Date.now() - Date.parse(d.date)) / 86400000;
    if (ageDays < -2) flags.push({ code: 'FUTURE_DATE', severity: 'warning', message: 'Invoice date is in the future.' });
    if (ageDays > 365 * 5) flags.push({ code: 'OLD_DOCUMENT', severity: 'info', message: 'Invoice date is more than five years old.' });
  }
  if (!d.vat_amount && !d.vat_rate && workspaceCountry === 'PL') {
    flags.push({ code: 'MISSING_VAT_INFO', severity: 'warning', message: 'VAT amount/rate not detected; Polish invoices usually require VAT breakdown.' });
  }

  flags.push(...detectForeignSupplier(doc, workspaceCountry));

  if (number && supplier) return { issues, flags, fingerprint: `${supplier}|${number}` };
  return { issues, flags, fingerprint: null };
}

async function reconcile({ userId, workspaceId = null }) {
  const { pool } = require('../db');
  const params = [userId];
  const where = ['user_id=$1', 'status <> $2'];
  params.push('rejected');
  if (workspaceId) {
    params.push(workspaceId);
    where.push(`workspace_id=$${params.length}`);
  }
  const q = await pool.query(
    `SELECT d.*, w.country_code AS workspace_country
     FROM documents d
     LEFT JOIN workspaces w ON w.id = d.workspace_id
     WHERE ${where.map(c => c.replace('user_id', 'd.user_id').replace('status', 'd.status').replace('workspace_id', 'd.workspace_id')).join(' AND ')}
     ORDER BY d.created_at DESC LIMIT 2000`,
    params
  );
  const docs = q.rows;
  const fingerprints = new Map();
  const findings = [];

  for (const doc of docs) {
    const result = inspectDocument(doc, doc.workspace_country || null);
    if (result.fingerprint) {
      if (fingerprints.has(result.fingerprint)) {
        findings.push({
          document_id: doc.id,
          severity: 'critical',
          code: 'POSSIBLE_DUPLICATE',
          message: 'Another document has the same supplier and invoice number.',
          details: { other_document_id: fingerprints.get(result.fingerprint) }
        });
      } else {
        fingerprints.set(result.fingerprint, doc.id);
      }
    }
    for (const i of result.issues) {
      findings.push({ document_id: doc.id, severity: i.severity, code: i.code, message: i.message, details: i.details || {} });
    }
    for (const f of result.flags) {
      findings.push({ document_id: doc.id, severity: f.severity, code: f.code, message: f.message, details: f.details || {} });
    }
    await pool.query(
      'UPDATE documents SET anomaly_flags=$1, updated_at=NOW() WHERE id=$2 AND user_id=$3',
      [JSON.stringify([...result.issues, ...result.flags]), doc.id, userId]
    );
  }

  const client = await pool.connect();
  let run;
  try {
    await client.query('BEGIN');
    const summary = {
      documents_scanned: docs.length,
      issues: findings.length,
      critical: findings.filter(f => f.severity === 'critical').length,
      warning: findings.filter(f => f.severity === 'warning').length,
      foreign_hints: findings.filter(f => String(f.code).startsWith('FOREIGN_')).length
    };
    const ins = await client.query(
      'INSERT INTO reconciliation_runs(user_id, workspace_id, summary) VALUES($1,$2,$3) RETURNING id',
      [userId, workspaceId, JSON.stringify(summary)]
    );
    run = ins.rows[0].id;
    for (const f of findings) {
      await client.query(
        `INSERT INTO reconciliation_items(run_id, document_id, severity, issue_code, description, details)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [run, f.document_id, f.severity, f.code, f.message, JSON.stringify(f.details)]
      );
      await client.query(
        `INSERT INTO exception_alerts(user_id, workspace_id, document_id, alert_type, severity, title, message)
         VALUES($1,$2,$3,$4,$5,$4,$6)`,
        [userId, workspaceId, f.document_id, f.code, f.severity, f.message]
      );
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }

  return {
    run_id: run,
    documents_scanned: docs.length,
    issue_count: findings.length,
    findings
  };
}

async function exceptionReport({ userId, workspaceId = null, unresolvedOnly = true }) {
  const { pool } = require('../db');
  const params = [userId];
  let sql = `SELECT a.*, d.original_filename, d.status AS document_status
             FROM exception_alerts a
             LEFT JOIN documents d ON d.id = a.document_id
             WHERE a.user_id = $1`;
  if (workspaceId) {
    params.push(workspaceId);
    sql += ` AND a.workspace_id = $${params.length}`;
  }
  if (unresolvedOnly) sql += ' AND a.resolved_at IS NULL';
  sql += ' ORDER BY CASE a.severity WHEN \'critical\' THEN 0 WHEN \'warning\' THEN 1 ELSE 2 END, a.created_at DESC LIMIT 500';
  const q = await pool.query(sql, params);
  const byType = {};
  for (const row of q.rows) {
    byType[row.alert_type] = (byType[row.alert_type] || 0) + 1;
  }
  return {
    total: q.rows.length,
    by_type: byType,
    critical: q.rows.filter(r => r.severity === 'critical').length,
    alerts: q.rows
  };
}

module.exports = { reconcile, inspectDocument, money, exceptionReport, detectForeignSupplier };
