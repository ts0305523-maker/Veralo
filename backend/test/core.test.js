const test = require('node:test');
const assert = require('node:assert/strict');
const { extractFields } = require('../src/services/invoice-fields');
const { encrypt, decrypt, hashToken, randomToken } = require('../src/security/crypto');
const { money, inspectDocument, detectForeignSupplier } = require('../src/services/reconciliation');

test('invoice field parser extracts common invoice labels conservatively', () => {
  const result = extractFields('INVOICE NO: INV-2026/44\nInvoice Date: 2026-11-29\nTotal Due: KES 12,450.00\nSupplier: Acme Ltd\nCurrency: KES\nVAT Amount: 1,890.00');
  assert.equal(result.invoice_number, 'INV-2026/44');
  assert.equal(result.date, '2026-11-29');
  assert.match(result.total, /12,450\.00/);
  assert.equal(result.supplier_name, 'Acme Ltd');
  assert.equal(result.currency, 'KES');
});

test('invoice field parser does not invent missing fields', () => {
  const result = extractFields('Thank you for your business');
  assert.equal(result.invoice_number, null);
  assert.equal(result.date, null);
  assert.equal(result.total, null);
  assert.equal(result.supplier_name, null);
});

test('secret encryption round-trips and rejects tampering', () => {
  process.env.ENCRYPTION_KEY = 'a'.repeat(64);
  const encrypted = encrypt('sensitive-api-key');
  assert.equal(decrypt(encrypted), 'sensitive-api-key');
  const bytes = Buffer.from(encrypted, 'base64');
  bytes[bytes.length - 1] ^= 1;
  assert.throws(() => decrypt(bytes.toString('base64')));
});

test('tokens are random and stored as one-way hashes', () => {
  const a = randomToken(), b = randomToken();
  assert.notEqual(a, b);
  assert.notEqual(hashToken(a), a);
  assert.equal(hashToken(a).length, 64);
});

test('money parser handles common decimal and grouping conventions', () => {
  assert.equal(money('KES 1,234.56'), 1234.56);
  assert.equal(money('1.234,56 EUR'), 1234.56);
  assert.equal(money('1 234,50'), 1234.5);
  assert.equal(money('not a number'), null);
});

test('reconciliation flags missing invoice identity and arithmetic mismatch', () => {
  const result = inspectDocument({ extracted_data: { total: '120.00', net: '100.00', vat_amount: '15.00' } });
  assert(result.issues.some(x => x.code === 'MISSING_INVOICE_NUMBER'));
  assert(result.issues.some(x => x.code === 'MISSING_SUPPLIER'));
  assert(result.issues.some(x => x.code === 'TOTAL_MISMATCH'));
});

test('reconciliation fingerprint normalizes supplier and invoice number', () => {
  const result = inspectDocument({ extracted_data: { supplier_name: ' ACME Ltd ', invoice_number: ' INV-001 ' } });
  assert.equal(result.fingerprint, 'acme ltd|inv-001');
});

test('foreign supplier detection flags non-local currency', () => {
  const flags = detectForeignSupplier(
    { extracted_data: { currency: 'EUR', supplier_name: 'Berlin GmbH' } },
    'KE'
  );
  assert(flags.some(f => f.code === 'FOREIGN_CURRENCY'));
});

test('foreign VAT pattern is treated as advisory hint', () => {
  const flags = detectForeignSupplier(
    { extracted_data: { raw_text: 'VAT ID: DE123456789 Seller: Example GmbH' } },
    'PL'
  );
  assert(flags.some(f => f.code === 'FOREIGN_SUPPLIER_HINT'));
});
