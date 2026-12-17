'use strict';
require('dotenv').config();
const { pool } = require('../src/db');

async function main() {
  const result = await pool.query('DELETE FROM rate_limit_counters WHERE expires_at < NOW()');
  console.log(`Expired shared rate-limit windows removed: ${result.rowCount}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => pool.end());
