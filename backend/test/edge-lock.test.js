'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { safeEqual } = require('../src/middleware/edge-lock');

test('edge secret comparison is exact and length-safe', () => {
  assert.equal(safeEqual('same-secret', 'same-secret'), true);
  assert.equal(safeEqual('same-secret', 'different'), false);
  assert.equal(safeEqual('short', 'longer'), false);
  assert.equal(safeEqual('', ''), true);
  assert.equal(safeEqual(null, 'x'), false);
});
