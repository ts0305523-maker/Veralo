'use strict';

const fs = require('node:fs/promises');
const { pool } = require('../db');
const storage = require('./storage');
const { probeClamAV } = require('./status');
const instance = require('../config/instance');
const { schemaCompatibility, egressStatus, diskStatus } = require('./readiness-utils');

const CODE_SCHEMA_VERSION = '014_v4_round3_connector_failover';

async function getReadyStatus() {
  const components = {
    database: { ok: false },
    schema: { ok: false, code_version: CODE_SCHEMA_VERSION },
    storage: { ok: false },
    queue: { ok: false },
    clamav: { ok: false, optional_for_readiness: true },
    egress: { ok: process.env.NODE_ENV !== 'production', required: true },
    disk: { ok: true, free_bytes: null }
  };
  try {
    const databaseStartedAt = Date.now();
    const db = await pool.query('SELECT 1');
    components.database = {
      ok: db.rowCount === 1,
      latency_ms: Date.now() - databaseStartedAt
    };
  } catch (error) {
    components.database = { ok: false, error: 'database_unreachable' };
  }

  try {
    const applied = await pool.query(
      'SELECT version FROM schema_migrations ORDER BY applied_at DESC LIMIT 1'
    );
    const dbVersion = applied.rows[0]?.version || '000';
    const compatibility = schemaCompatibility(dbVersion, CODE_SCHEMA_VERSION);
    components.schema = {
      ...compatibility,
      db_version: dbVersion,
      code_version: CODE_SCHEMA_VERSION
    };
  } catch {
    components.schema = { ok: false, reason: 'schema_version_unavailable' };
  }

  try {
    const storageStartedAt = Date.now();
    await storage.probe();
    components.storage = { ok: true, latency_ms: Date.now() - storageStartedAt };
  } catch {
    components.storage = { ok: false, error: 'object_storage_unreachable' };
  }

  try {
    await pool.query('SELECT 1 FROM processing_jobs LIMIT 1');
    components.queue = { ok: true };
  } catch {
    components.queue = { ok: false, error: 'queue_unavailable' };
  }

  try {
    await probeClamAV();
    components.clamav = { ok: true, optional_for_readiness: true };
  } catch {
    components.clamav = { ok: false, optional_for_readiness: true, upload_routes_unavailable: true };
  }

  if (process.env.EGRESS_STATUS_FILE) {
    try {
      const report = JSON.parse(await fs.readFile(process.env.EGRESS_STATUS_FILE, 'utf8'));
      const maxAgeMs = Number(process.env.EGRESS_MAX_AGE_SECONDS || 900) * 1000;
      components.egress = egressStatus(report, maxAgeMs);
    } catch {
      components.egress = { ok: false, required: true, reason: 'egress_check_missing_or_invalid' };
    }
  } else if (process.env.NODE_ENV === 'production' && instance.role === 'backup') {
    components.egress = { ok: false, required: true, reason: 'egress_check_not_run' };
  } else {
    components.egress = { ok: true, required: instance.role === 'backup', note: 'Primary egress is not gated by the Daytona probe.' };
  }

  try {
    const stat = await fs.statfs(process.env.TMP_DIR || '/tmp');
    const freeBytes = Number(stat.bavail) * Number(stat.bsize);
    components.disk = diskStatus(freeBytes);
  } catch {
    components.disk = diskStatus(null);
  }

  const required = ['database', 'schema', 'storage', 'queue', 'egress'];
  const down = required.some((key) => !components[key].ok);
  const degraded = !down && (!components.clamav.ok || !components.disk.ok);
  return {
    instance_id: instance.id,
    role: instance.role,
    version: instance.version,
    schema_version: components.schema.db_version || null,
    components,
    status: down ? 'down' : degraded ? 'degraded' : 'ready'
  };
}

module.exports = { getReadyStatus };
