'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { pool, migrate } = require('../src/db');

(async () => {
  try {
    await migrate();
    const root = path.resolve(__dirname, '../../');
    const baseline = await fs.readFile(path.join(root, 'database/schema.sql'), 'utf8');
    await pool.query(baseline);
    const migrations = [
      '003_v3_full_platform.sql','004_v31_improvements.sql','005_v4_country_engine.sql',
      '006_v4_documents_storage.sql','007_v4_integrations.sql','008_v4_ai_feedback_roles.sql',
      '009_v4_plans_invoice_maker.sql','010_v4_p2_connectors_delivery.sql',
      '011_v4_p3_security.sql','012_v4_completion_foundation.sql','013_v4_organisations_collaboration.sql',
      '014_v4_round3_connector_failover.sql'
    ];
    for (const file of migrations) {
      await pool.query(await fs.readFile(path.join(root, 'database/migrations', file), 'utf8'));
    }
    const applied = await pool.query('SELECT version FROM schema_migrations ORDER BY version');
    process.stdout.write(JSON.stringify({ok:true,reapplied:migrations.length,recorded:applied.rows.map(r=>r.version)})+'\n');
  } catch (error) {
    process.stderr.write(JSON.stringify({ok:false,error:error.message})+'\n');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
