'use strict';

const role = process.env.INSTANCE_ROLE || 'primary';
if (!['primary', 'backup'].includes(role)) {
  throw new Error('INSTANCE_ROLE must be primary or backup');
}

const production = process.env.NODE_ENV === 'production';
const instance = Object.freeze({
  id: process.env.INSTANCE_ID || process.env.RENDER_INSTANCE_ID || (production ? '' : `${role}-local`),
  role,
  version: process.env.RENDER_GIT_COMMIT || process.env.APP_VERSION || 'dev',
  runMigrations: process.env.RUN_MIGRATIONS
    ? process.env.RUN_MIGRATIONS === 'true'
    : role === 'primary',
  runScheduledJobs: process.env.RUN_SCHEDULED_JOBS
    ? process.env.RUN_SCHEDULED_JOBS === 'true'
    : role === 'primary',
  workerEnabled: process.env.WORKER_ENABLED !== 'false',
  dbPoolMax: Number(process.env.DB_POOL_MAX || (role === 'backup' ? 5 : 10)),
  edgeLock: process.env.EDGE_LOCK === 'true',
  researchEnabled: process.env.RESEARCH_ENABLED !== 'false',
  ocrLangs: process.env.OCR_LANGS || 'eng',
  workerConcurrency: Number(process.env.WORKER_CONCURRENCY || (role === 'backup' ? 2 : 3))
});

if (production && !instance.id) {
  throw new Error('INSTANCE_ID is required in production');
}
if (!Number.isInteger(instance.dbPoolMax) || instance.dbPoolMax < 1 || instance.dbPoolMax > 100) {
  throw new Error('DB_POOL_MAX must be an integer between 1 and 100');
}

module.exports = instance;
