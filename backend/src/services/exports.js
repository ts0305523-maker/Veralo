/**
 * Accounting export formats — STEP 1 of QBO/Xero (spec 19.1).
 * No provider approval required. Verify import templates against current official help pages before production launch.
 */
function escapeCsv(v) {
  if (v == null) return '';
  const s = String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function rowsToCsv(headers, rows) {
  const lines = [headers.map(escapeCsv).join(',')];
  for (const row of rows) lines.push(headers.map((h) => escapeCsv(row[h])).join(','));
  return lines.join('\n');
}

/** QuickBooks Online invoice/bill import-style CSV (simplified; owner verifies current template). */
function toQuickBooksCsv(docs) {
  const headers = [
    'InvoiceNo', 'Customer', 'InvoiceDate', 'DueDate', 'Item(Product/Service)',
    'ItemDescription', 'ItemQuantity', 'ItemRate', 'ItemAmount', 'TaxCode',
    'Currency', 'Memo'
  ];
  const rows = [];
  for (const d of docs) {
    const data = d.extracted_data || d.totals || {};
    const lines = Array.isArray(d.lines) ? d.lines : (data.lines || [{ description: data.description || 'Line', quantity: 1, unit_price: data.total || data.amount || 0 }]);
    for (const line of lines) {
      rows.push({
        InvoiceNo: d.invoice_number || data.invoice_number || d.id,
        Customer: (d.buyer && (d.buyer.name || d.buyer.legal_name)) || data.buyer_name || data.supplier_name || '',
        InvoiceDate: d.issue_date || data.invoice_date || '',
        DueDate: d.due_date || data.due_date || '',
        'Item(Product/Service)': line.description || 'Services',
        ItemDescription: line.description || '',
        ItemQuantity: line.quantity ?? 1,
        ItemRate: line.unit_price ?? 0,
        ItemAmount: (Number(line.quantity) || 1) * (Number(line.unit_price) || 0),
        TaxCode: line.tax_category || line.tax_rate || '',
        Currency: d.currency || data.currency || 'USD',
        Memo: d.notes || data.notes || 'Exported from VERALO'
      });
    }
  }
  return rowsToCsv(headers, rows);
}

/** Xero invoice import-style CSV (simplified; owner verifies current template). */
function toXeroCsv(docs) {
  const headers = [
    '*ContactName', 'EmailAddress', '*InvoiceNumber', '*InvoiceDate', '*DueDate',
    'Description', '*Quantity', '*UnitAmount', '*AccountCode', '*TaxType', 'Currency'
  ];
  const rows = [];
  for (const d of docs) {
    const data = d.extracted_data || {};
    const lines = Array.isArray(d.lines) ? d.lines : (data.lines || [{ description: 'Line', quantity: 1, unit_price: data.total || 0 }]);
    for (const line of lines) {
      rows.push({
        '*ContactName': (d.buyer && (d.buyer.name || d.buyer.legal_name)) || data.buyer_name || data.supplier_name || 'Unknown',
        EmailAddress: (d.buyer && d.buyer.email) || data.buyer_email || '',
        '*InvoiceNumber': d.invoice_number || data.invoice_number || d.id,
        '*InvoiceDate': d.issue_date || data.invoice_date || '',
        '*DueDate': d.due_date || data.due_date || '',
        Description: line.description || '',
        '*Quantity': line.quantity ?? 1,
        '*UnitAmount': line.unit_price ?? 0,
        '*AccountCode': line.account_code || '200',
        '*TaxType': line.tax_category || 'NONE',
        Currency: d.currency || data.currency || 'USD'
      });
    }
  }
  return rowsToCsv(headers, rows);
}

/** Generic CSV for Fakturownia / wFirma / inFakt / iFirma style imports. */
function toGenericAccountingCsv(docs) {
  const headers = [
    'invoice_number', 'issue_date', 'due_date', 'seller_name', 'seller_tax_id',
    'buyer_name', 'buyer_tax_id', 'currency', 'net', 'tax', 'gross', 'description', 'country_code'
  ];
  const rows = docs.map((d) => {
    const data = d.extracted_data || d.totals || {};
    const totals = d.totals || data;
    return {
      invoice_number: d.invoice_number || data.invoice_number || '',
      issue_date: d.issue_date || data.invoice_date || '',
      due_date: d.due_date || data.due_date || '',
      seller_name: (d.seller && d.seller.name) || data.supplier_name || '',
      seller_tax_id: (d.seller && d.seller.tax_id) || data.supplier_tax_id || '',
      buyer_name: (d.buyer && d.buyer.name) || data.buyer_name || '',
      buyer_tax_id: (d.buyer && d.buyer.tax_id) || data.buyer_tax_id || '',
      currency: d.currency || data.currency || '',
      net: totals.subtotal ?? data.net ?? '',
      tax: totals.tax_total ?? data.tax ?? '',
      gross: totals.total ?? data.total ?? data.amount ?? '',
      description: data.description || '',
      country_code: d.country_code || ''
    };
  });
  return rowsToCsv(headers, rows);
}

function exportForProvider(provider, docs) {
  switch (String(provider).toLowerCase()) {
    case 'quickbooks':
    case 'qbo':
      return { filename: 'veralo-quickbooks-export.csv', contentType: 'text/csv; charset=utf-8', body: toQuickBooksCsv(docs) };
    case 'xero':
      return { filename: 'veralo-xero-export.csv', contentType: 'text/csv; charset=utf-8', body: toXeroCsv(docs) };
    case 'fakturownia':
    case 'wfirma':
    case 'infakt':
    case 'ifirma':
    case 'generic_api':
    default:
      return { filename: `veralo-${provider || 'generic'}-export.csv`, contentType: 'text/csv; charset=utf-8', body: toGenericAccountingCsv(docs) };
  }
}

module.exports = {
  toQuickBooksCsv,
  toXeroCsv,
  toGenericAccountingCsv,
  exportForProvider
};
