'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.INSTANCE_ROLE = 'primary';
process.env.INSTANCE_ID = 'edge-lock-test';
process.env.EDGE_LOCK = 'true';
process.env.EDGE_SHARED_SECRET = 'test-edge-secret';

const { edgeLock } = require('../src/middleware/edge-lock');

function responseMock() {
  return {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

test('edge lock rejects direct-origin requests without the shared secret', () => {
  const req = { path: '/api/private', get: () => undefined };
  const res = responseMock();
  let nextCalled = false;
  edgeLock(req, res, () => { nextCalled = true; });
  assert.equal(res.statusCode, 403);
  assert.equal(nextCalled, false);
});

test('edge lock trusts Cloudflare client IP only after authenticating the edge secret', () => {
  const req = {
    path: '/api/private',
    get(name) {
      if (name === 'X-Edge-Secret') return 'test-edge-secret';
      if (name === 'CF-Connecting-IP') return '203.0.113.10';
      return undefined;
    }
  };
  const res = responseMock();
  let nextCalled = false;
  edgeLock(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(req.ip, '203.0.113.10');
  assert.equal(req.clientIp, '203.0.113.10');
});
