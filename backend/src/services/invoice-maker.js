/**
 * Standard Invoice Maker (spec section 20).
 * Creates normal (non-government) invoices, credit notes, proforma.
 * Government-format output is NOT in v4.0 (GOV_EINVOICING_ENABLED must stay false).
 */
const crypto = require('node:crypto');
const { pool } = require('../db');
const { isFeatureEnabled } = require('./plans');

const UNIVERSAL_REQUIRED = ['seller_name', 'buyer_name', 'issue_date', 'currency', 'lines'];

function moneyRound(amount, currency) {
  // Simple ISO 4217 minor-unit approximation; pack can override later.
  const code=String(currency||'').toUpperCase();const zeroDecimal=new Set(['BIF','CLP','DJF','GNF','ISK','JPY','KMF','KRW','PYG','RWF','UGX','UYI','VND','VUV','XAF','XOF','XPF']);const threeDecimal=new Set(['BHD','JOD','KWD','OMR','TND']);const places=zeroDecimal.has(code)?0:threeDecimal.has(code)?3:2;
  const f = 10 ** places;
  return Math.round(Number(amount) * f) / f;
}

function computeTotals(lines, currency) {
  let subtotal = 0;
  const taxMap = {};
  for (const line of lines || []) {
    const qty = Number(line.quantity) || 0;
    const price = Number(line.unit_price) || 0;
    const discount = Number(line.discount) || 0;
    const net = moneyRound(qty * price - discount, currency);
    const rate = Number(line.tax_rate);
    const tax = Number.isFinite(rate) ? moneyRound(net * (rate / 100), currency) : 0;
    subtotal = moneyRound(subtotal + net, currency);
    if (Number.isFinite(rate)) {
      const key = String(rate);
      if (!taxMap[key]) taxMap[key] = { rate, base: 0, tax: 0 };
      taxMap[key].base = moneyRound(taxMap[key].base + net, currency);
      taxMap[key].tax = moneyRound(taxMap[key].tax + tax, currency);
    }
  }
  const taxBreakdown = Object.values(taxMap);
  const taxTotal = moneyRound(taxBreakdown.reduce((s, t) => s + t.tax, 0), currency);
  const total = moneyRound(subtotal + taxTotal, currency);
  return { subtotal, tax_breakdown: taxBreakdown, tax_total: taxTotal, total, currency };
}

/**
 * Mandate gate (spec 20.13): if pack says issuer is in scope for real-time/clearance
 * and GOV_EINVOICING is off, only draft/proforma allowed.
 */
async function getMandateInfo(countryCode) {
  const q = await pool.query(
    `SELECT code, assurance_tier, rules, has_level2
     FROM country_packs WHERE code = $1 AND active = TRUE`,
    [countryCode]
  );
  if (!q.rows[0]) return { known: false, model: 'unknown', inScope: null, tier: 1 };
  const rules = q.rows[0].rules || {};
  const model = rules.invoice_model || rules.e_invoicing_model || 'unknown';
  // invoice_model: none | post-audit | real-time reporting | clearance
  const clearanceLike = ['clearance', 'real-time reporting', 'real_time', 'real-time'].includes(
    String(model).toLowerCase()
  );
  return {
    known: true,
    model,
    inScope: clearanceLike ? true : clearanceLike === false ? false : null,
    tier: q.rows[0].assurance_tier,
    has_level2: q.rows[0].has_level2,
    mandate_note: rules.mandate_note || null
  };
}

async function canIssue(countryCode, mandateAck) {
  const govOn = await isFeatureEnabled('GOV_EINVOICING_ENABLED');
  const mandate = await getMandateInfo(countryCode);
  if (govOn) {
    return { allowed: true, reason: null, mandate };
  }
  // v4.0: government e-invoicing not available
  if (mandate.inScope === true) {
    return {
      allowed: false,
      reason:
        'Government e-invoicing is not available yet for this country. Only draft/proforma documents can be created. Coming in the next update.',
      mandate,
      banner:
        'This country requires government e-invoicing for some or all businesses. A pass here does not mean the invoice was submitted or is valid with the tax authority.'
    };
  }
  // unknown / disputed / out of scope / post-audit / none → allow with acknowledgement
  if (mandate.inScope == null || mandate.model === 'unknown') {
    if (!mandateAck) {
      return {
        allowed: false,
        needs_ack: true,
        reason:
          `In ${countryCode}, some or all businesses must issue invoices through the government system. This document is not a government e-invoice and may not be valid for tax purposes if you are in scope. Check with your accountant.`,
        mandate
      };
    }
  }
  return { allowed: true, reason: null, mandate };
}

async function allocateNumber(client, workspaceId, seriesCode = 'DEFAULT') {
  const series = seriesCode || 'DEFAULT';
  await client.query(
    `INSERT INTO invoice_number_sequences (workspace_id, series_code, next_number)
     VALUES ($1, $2, 1)
     ON CONFLICT (workspace_id, series_code) DO NOTHING`,
    [workspaceId, series]
  );
  const q = await client.query(
    `UPDATE invoice_number_sequences
     SET next_number = next_number + 1
     WHERE workspace_id = $1 AND series_code = $2
     RETURNING next_number - 1 AS n, prefix, pad_width`,
    [workspaceId, series]
  );
  const row = q.rows[0];
  const n = Number(row.n);
  const pad = Number(row.pad_width) || 0;
  const prefix = row.prefix || '';
  const num = pad > 0 ? String(n).padStart(pad, '0') : String(n);
  return { invoice_number: `${prefix}${num}`, sequence: n };
}

function snapshotHash(payload) {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

async function createDraft(userId, workspaceId, body) {
  const {
    country_code,
    doc_type = 'invoice',
    currency = 'USD',
    language = 'en',
    seller = {},
    buyer = {},
    lines = [],
    issue_date,
    due_date,
    notes,
    payment_terms,
    series_code = 'DEFAULT',
    tax_flags = {},
    fx = null
  } = body;

  if(fx){const u=await pool.query('SELECT plan,subscription_status,trial_ends_at FROM users WHERE id=$1',[userId]);const premium=['professional','accountant','accountant_plus','enterprise'].includes(u.rows[0]?.plan);const trial=u.rows[0]?.subscription_status==='trialing'&&new Date(u.rows[0]?.trial_ends_at)>new Date();if(!premium&&!trial)throw new Error('Multi-currency FX rates require Professional or higher.');}
  const totals = computeTotals(lines, currency);
  const q = await pool.query(
    `INSERT INTO issued_invoices (
       workspace_id, user_id, country_code, doc_type, status, series_code,
       issue_date, due_date, currency, language, seller, buyer, lines, totals,
       tax_flags, fx, notes, payment_terms
     ) VALUES ($1,$2,$3,$4,'draft',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     RETURNING *`,
    [
      workspaceId,
      userId,
      country_code,
      doc_type,
      series_code,
      issue_date || null,
      due_date || null,
      currency,
      language,
      JSON.stringify(seller),
      JSON.stringify(buyer),
      JSON.stringify(lines),
      JSON.stringify(totals),
      JSON.stringify(tax_flags),
      fx ? JSON.stringify(fx) : null,
      notes || null,
      payment_terms || null
    ]
  );
  return q.rows[0];
}

async function updateDraft(userId, invoiceId, body) {
  const existing = await pool.query(
    `SELECT * FROM issued_invoices WHERE id = $1 AND user_id = $2`,
    [invoiceId, userId]
  );
  if (!existing.rows[0]) return { error: 'not_found' };
  if (existing.rows[0].status !== 'draft') return { error: 'immutable', message: 'Issued invoices cannot be edited. Use a credit note.' };

  const cur = existing.rows[0];
  const lines = body.lines !== undefined ? body.lines : cur.lines;
  const currency = body.currency || cur.currency;
  if(fx){const u=await pool.query('SELECT plan,subscription_status,trial_ends_at FROM users WHERE id=$1',[userId]);const premium=['professional','accountant','accountant_plus','enterprise'].includes(u.rows[0]?.plan);const trial=u.rows[0]?.subscription_status==='trialing'&&new Date(u.rows[0]?.trial_ends_at)>new Date();if(!premium&&!trial)throw new Error('Multi-currency FX rates require Professional or higher.');}
  const totals = computeTotals(lines, currency);

  const q = await pool.query(
    `UPDATE issued_invoices SET
       country_code = COALESCE($3, country_code),
       doc_type = COALESCE($4, doc_type),
       series_code = COALESCE($5, series_code),
       issue_date = COALESCE($6, issue_date),
       due_date = COALESCE($7, due_date),
       currency = COALESCE($8, currency),
       language = COALESCE($9, language),
       seller = COALESCE($10, seller),
       buyer = COALESCE($11, buyer),
       lines = COALESCE($12, lines),
       totals = $13,
       tax_flags = COALESCE($14, tax_flags),
       fx = COALESCE($15, fx),
       notes = COALESCE($16, notes),
       payment_terms = COALESCE($17, payment_terms),
       updated_at = NOW()
     WHERE id = $1 AND user_id = $2 AND status = 'draft'
     RETURNING *`,
    [
      invoiceId,
      userId,
      body.country_code || null,
      body.doc_type || null,
      body.series_code || null,
      body.issue_date || null,
      body.due_date || null,
      body.currency || null,
      body.language || null,
      body.seller ? JSON.stringify(body.seller) : null,
      body.buyer ? JSON.stringify(body.buyer) : null,
      body.lines ? JSON.stringify(body.lines) : null,
      JSON.stringify(totals),
      body.tax_flags ? JSON.stringify(body.tax_flags) : null,
      body.fx ? JSON.stringify(body.fx) : null,
      body.notes !== undefined ? body.notes : null,
      body.payment_terms !== undefined ? body.payment_terms : null
    ]
  );
  return { invoice: q.rows[0] };
}

async function issueInvoice(userId, invoiceId, { mandate_ack = false } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query(
      `SELECT * FROM issued_invoices WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [invoiceId, userId]
    );
    if (!existing.rows[0]) {
      await client.query('ROLLBACK');
      return { error: 'not_found' };
    }
    const inv = existing.rows[0];
    if (inv.status !== 'draft' && inv.doc_type !== 'proforma') {
      await client.query('ROLLBACK');
      return { error: 'already_issued' };
    }
    if (inv.doc_type === 'proforma') {
      // Proforma stays non-tax; do not assign tax invoice number as issued tax invoice
    }

    const gate = await canIssue(inv.country_code, mandate_ack || inv.mandate_ack);
    if (!gate.allowed) {
      await client.query('ROLLBACK');
      return { error: 'mandate_blocked', ...gate };
    }

    // Universal validation before issue
    const seller = inv.seller || {};
    const buyer = inv.buyer || {};
    const lines = inv.lines || [];
    if (!seller.name && !seller.legal_name) {
      await client.query('ROLLBACK');
      return { error: 'validation', message: 'Seller name is required.' };
    }
    if (!buyer.name && !buyer.legal_name) {
      await client.query('ROLLBACK');
      return { error: 'validation', message: 'Buyer name is required.' };
    }
    if (!inv.issue_date) {
      await client.query('ROLLBACK');
      return { error: 'validation', message: 'Issue date is required.' };
    }
    if (!lines.length) {
      await client.query('ROLLBACK');
      return { error: 'validation', message: 'At least one line item is required.' };
    }

    const { invoice_number } = await allocateNumber(client, inv.workspace_id, inv.series_code || 'DEFAULT');
    const snapshot = {
      id: inv.id,
      invoice_number,
      seller,
      buyer,
      lines,
      totals: inv.totals,
      issue_date: inv.issue_date,
      currency: inv.currency
    };
    const hash = snapshotHash(snapshot);

    const q = await client.query(
      `UPDATE issued_invoices SET
         status = 'issued',
         invoice_number = $3,
         issued_at = NOW(),
         content_hash = $4,
         mandate_ack = $5,
         assurance_tier = $6,
         updated_at = NOW()
       WHERE id = $1 AND user_id = $2
       RETURNING *`,
      [invoiceId, userId, invoice_number, hash, !!mandate_ack, gate.mandate?.tier || 1]
    );

    await client.query(
      `INSERT INTO audit_events (actor_user_id, action, entity_type, entity_id, metadata)
       VALUES ($1, 'invoice.issued', 'issued_invoice', $2, $3)
       ON CONFLICT DO NOTHING`,
      [userId, invoiceId, JSON.stringify({ invoice_number, country_code: inv.country_code })]
    ).catch(() => {
      // audit_events may use different column names in older schema — non-fatal
    });

    await client.query('COMMIT');
    return { invoice: q.rows[0], mandate: gate.mandate };
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    throw e;
  } finally {
    client.release();
  }
}

module.exports = {
  computeTotals,
  getMandateInfo,
  canIssue,
  createDraft,
  updateDraft,
  issueInvoice,
  allocateNumber,
  UNIVERSAL_REQUIRED
};
