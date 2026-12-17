import fs from 'node:fs';
import { Daytona } from '@daytona/sdk';

function readEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const values = {};
  for (const raw of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const index = line.indexOf('=');
    if (index < 1) continue;
    const key = line.slice(0, index).trim();
    let value = line.slice(index + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    values[key] = value;
  }
  return values;
}


function validateEnvVars(envVars) {
  const required = [
    'DATABASE_URL',
    'S3_ENDPOINT',
    'S3_BUCKET',
    'S3_ACCESS_KEY',
    'S3_SECRET_KEY',
    'JWT_SECRET',
    'ENCRYPTION_KEY',
    'EDGE_SHARED_SECRET',
    'COOKIE_DOMAIN',
    'FRONTEND_ORIGIN',
    'API_PUBLIC_ORIGIN',
    'STRIPE_SECRET_KEY',
    'AI_PROVIDER_HOSTS'
  ];
  const missing = required.filter((key) => {
    const value = String(envVars[key] || '').trim();
    return !value || value.includes('...') ||
      /replace-with|your-domain\.example/i.test(value);
  });
  if (missing.length) {
    throw new Error(`Complete these required .env.daytona values before creating/updating the sandbox: ${missing.join(', ')}`);
  }
  if (String(envVars.EDGE_SHARED_SECRET).length < 32) {
    throw new Error('EDGE_SHARED_SECRET must be at least 32 characters.');
  }
  if (String(envVars.JWT_SECRET).length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters.');
  }
  if (!/^[a-f0-9]{64}$/i.test(String(envVars.ENCRYPTION_KEY))) {
    throw new Error('ENCRYPTION_KEY must be 64 hexadecimal characters.');
  }
  if (envVars.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'true') {
    throw new Error('DATABASE_SSL_REJECT_UNAUTHORIZED must be true for the backup.');
  }
  if (!String(envVars.S3_ENDPOINT).startsWith('https://')) {
    throw new Error('S3_ENDPOINT must use HTTPS.');
  }
  if (!String(envVars.FRONTEND_ORIGIN).startsWith('https://') ||
      !String(envVars.API_PUBLIC_ORIGIN).startsWith('https://')) {
    throw new Error('FRONTEND_ORIGIN and API_PUBLIC_ORIGIN must use HTTPS.');
  }
}

async function applyLifecycle(sandbox) {
  await sandbox.setAutostopInterval(0);
  await sandbox.setAutoArchiveInterval(0); // 0 = maximum archive interval, not "never".
  await sandbox.setAutoDeleteInterval(-1);
  await sandbox.setTtl(0);
  await sandbox.setPublic(false);
  try {
    await sandbox.setAutoPauseInterval(0);
  } catch (error) {
    if (/not supported|unsupported|not available/i.test(error.message)) {
      console.warn(`Auto-pause is not supported by this sandbox class: ${error.message}`);
    } else {
      throw error;
    }
  }
  await sandbox.setLabels({
    ...(sandbox.labels || {}),
    app: 'veralo',
    role: 'backup'
  });
}

async function findByName(daytona, name) {
  for await (const candidate of daytona.list({ labels: { app: 'veralo' } })) {
    if (candidate.name === name) return candidate;
  }
  return null;
}

async function main() {
  if (!process.env.DAYTONA_API_KEY) throw new Error('DAYTONA_API_KEY is required.');
  const name = process.env.DAYTONA_SANDBOX_NAME || 'veralo-api-backup';
  const envFile = process.env.DAYTONA_ENV_FILE || '.env.daytona';
  const envVars = readEnvFile(envFile);
  validateEnvVars(envVars);
  const daytona = new Daytona();

  let sandbox;
  if (process.env.DAYTONA_SANDBOX_ID) {
    sandbox = await daytona.get(process.env.DAYTONA_SANDBOX_ID);
  } else {
    sandbox = await findByName(daytona, name);
  }

  if (!sandbox) {
    sandbox = await daytona.create({
      image: process.env.DAYTONA_IMAGE || 'node:20-bookworm-slim',
      name,
      target: process.env.DAYTONA_REGION || 'us',
      language: 'javascript',
      resources: { cpu: 4, memory: 8, disk: 10 },
      envVars,
      autoStopInterval: 0,
      autoArchiveInterval: 0,
      autoDeleteInterval: -1,
      ttlMinutes: 0,
      public: false,
      labels: { app: 'veralo', role: 'backup' }
    }, { timeout: 300, onSnapshotCreateLogs: (chunk) => process.stdout.write(chunk) });
    console.log('Created Daytona sandbox.');
  } else {
    await sandbox.refreshData();
    await applyLifecycle(sandbox);
    if (Object.keys(envVars).length) {
      await sandbox.updateEnv(envVars);
      console.log(`Applied ${Object.keys(envVars).length} environment variables from ${envFile}. Values were not printed.`);
    }
    const actual = {
      cpu: sandbox.cpu,
      memory: sandbox.memory,
      disk: sandbox.disk,
      sandbox_class: sandbox.sandboxClass
    };
    console.log('Existing sandbox resources:', JSON.stringify(actual));
    if (actual.cpu !== 4 || actual.memory !== 8 || actual.disk !== 10) {
      console.warn('Resource allocation differs from Round 3 target (4 CPU / 8 GiB / 10 GiB). Resize it in Daytona before production use.');
    }
  }

  await applyLifecycle(sandbox);
  await sandbox.refreshData();
  if (sandbox.state !== 'started') await sandbox.start(120);

  const preview = await sandbox.getPreviewLink(Number(process.env.PORT || 8080));
  console.log(`SANDBOX_ID=${sandbox.id}`);
  console.log(`BACKUP_ORIGIN=${preview.url}`);
  console.log('DAYTONA_PREVIEW_TOKEN is a secret. Copy it directly into the Cloudflare Worker secret store; do not commit it.');
  console.log(`DAYTONA_PREVIEW_TOKEN=${preview.token}`);
  console.log('Next: clone the project in this sandbox, run scripts/daytona/bootstrap.sh as root, then scripts/daytona/start.sh.');
}

main().catch((error) => {
  console.error('Daytona sandbox configuration failed:', error.message);
  process.exitCode = 1;
});
