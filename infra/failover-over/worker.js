'use strict';

const STATE_KEY = 'https://veralo-edge.internal/health-state';
const HEALTH_TTL_SECONDS = 10;
const MAX_REPLAY_BYTES = 1024 * 1024;
const RETRYABLE_STATUS = new Set([502, 503, 504]);

function shouldRetry(method, responseStatus, networkError, hasIdempotencyKey, timedOut) {
  const verb = String(method || 'GET').toUpperCase();
  if (['GET', 'HEAD', 'OPTIONS'].includes(verb)) {
    return Boolean(networkError || RETRYABLE_STATUS.has(responseStatus));
  }
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(verb)) return false;
  if (responseStatus === 500 || (responseStatus >= 400 && responseStatus < 500)) return false;
  if (RETRYABLE_STATUS.has(responseStatus)) return true;
  if (networkError && !timedOut) return true;
  return Boolean(networkError && timedOut && hasIdempotencyKey);
}

async function timeoutFetch(url, options, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal, redirect: 'manual' });
  } finally {
    clearTimeout(timer);
  }
}

async function readState() {
  const cache = caches.default;
  const cached = await cache.match(STATE_KEY);
  if (!cached) return {
    active: 'primary',
    primaryHealthy: false,
    primaryGoodProbes: 0,
    lastSwitchAt: null
  };
  try { return await cached.json(); } catch { return { active: 'primary', primaryGoodProbes: 0 }; }
}

async function saveState(state) {
  const cache = caches.default;
  await cache.put(STATE_KEY, new Response(JSON.stringify(state), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=3600' }
  }));
}

function originUrl(origin, requestUrl) {
  const incoming = new URL(requestUrl);
  const target = new URL(origin);
  target.pathname = incoming.pathname;
  target.search = incoming.search;
  return target.toString();
}

function originHeaders(request, env, originName) {
  const headers = new Headers(request.headers);
  headers.set('X-Edge-Secret', env.EDGE_SHARED_SECRET || '');
  headers.set('X-Request-Id', headers.get('X-Request-Id') || crypto.randomUUID());
  if (originName === 'backup' && env.DAYTONA_PREVIEW_TOKEN) {
    headers.set('x-daytona-preview-token', env.DAYTONA_PREVIEW_TOKEN);
  }
  return headers;
}

async function probe(origin, env, name) {
  if (!origin) return false;
  try {
    const headers = new Headers({ 'X-Edge-Secret': env.EDGE_SHARED_SECRET || '' });
    if (name === 'backup' && env.DAYTONA_PREVIEW_TOKEN) {
      headers.set('x-daytona-preview-token', env.DAYTONA_PREVIEW_TOKEN);
    }
    const response = await timeoutFetch(new URL('/ready', origin).toString(), {
      method: 'GET', headers
    }, 5000);
    if (!response.ok) return false;
    const body = await response.json();
    return ['ready', 'degraded'].includes(body.status);
  } catch {
    return false;
  }
}

async function alertSwitch(env, from, to) {
  if (!env.ALERT_WEBHOOK_URL) return;
  try {
    const state = await readState();
    const lastAlertAt = Date.parse(state.lastAlertAt || '');
    if (Number.isFinite(lastAlertAt) && Date.now() - lastAlertAt < 5 * 60 * 1000) return;
    const at = new Date().toISOString();
    const response = await timeoutFetch(env.ALERT_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: `VERALO API failover: ${from} -> ${to}`,
        content: `VERALO API failover: ${from} -> ${to}`,
        from,
        to,
        at
      })
    }, 4000);
    if (response.ok) {
      state.lastAlertAt = at;
      await saveState(state);
    }
  } catch {
    // Alerts must never take down the API path.
  }
}

async function selectOrigin(env, state) {
  const now = Date.now();
  const shouldProbePrimary = !state.lastPrimaryProbeAt ||
    now - Number(state.lastPrimaryProbeAt) >= HEALTH_TTL_SECONDS * 1000;
  if (!shouldProbePrimary && state.primaryHealthy) {
    return state.active === 'backup' && Number(state.primaryGoodProbes || 0) < 3
      ? (await probe(env.BACKUP_ORIGIN, env, 'backup') ? 'backup' : null)
      : 'primary';
  }
  if (!shouldProbePrimary && !state.primaryHealthy) {
    return await probe(env.BACKUP_ORIGIN, env, 'backup') ? 'backup' : null;
  }
  const primaryHealthy = await probe(env.PRIMARY_ORIGIN, env, 'primary');
  state.lastPrimaryProbeAt = now;
  if (primaryHealthy) {
    state.primaryGoodProbes = Number(state.primaryGoodProbes || 0) + 1;
    state.primaryHealthy = true;
    if (state.active === 'backup' && state.primaryGoodProbes < 3) {
      const backupHealthy = await probe(env.BACKUP_ORIGIN, env, 'backup');
      return backupHealthy ? 'backup' : 'primary';
    }
    if (state.active === 'backup' && state.primaryGoodProbes >= 3) {
      const previous = state.active;
      state.active = 'primary';
      state.lastSwitchAt = new Date().toISOString();
      await alertSwitch(env, previous, 'primary');
    }
    return 'primary';
  }

  state.primaryHealthy = false;
  state.primaryGoodProbes = 0;
  const backupHealthy = await probe(env.BACKUP_ORIGIN, env, 'backup');
  if (!backupHealthy) return null;
  if (state.active !== 'backup') {
    const previous = state.active;
    state.active = 'backup';
    state.lastSwitchAt = new Date().toISOString();
    await alertSwitch(env, previous, 'backup');
  }
  return 'backup';
}

async function replayableBody(request) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return null;
  const length = Number(request.headers.get('Content-Length'));
  if (!Number.isFinite(length) || length < 0 || length > MAX_REPLAY_BYTES) return null;
  const body = await request.clone().arrayBuffer();
  if (body.byteLength > MAX_REPLAY_BYTES) return null;
  return body;
}

async function sendTo(request, env, originName, body) {
  const origin = originName === 'primary' ? env.PRIMARY_ORIGIN : env.BACKUP_ORIGIN;
  const url = originUrl(origin, request.url);
  const headers = originHeaders(request, env, originName);
  return timeoutFetch(url, {
    method: request.method,
    headers,
    body: ['GET', 'HEAD'].includes(request.method) ? undefined : body ?? request.body,
    redirect: 'manual'
  }, Number(env.ORIGIN_TIMEOUT_MS || 12000));
}

async function handleFetch(request, env) {
  const state = await readState();
  const preferred = await selectOrigin(env, state);
  await saveState(state);
  if (!preferred) {
    return new Response(JSON.stringify({
      error: 'Both API backends are currently unavailable.',
      code: 'BACKENDS_UNAVAILABLE'
    }), {
      status: 503,
      headers: { 'Content-Type': 'application/json', 'Retry-After': '15' }
    });
  }

  const other = preferred === 'primary' ? 'backup' : 'primary';
  const contentLength = Number(request.headers.get('Content-Length'));
  const body = await replayableBody(request).catch(() => null);
  const bodyTooLarge = !['GET', 'HEAD', 'OPTIONS'].includes(request.method) &&
    (!Number.isFinite(contentLength) || contentLength > MAX_REPLAY_BYTES || body === null);
  let response;
  let networkError = false;
  let timedOut = false;

  try {
    response = await sendTo(request, env, preferred, bodyTooLarge ? null : body);
  } catch (error) {
    networkError = true;
    timedOut = error?.name === 'AbortError';
  }

  const canRetry = !bodyTooLarge && shouldRetry(
    request.method,
    response?.status,
    networkError,
    Boolean(request.headers.get('Idempotency-Key')),
    timedOut
  );

  if (canRetry) {
    try {
      const retryBody = body;
      response = await sendTo(request, env, other, retryBody);
      if (response.ok || response.status < 500) {
        const previous = state.active;
        state.active = other;
        if (other === 'backup') {
          state.primaryHealthy = false;
          state.primaryGoodProbes = 0;
          state.lastPrimaryProbeAt = 0;
        }
        state.lastSwitchAt = new Date().toISOString();
        await saveState(state);
        if (previous !== other) await alertSwitch(env, previous, other);
      }
    } catch {
      response = null;
    }
  }

  if (!response) {
    return new Response(JSON.stringify({
      error: 'The selected API backend did not respond.',
      code: 'ORIGIN_UNAVAILABLE'
    }), {
      status: 503,
      headers: { 'Content-Type': 'application/json', 'Retry-After': '10' }
    });
  }

  const headers = new Headers(response.headers);
  headers.set('X-Served-By', response.headers.get('X-Instance-Id') || preferred);
  headers.delete('Set-Cookie2');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

async function heartbeat(env) {
  const backupHealthy = await probe(env.BACKUP_ORIGIN, env, 'backup');
  const state = await readState();
  state.backupHealthy = backupHealthy;
  state.backupCheckedAt = new Date().toISOString();
  await saveState(state);
  if (backupHealthy) return;
  if (String(env.BACKUP_MODE || 'warm') !== 'cold') {
    await alertSwitch(env, 'backup', 'backup-unhealthy');
    return;
  }
  if (!env.DAYTONA_START_URL || !env.DAYTONA_API_KEY) {
    await alertSwitch(env, 'backup', 'cold-start-not-configured');
    return;
  }
  try {
    const response = await timeoutFetch(env.DAYTONA_START_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.DAYTONA_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ sandbox_id: env.DAYTONA_SANDBOX_ID })
    }, 10000);
    if (!response.ok) throw new Error(`Daytona start request failed: HTTP ${response.status}`);
  } catch {
    await alertSwitch(env, 'backup', 'cold-start-failed');
  }
}

if (typeof module !== 'undefined') {
  module.exports = { shouldRetry, originUrl, handleFetch, heartbeat, MAX_REPLAY_BYTES };
}
