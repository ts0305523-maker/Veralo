const { pool } = require('../db');
const { encrypt, decrypt } = require('../security/crypto');

async function setKey(provider, slot, rawKey) {
  const enc = encrypt(rawKey);
  await pool.query(
    `INSERT INTO ai_provider_keys(provider, slot, encrypted_value, enabled, failure_count)
     VALUES($1,$2,$3,TRUE,0)
     ON CONFLICT (provider, slot) DO UPDATE SET encrypted_value=$3, enabled=TRUE, failure_count=0, updated_at=NOW()`,
    [provider, slot, enc]
  );
}

async function getKey(provider) {
  // Prefer enabled keys with lowest failure count, then most recently used
  const q = await pool.query(
    `SELECT encrypted_value, slot FROM ai_provider_keys
     WHERE provider=$1 AND enabled=TRUE
     ORDER BY failure_count ASC, last_used_at DESC NULLS LAST
     LIMIT 1`,
    [provider]
  );
  if (!q.rows[0]) return null;
  try {
    const key = decrypt(q.rows[0].encrypted_value);
    await pool.query(
      `UPDATE ai_provider_keys SET last_used_at=NOW() WHERE provider=$1 AND slot=$2`,
      [provider, q.rows[0].slot]
    );
    return { key, slot: q.rows[0].slot };
  } catch {
    return null;
  }
}

async function markFailure(provider, slot) {
  await pool.query(
    `UPDATE ai_provider_keys SET failure_count = failure_count + 1 WHERE provider=$1 AND slot=$2`,
    [provider, slot]
  );
}

async function listKeys() {
  const q = await pool.query(
    `SELECT provider, slot, enabled, failure_count, last_used_at, updated_at
     FROM ai_provider_keys ORDER BY provider, slot`
  );
  return q.rows;
}

async function markSuccess(provider, slot) {
  await pool.query(
    `UPDATE ai_provider_keys SET failure_count=GREATEST(failure_count-1,0) WHERE provider=$1 AND slot=$2`,
    [provider, slot]
  );
}
module.exports = { setKey, getKey, markFailure, markSuccess, listKeys };
