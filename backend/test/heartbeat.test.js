'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { heartbeat } = require('../../infra/failover-proxy/worker');

function installCache() {
  const values = new Map();
  global.caches = {
    default: {
      async match(request) {
        const value = values.get(request.url || String(request));
        return value ? value.clone() : undefined;
      },
      async put(request, response) {
        values.set(request.url || String(request), response.clone());
      }
    }
  };
  return values;
}

test('heartbeat records a healthy backup in edge state', async () => {
  const values = installCache();
  const originalFetch = global.fetch;
  global.fetch = async () => new Response(JSON.stringify({ status: 'ready' }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
  try {
    await heartbeat({ BACKUP_ORIGIN: 'https://backup.example.test', BACKUP_MODE: 'warm' });
    const saved = [...values.values()][0];
    const state = await saved.json();
    assert.equal(state.backupHealthy, true);
    assert.ok(state.backupCheckedAt);
  } finally {
    global.fetch = originalFetch;
    delete global.caches;
  }
});
