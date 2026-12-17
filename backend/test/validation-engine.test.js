'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { roundMoney, UNIVERSAL_RULES } = require('../src/services/validation-engine');

describe('validation-engine helpers', () => {
  it('rounds standard currencies to 2 places', () => {
    assert.equal(roundMoney(10.006, 'EUR'), 10.01);
    assert.equal(roundMoney(10.004, 'USD'), 10);
  });

  it('rounds zero-decimal currencies to whole units', () => {
    assert.equal(roundMoney(100.6, 'JPY'), 101);
    assert.equal(roundMoney(99.4, 'KRW'), 99);
  });

  it('exposes universal rules with required ids', () => {
    const ids = UNIVERSAL_RULES.map(r => r.id);
    assert.ok(ids.includes('univ.invoice_number'));
    assert.ok(ids.includes('univ.totals_arithmetic'));
  });
});
