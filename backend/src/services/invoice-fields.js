/**
 * Conservative invoice field extraction from OCR / PDF text.
 * All values are suggestions that require human review.
 */
function extractFields(text) {
  const source = String(text || '');
  const lines = source.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

  function firstMatch(patterns) {
    for (const re of patterns) {
      const m = source.match(re);
      if (m && m[1]) return m[1].trim();
    }
    return null;
  }

  const invoiceNumber = firstMatch([
    /(?:invoice\s*(?:no|number|#)|faktura\s*(?:nr|numer)|inv\.?\s*#?|document\s*no)\s*[:#-]?\s*([A-Z0-9][A-Z0-9\/.-]{1,40})/i,
    /\b(INV[-\/]?\d{2,}[-\/]?\d*)\b/i
  ]);

  const date = firstMatch([
    /(?:date|invoice date|data wystawienia|issue date|dated)\s*[:#-]?\s*(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})/i
  ]);

  const total = firstMatch([
    /(?:total due|grand total|amount due|total amount|total|razem|do zapłaty|kwota brutto)\s*[:#-]?\s*([A-Z]{0,3}\s?[\d][\d\s.,]*)/i
  ]);

  const net = firstMatch([
    /(?:net\s*(?:amount|total)?|subtotal|kwota netto|net value)\s*[:#-]?\s*([A-Z]{0,3}\s?[\d][\d\s.,]*)/i
  ]);

  const vatAmount = firstMatch([
    /(?:vat\s*(?:amount|total)?|tax amount|kwota vat|vat value)\s*[:#-]?\s*([A-Z]{0,3}\s?[\d][\d\s.,]*)/i
  ]);

  const vatRate = firstMatch([
    /(?:vat\s*(?:rate|%)|stawka vat)\s*[:#-]?\s*(\d{1,2}(?:[.,]\d{1,2})?\s*%?)/i
  ]);

  const currency = firstMatch([
    /(?:currency|waluta|ccy)\s*[:#-]?\s*([A-Z]{3})/i,
    /\b(KES|KSH|NGN|PLN|EGP|USD|EUR|GBP|CHF)\b/
  ]);

  const supplier = firstMatch([
    /(?:supplier|seller|vendor|from|sprzedawca|dostawca)\s*[:#-]?\s*([A-Za-z0-9][A-Za-z0-9 .,&'\/-]{2,80})/i
  ]);

  const buyer = firstMatch([
    /(?:buyer|customer|bill\s*to|nabywca|odbiorca)\s*[:#-]?\s*([A-Za-z0-9][A-Za-z0-9 .,&'\/-]{2,80})/i
  ]);

  const taxId = firstMatch([
    /(?:vat\s*(?:id|no|number)|tax\s*(?:id|no|number)|nip|tin|pin)\s*[:#-]?\s*([A-Z0-9][A-Z0-9\s-]{5,30})/i
  ]);

  return {
    invoice_number: invoiceNumber || null,
    date: date || null,
    total: total || null,
    net: net || null,
    vat_amount: vatAmount || null,
    vat_rate: vatRate || null,
    currency: currency || null,
    supplier_name: supplier || null,
    buyer_name: buyer || null,
    tax_id: taxId || null,
    raw_text_lines: lines.slice(0, 250),
    extraction_note: 'OCR suggestions require human review. Verify every field against the source invoice before accounting use.'
  };
}

module.exports = { extractFields };
