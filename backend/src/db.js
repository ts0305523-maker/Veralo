const { Pool } = require('pg');
const fs = require('node:fs/promises');
const path = require('node:path');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  application_name: process.env.INSTANCE_ID || process.env.RENDER_INSTANCE_ID || 'veralo-local',
  ssl: process.env.NODE_ENV === 'production'
    ? { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false', ...(process.env.DATABASE_CA_CERT ? { ca: require('node:fs').readFileSync(process.env.DATABASE_CA_CERT, 'utf8') } : {}) }
    : false,
  max: Number(process.env.DB_POOL_MAX || (process.env.INSTANCE_ROLE === 'backup' ? 5 : 10)),
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 30000,
  statement_timeout: Number(process.env.DB_STATEMENT_TIMEOUT_MS || 30000),
  query_timeout: Number(process.env.DB_QUERY_TIMEOUT_MS || 35000),
  idle_in_transaction_session_timeout: Number(process.env.DB_IDLE_TRANSACTION_TIMEOUT_MS || 60000)
});

let migrationPromise;
async function migrate() {
  if (!migrationPromise) {
    migrationPromise = (async () => {
      const client = await pool.connect();
      try {
        await client.query('SELECT pg_advisory_lock($1)', [734921006]);
        const root = path.resolve(__dirname, '../../');
        const baseline = await fs.readFile(path.join(root, 'database/schema.sql'), 'utf8');
        await client.query(baseline);
        await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
          version TEXT PRIMARY KEY,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
        const versions = [
          ['003_v3_full_platform', 'database/migrations/003_v3_full_platform.sql'],
          ['004_v31_improvements', 'database/migrations/004_v31_improvements.sql'],
          ['005_v4_country_engine', 'database/migrations/005_v4_country_engine.sql'],
          ['006_v4_documents_storage', 'database/migrations/006_v4_documents_storage.sql'],
          ['007_v4_integrations', 'database/migrations/007_v4_integrations.sql'],
          ['008_v4_ai_feedback_roles', 'database/migrations/008_v4_ai_feedback_roles.sql'],
          ['009_v4_plans_invoice_maker', 'database/migrations/009_v4_plans_invoice_maker.sql'],
          ['010_v4_p2_connectors_delivery', 'database/migrations/010_v4_p2_connectors_delivery.sql'],
          ['011_v4_p3_security', 'database/migrations/011_v4_p3_security.sql'],
          ['012_v4_completion_foundation', 'database/migrations/012_v4_completion_foundation.sql'],
          ['013_v4_organisations_collaboration', 'database/migrations/013_v4_organisations_collaboration.sql'],
          ['014_v4_round3_connector_failover', 'database/migrations/014_v4_round3_connector_failover.sql']
        ];

        for (const [version, rel] of versions) {
          const applied = await client.query('SELECT 1 FROM schema_migrations WHERE version=$1', [version]);
          if (!applied.rowCount) {
            const migration = await fs.readFile(path.join(root, rel), 'utf8');
            await client.query(migration);
            await client.query('INSERT INTO schema_migrations(version) VALUES($1)', [version]);
          }
        }
      } catch (error) {
        migrationPromise = null;
        throw error;
      } finally {
        try { await client.query('SELECT pg_advisory_unlock($1)', [734921006]); } catch {}
        client.release();
      }
    })();
  }
  return migrationPromise;
}

module.exports = { pool, migrate };
