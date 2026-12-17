'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { shouldRetry, originUrl, MAX_REPLAY_BYTES } = require('../../infra/failover-proxy/worker.js');

test('safe methods retry on network errors and platform 503s', () => {
  assert.equal(shouldRetry('GET', undefined, true, false, true), true);
  assert.equal(shouldRetry('HEAD', 503, false, false, false), true);
  assert.equal(shouldRetry('OPTIONS', 500, false, false, false), false);
});

test('unsafe methods do not retry application 500 or 4xx responses', () => {
  assert.equal(shouldRetry('POST', 500, false, true, false), false);
  assert.equal(shouldRetry('POST', 422, false, true, false), false);
  assert.equal(shouldRetry('DELETE', 401, false, false, false), false);
});

test('unsafe methods retry only under specified safe conditions', () => {
  assert.equal(shouldRetry('POST', 503, false, false, false), true);
  assert.equal(shouldRetry('PUT', undefined, true, false, false), true);
  assert.equal(shouldRetry('PATCH', undefined, true, true, true), true);
  assert.equal(shouldRetry('PATCH', undefined, true, false, true), false);
});

test('proxy preserves request path and query when changing origin', () => {
  assert.equal(
    originUrl('https://backup.example.test', 'https://api.example.test/v1/invoices?limit=5'),
    'https://backup.example.test/v1/invoices?limit=5'
  );
  assert.equal(MAX_REPLAY_BYTES, 1024 * 1024);
});


test('primary outage routes a request through the healthy backup', async () => {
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
    const target = String(url);
    calls.push(target);
    if (target.startsWith('https://primary.example.test/ready')) {
      return new Response(JSON.stringify({ status: 'down' }), { status: 503 });
    }
    if (target.startsWith('https://backup.example.test/ready')) {
      return new Response(JSON.stringify({ status: 'ready' }), { status: 200 });
    }
    return new Response('from backup', {
      status: 200,
      headers: { 'X-Instance-Id': 'daytona-backup-1' }
    });
  };
  try {
    const { handleFetch } = require('../../infra/failover-proxy/worker');
    const response = await handleFetch(
      new Request('https://api.example.test/v1/status'),
      {
        PRIMARY_ORIGIN: 'https://primary.example.test',
        BACKUP_ORIGIN: 'https://backup.example.test',
        EDGE_SHARED_SECRET: 'test-edge-secret'
      }
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('X-Served-By'), 'daytona-backup-1');
    assert.equal(await response.text(), 'from backup');
    assert.ok(calls.some((url) => url.startsWith('https://backup.example.test/v1/status')));
  } finally {
    global.fetch = originalFetch;
    delete global.caches;
  }
});

test('large request bodies are not replayed to the other origin', async () => {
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
  const apiCalls = [];
  global.fetch = async (url) => {
    const target = String(url);
    if (target.endsWith('/ready')) {
      return new Response(JSON.stringify({ status: 'ready' }), { status: 200 });
    }
    apiCalls.push(target);
    return new Response('origin unavailable', { status: 503 });
  };
  try {
    const { handleFetch } = require('../../infra/failover-proxy/worker');
    const body = 'x'.repeat(MAX_REPLAY_BYTES + 1);
    const response = await handleFetch(
      new Request('https://api.example.test/v1/upload', {
        method: 'POST',
        headers: { 'Content-Length': String(Buffer.byteLength(body)) },
        body
      }),
      {
        PRIMARY_ORIGIN: 'https://primary.example.test',
        BACKUP_ORIGIN: 'https://backup.example.test',
        EDGE_SHARED_SECRET: 'test-edge-secret'
      }
    );
    assert.equal(response.status, 503);
    assert.equal(apiCalls.length, 1);
    assert.ok(apiCalls[0].startsWith('https://primary.example.test/v1/upload'));
  } finally {
    global.fetch = originalFetch;
    delete global.caches;
  }
});
