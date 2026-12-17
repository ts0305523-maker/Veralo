import path from 'node:path';
import { Daytona } from '@daytona/sdk';

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

async function main() {
  const sandboxId = process.env.DAYTONA_SANDBOX_ID;
  const tag = process.env.RELEASE_TAG;
  const releaseSha = process.env.RELEASE_SHA;
  const repository = process.env.DEPLOY_REPOSITORY_URL;

  if (!process.env.DAYTONA_API_KEY || !sandboxId || !tag || !releaseSha || !repository) {
    throw new Error('DAYTONA_API_KEY, DAYTONA_SANDBOX_ID, RELEASE_TAG, RELEASE_SHA and DEPLOY_REPOSITORY_URL are required.');
  }
  if (!/^[A-Za-z0-9._/-]{1,120}$/.test(tag)) throw new Error('Invalid release tag.');
  const repositoryUrl = new URL(repository);
  if (repositoryUrl.protocol !== 'https:' || repositoryUrl.username || repositoryUrl.password) {
    throw new Error('DEPLOY_REPOSITORY_URL must be a tokenless HTTPS repository URL.');
  }

  const daytona = new Daytona();
  const sandbox = await daytona.get(sandboxId);
  await sandbox.refreshData();
  await sandbox.setAutostopInterval(0);
  await sandbox.setAutoArchiveInterval(0);
  await sandbox.setAutoDeleteInterval(-1);
  await sandbox.setTtl(0);
  await sandbox.setPublic(false);
  await sandbox.updateEnv({
    APP_VERSION: releaseSha,
    INSTANCE_ROLE: 'backup',
    RUN_MIGRATIONS: 'false',
    RUN_SCHEDULED_JOBS: 'false'
  });
  if (sandbox.state !== 'started') await sandbox.start(120);

  const workDir = await sandbox.getWorkDir();
  const deployPath = process.env.DAYTONA_DEPLOY_PATH || path.posix.join(workDir, 'veralo');
  if (!deployPath.startsWith(`${workDir}/`) || /[\s;&|`$]/.test(deployPath)) {
    throw new Error('DAYTONA_DEPLOY_PATH must be a simple subdirectory inside the sandbox work directory.');
  }

  const repoQ = shellQuote(repository);
  const tagQ = shellQuote(tag);
  const command = [
    `mkdir -p ${shellQuote(deployPath)}`,
    `cat > /tmp/veralo-git-askpass <<'ASKPASS'\n#!/bin/sh\ncase "$1" in\n  *Username*) printf '%s\\n' 'x-access-token' ;;\n  *Password*) printf '%s\\n' "$GITHUB_TOKEN" ;;\nesac\nASKPASS`,
    'chmod 700 /tmp/veralo-git-askpass',
    'export GIT_ASKPASS=/tmp/veralo-git-askpass GIT_TERMINAL_PROMPT=0',
    `if [ ! -d ${shellQuote(deployPath)}/.git ]; then git clone ${repoQ} ${shellQuote(deployPath)}; fi`,
    `cd ${shellQuote(deployPath)}`,
    'git fetch --tags origin',
    `git checkout ${tagQ}`,
    'rm -f /tmp/veralo-git-askpass',
    './scripts/daytona/bootstrap.sh',
    'supervisorctl -c scripts/daytona/supervisord.conf shutdown >/dev/null 2>&1 || true',
    'sleep 2',
    'nohup ./scripts/daytona/start.sh >/tmp/veralo-supervisor-start.log 2>&1 </dev/null &'
  ].join(' && ');

  const result = await sandbox.process.executeCommand(
    `bash -lc ${shellQuote(command)}`,
    workDir,
    { GITHUB_TOKEN: process.env.GITHUB_TOKEN || '' },
    600
  );
  if (result.exitCode !== 0) {
    throw new Error(`Daytona deployment command failed: ${result.artifacts?.stdout || result.result || 'no output'}`);
  }
  console.log(result.artifacts?.stdout || result.result || 'Daytona deployment command completed.');

  await sandbox.refreshData();
  const preview = await sandbox.getPreviewLink(Number(process.env.PORT || 8080));
  let ready = false;
  let lastStatus = 'not_checked';
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const response = await fetch(new URL('/ready', preview.url), {
        headers: { 'X-Daytona-Preview-Token': preview.token },
        signal: AbortSignal.timeout(5000)
      });
      const body = await response.json().catch(() => ({}));
      lastStatus = body.status || `http_${response.status}`;
      if (response.ok && ['ready', 'degraded'].includes(body.status) && body.version === releaseSha) {
        ready = true;
        break;
      }
    } catch (error) {
      lastStatus = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }

  console.log(`DAYTONA_BACKUP_ORIGIN=${preview.url}`);
  console.log(`DAYTONA_SANDBOX_ID=${sandbox.id}`);
  console.log(`DAYTONA_READY_STATUS=${lastStatus}`);
  console.log(`EXPECTED_RELEASE_SHA=${releaseSha}`);
  console.log('Update the Cloudflare DAYTONA_PREVIEW_TOKEN secret if the preview token has changed.');
  if (!ready) throw new Error('Daytona backup did not become ready on the requested release. Do not route production traffic to it.');
}

main().catch((error) => {
  console.error('Daytona deploy failed:', error.message);
  process.exitCode = 1;
});
