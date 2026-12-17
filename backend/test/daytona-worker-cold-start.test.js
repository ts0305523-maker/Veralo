'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { heartbeat } = require('../../infra/failover-proxy/worker');

test('cold standby heartbeat calls the configured Daytona start endpoint', async () => {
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
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).includes('/ready')) {
      return new Response(JSON.stringify({ status: 'down' }), { status: 503 });
    }
    return new Response('started', { status: 200 });
  };
  try {
    await heartbeat({
      BACKUP_ORIGIN: 'https://backup.example.test',
      BACKUP_MODE: 'cold',
      DAYTONA_START_URL: 'https://daytona.example.test/start',
      DAYTONA_API_KEY: 'test-secret',
      DAYTONA_SANDBOX_ID: 'sandbox-test'
    });
    const startCall = calls.find((call) => call.url.includes('/start'));
    assert.ok(startCall);
    assert.equal(startCall.options.method, 'POST');
    assert.equal(startCall.options.headers.Authorization, 'Bearer test-secret');
    assert.deepEqual(JSON.parse(startCall.options.body), { sandbox_id: 'sandbox-test' });
  } finally {
    global.fetch = originalFetch;
    delete global.caches;
  }
});
