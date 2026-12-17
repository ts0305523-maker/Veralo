/**
 * Supplier memory + bank-change alert (spec 19.4, 21.2).
 * Per-workspace only. Never share across customers.
 */
const crypto = require('node:crypto');
const { pool } = require('../db');
const { encrypt, decrypt } = require('../security/crypto');

function maskAccount(num) {
  const s = String(num || '').replace(/\s/g, '');
  if (s.length < 4) return '****';
  return '*'.repeat(Math.max(0, s.length - 4)) + s.slice(-4);
}

function accountHash(num) {
  return crypto.createHash('sha256').update(String(num || '').replace(/\s/g, '')).digest('hex');
}

async function findSupplier(workspaceId, { name, taxId }) {
  if (taxId) {
    const q = await pool.query(
      `SELECT * FROM supplier_memory WHERE workspace_id=$1 AND tax_id=$2 LIMIT 1`,
      [workspaceId, taxId]
    );
    if (q.rows[0]) return q.rows[0];
  }
  if (name) {
    const q = await pool.query(
      `SELECT * FROM supplier_memory
       WHERE workspace_id=$1 AND (
         lower(canonical_name)=lower($2) OR lower($2) = ANY(SELECT lower(unnest(name_variants)))
       ) LIMIT 1`,
      [workspaceId, name]
    );
    if (q.rows[0]) return q.rows[0];
  }
  return null;
}

async function upsertSupplier(workspaceId, data) {
  const existing = await findSupplier(workspaceId, { name: data.name, taxId: data.tax_id });
  let bankMasked = null;
  let bankHash = null;
  let bankEnc = null;
  if (data.bank_account) {
    bankMasked = maskAccount(data.bank_account);
    bankHash = accountHash(data.bank_account);
    try {
      bankEnc = encrypt(String(data.bank_account));
    } catch {
      bankEnc = null; // ENCRYPTION_KEY missing in some envs
    }
  }

  if (existing) {
    const variants = new Set([...(existing.name_variants || []), data.name].filter(Boolean));
    const q = await pool.query(
      `UPDATE supplier_memory SET
         canonical_name = COALESCE($3, canonical_name),
         name_variants = $4,
         tax_id = COALESCE($5, tax_id),
         default_category = COALESCE($6, default_category),
         default_account = COALESCE($7, default_account),
         default_tax_code = COALESCE($8, default_tax_code),
         bank_account_masked = COALESCE($9, bank_account_masked),
         bank_account_hash = COALESCE($10, bank_account_hash),
         bank_account_enc = COALESCE($11, bank_account_enc),
         last_seen_at = NOW(),
         updated_at = NOW()
       WHERE id=$1 AND workspace_id=$2 RETURNING *`,
      [
        existing.id,
        workspaceId,
        data.name || null,
        Array.from(variants),
        data.tax_id || null,
        data.default_category || null,
        data.default_account || null,
        data.default_tax_code || null,
        bankMasked,
        bankHash,
        bankEnc
      ]
    );
    return q.rows[0];
  }

  const q = await pool.query(
    `INSERT INTO supplier_memory (
       workspace_id, canonical_name, name_variants, tax_id,
       default_category, default_account, default_tax_code,
       bank_account_masked, bank_account_hash, bank_account_enc, last_seen_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW()) RETURNING *`,
    [
      workspaceId,
      data.name || 'Unknown',
      data.name ? [data.name] : [],
      data.tax_id || null,
      data.default_category || null,
      data.default_account || null,
      data.default_tax_code || null,
      bankMasked,
      bankHash,
      bankEnc
    ]
  );
  return q.rows[0];
}

/**
 * Compare bank details on an uploaded invoice with remembered supplier.
 * High-severity finding if different. Blocks auto-export until acknowledged.
 */
async function checkBankChange(workspaceId, documentId, supplierName, supplierTaxId, bankAccountOnDoc) {
  if (!bankAccountOnDoc) return { changed: false };
  const supplier = await findSupplier(workspaceId, { name: supplierName, taxId: supplierTaxId });
  if (!supplier || !supplier.bank_account_hash) return { changed: false, supplier };
  const incoming = accountHash(bankAccountOnDoc);
  if (incoming === supplier.bank_account_hash) return { changed: false, supplier };

  return {
    changed: true,
    supplier,
    finding: {
      rule_id: 'bank_details_changed',
      severity: 'error',
      field: 'bank_account',
      message:
        'Bank details differ from previous invoices from this supplier. Verify by phone using a number you already trust.',
      previous_masked: supplier.bank_account_masked,
      new_masked: maskAccount(bankAccountOnDoc)
    }
  };
}

async function acknowledgeBankChange(userId, documentId, supplierMemoryId, note, previousMasked, newMasked) {
  await pool.query(
    `INSERT INTO bank_change_acknowledgements
       (document_id, user_id, supplier_memory_id, previous_masked, new_masked, note)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [documentId, userId, supplierMemoryId || null, previousMasked || null, newMasked || null, note || null]
  );
}

module.exports = {
  findSupplier,
  upsertSupplier,
  checkBankChange,
  acknowledgeBankChange,
  maskAccount
};
