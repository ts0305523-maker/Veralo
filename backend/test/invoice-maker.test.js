const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { computeTotals } = require('../src/services/invoice-maker');

describe('invoice-maker computeTotals', () => {
  it('sums lines and tax', () => {
    const t = computeTotals(
      [
        { quantity: 2, unit_price: 10, tax_rate: 20 },
        { quantity: 1, unit_price: 5, tax_rate: 20 }
      ],
      'EUR'
    );
    assert.equal(t.subtotal, 25);
    assert.equal(t.tax_total, 5);
    assert.equal(t.total, 30);
  });

  it('handles zero-decimal currency rounding', () => {
    const t = computeTotals([{ quantity: 1, unit_price: 100.4, tax_rate: 0 }], 'JPY');
    assert.equal(t.total, 100);
  });

  it('handles empty lines', () => {
    const t = computeTotals([], 'USD');
    assert.equal(t.total, 0);
  });
});
