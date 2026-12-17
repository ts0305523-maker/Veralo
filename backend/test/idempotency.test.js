'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { stable, TARGETS } = require('../src/middleware/idempotency');

test('request body hashing is key-order independent', () => {
  assert.equal(stable({ b: 2, a: 1 }), stable({ a: 1, b: 2 }));
  assert.notEqual(stable({ a: 1 }), stable({ a: 2 }));
});

test('idempotency allow-list covers critical unsafe actions', () => {
  const paths = [
    '/api/invoices/abc/issue',
    '/api/billing/checkout',
    '/api/billing/change-plan',
    '/api/fix-all/proposals/abc/review',
    '/api/p3/bulk-fix/abc/apply',
    '/api/p3/upload-sessions/abc/complete',
    '/api/delivery/email',
    '/api/connectors/connect',
    '/api/organisations/abc/members',
    '/api/admin/billing/refund'
  ];
  for (const path of paths) {
    assert.ok(TARGETS.some((pattern) => pattern.test(path)), `${path} should be protected`);
  }
});
