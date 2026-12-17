'use strict';

const path = require('node:path');
const { spawn } = require('node:child_process');
const { withAdvisoryLock } = require('../src/services/job-lock');

const ALLOWED = new Set([
  'run-retention.js',
  'backup.sh',
  'backup-objects.sh',
  'restore-test.sh',
  'check-pack-sources.js',
  'expire-reviews.js',
  'billing-dunning.js',
  'cleanup-rate-limits.js'
]);

async function main() {
  const script = process.argv[2];
  if (!ALLOWED.has(script)) throw new Error(`Scheduled script is not allow-listed: ${script || '(missing)'}`);
  if (process.env.RUN_SCHEDULED_JOBS === 'false') {
    console.log(`[job-lock] ${script}: skipped, RUN_SCHEDULED_JOBS=false`);
    return;
  }
  const lockName = `veralo:scheduled:${script}`;
  const instanceId = process.env.INSTANCE_ID || process.env.RENDER_INSTANCE_ID || 'unknown';
  console.log(`[scheduled ${instanceId}] starting ${script}`);
  const result = await withAdvisoryLock(lockName, () => new Promise((resolve, reject) => {
    const shellScript = script.endsWith('.sh');
    const command = shellScript ? 'bash' : process.execPath;
    const args = shellScript
      ? [path.resolve(__dirname, script)]
      : [path.resolve(__dirname, script)];
    const child = spawn(command, args, {
      cwd: path.resolve(__dirname, '..'),
      env: process.env,
      stdio: 'inherit'
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) {
        console.log(`[scheduled ${instanceId}] completed ${script}`);
        resolve({ exitCode: 0 });
      }
      else reject(new Error(`${script} exited with code ${code} (${signal || 'no signal'})`));
    });
  }));
  if (result?.skipped) process.exitCode = 0;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
