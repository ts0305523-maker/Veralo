const cfg = window.PZX_CONFIG || {};
  // brand logo is image-based; name remains VERALO in config
  document.getElementById('footerBrand').textContent = cfg.BRAND_NAME || 'VERALO';
  document.getElementById('tagline').textContent = cfg.BRAND_TAGLINE || 'Invoices verified for every country.';
  document.getElementById('disclaimer').textContent = cfg.DISCLAIMER || '';
