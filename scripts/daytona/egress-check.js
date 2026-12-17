'use strict';

const fs = require('node:fs');
const net = require('node:net');
const { URL } = require('node:url');

function parseHost(value, defaultPort) {
  if (!value) return null;
  try {
    const url = new URL(value.includes('://') ? value : `tcp://${value}`);
    return { host: url.hostname, port: Number(url.port || defaultPort) };
  } catch {
    return null;
  }
}

function configuredTargets() {
  const targets = [];
  const add = (name, value, port, required = false) => {
    const parsed = parseHost(value, port);
    if (parsed) targets.push({ name, ...parsed, required });
    else if (required) targets.push({ name, host: 'missing.invalid', port, required: true, noProvider: true });
  };

  add('postgres', process.env.DATABASE_URL, 5432, true);
  add('object_storage', process.env.S3_ENDPOINT, 443, true);
  add('stripe', process.env.STRIPE_API_BASE_URL || 'https://api.stripe.com', 443, true);

  const ai = [
    ['google', process.env.GOOGLE_AI_BASE_URL || 'https://generativelanguage.googleapis.com', ['GOOGLE_API_KEY','GEMINI_API_KEY']],
    ['groq', 'https://api.groq.com', ['GROQ_API_KEY']],
    ['openrouter', 'https://openrouter.ai', ['OPENROUTER_API_KEY']],
    ['mistral', 'https://api.mistral.ai', ['MISTRAL_API_KEY']],
    ['cloudflare_ai', process.env.CLOUDFLARE_AI_BASE_URL || 'https://api.cloudflare.com', ['CLOUDFLARE_API_TOKEN']],
    ['openai', 'https://api.openai.com', ['OPENAI_API_KEY']]
  ];
  const enabledAi = ai.filter(([, , keys]) => keys.some((key) => process.env[key]));
  const configuredHosts = String(process.env.AI_PROVIDER_HOSTS || '').split(',')
    .map((value) => value.trim()).filter(Boolean);
  for (const [name, url] of enabledAi.map(([name, url]) => [name, url])) {
    add(`ai_${name}`, url, 443, false);
  }
  configuredHosts.forEach((url, index) => add(`ai_configured_${index + 1}`, url, 443, false));
  if (!enabledAi.length && !configuredHosts.length) {
    targets.push({ name: 'at_least_one_ai_provider', host: 'invalid.local', port: 443, required: false, noProvider: true });
  }

  add('vies', 'https://ec.europa.eu', 443, false);
  add('hmrc', process.env.HMRC_API_BASE_URL, 443, false);
  add('email', process.env.SMTP_HOST, Number(process.env.SMTP_PORT || 587), false);
  add('phone_verification', process.env.PHONE_VERIFY_BASE_URL, 443, false);
  add('captcha', process.env.TURNSTILE_VERIFY_URL || 'https://challenges.cloudflare.com', 443, false);
  add('clamav_signatures', 'https://database.clamav.net', 443, false);
  for (const name of ['QBO_API_BASE_URL','XERO_API_BASE_URL','FAKTUROWNIA_API_BASE_URL','WFIRMA_API_BASE_URL','INFAKT_API_BASE_URL','IFIRMA_API_BASE_URL']) {
    add(name.toLowerCase(), process.env[name], 443, false);
  }
  return targets;
}

function check(target, timeoutMs = 4000) {
  if (target.noProvider) return Promise.resolve({ ...target, ok: false, error: 'no_ai_provider_key_configured' });
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: target.host, port: target.port });
    const timer = setTimeout(() => {
      socket.destroy();
      resolve({ ...target, ok: false, error: 'timeout' });
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.end();
      resolve({ ...target, ok: true });
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      resolve({ ...target, ok: false, error: error.code || 'connect_failed' });
    });
  });
}

async function main() {
  const targets = configuredTargets();
  const results = await Promise.all(targets.map((target) => check(target)));
  const requiredFailedBase = results.filter((result) => result.required && !result.ok).length;
  const aiTargets = results.filter((result) => result.name.startsWith('ai_'));
  const aiGroupFailed = aiTargets.length === 0 || !aiTargets.some((result) => result.ok);
  const requiredFailed = requiredFailedBase + (aiGroupFailed ? 1 : 0);
  const report = {
    checked_at: new Date().toISOString(),
    required_failed: requiredFailed,
    ai_group_failed: aiGroupFailed,
    results
  };
  const output = process.env.EGRESS_STATUS_FILE || '/tmp/veralo-egress.json';
  fs.writeFileSync(output, JSON.stringify(report, null, 2), { mode: 0o600 });
  for (const result of results) {
    console.log(`${result.ok ? 'PASS' : 'FAIL'} ${result.name}${result.error ? ` (${result.error})` : ''}`);
  }
  console.log(`Required failures: ${requiredFailed}; report: ${output}`);
  if (requiredFailed) process.exitCode = 1;
}

if (require.main === module) main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

module.exports = { configuredTargets, check };
