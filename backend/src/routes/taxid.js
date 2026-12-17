const r = require('express').Router();
const { z } = require('zod');
const { requireAuth } = require('../middleware/auth');
const { lookupTaxId } = require('../services/tax-id-lookup');

r.post('/lookup', requireAuth, async (req, res) => {
  const p = z
    .object({
      country_code: z.string().min(2).max(8),
      tax_id: z.string().min(2).max(40)
    })
    .safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'country_code and tax_id required' });

  const result = await lookupTaxId(p.data.country_code, p.data.tax_id);
  res.json({
    ...result,
    disclaimer:
      'A tax-ID lookup is not a legal guarantee. Format checks are separate from live authority lookups.'
  });
});

module.exports = r;
