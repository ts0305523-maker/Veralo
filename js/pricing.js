document.addEventListener('DOMContentLoaded', async () => {
  const grid = document.getElementById('plansGrid');
  const country = document.getElementById('pricingCountry');
  const note = document.getElementById('pricingNote');
  let plans = [];
  let interval = 'month';
  let selectedCountry = '';
  let pGroup = 'A';
  let pCurrency = 'USD';

  const format = (amount, currency) => {
    if (amount == null) return 'Custom';
    try {
      return new Intl.NumberFormat(undefined, {
        style: 'currency',
        currency: currency || 'USD',
        maximumFractionDigits: 2
      }).format(Number(amount) / 100);
    } catch {
      return `${currency || 'USD'} ${(Number(amount) / 100).toFixed(2)}`;
    }
  };

  const limitNames = {
    documents_per_month: 'Documents per month',
    created_invoices_per_month: 'Issued invoices per month',
    ai_messages_per_month: 'AI messages per month',
    workspaces: 'Workspaces',
    seats: 'Seats',
    storage_bytes: 'Storage',
    max_upload_bytes: 'Maximum upload size'
  };

  const providerLabels = {
    quickbooks: 'QuickBooks Online',
    xero: 'Xero',
    fakturownia: 'Fakturownia',
    wfirma: 'wFirma',
    infakt: 'inFakt',
    ifirma: 'iFirma',
    generic_api: 'Generic API adapter'
  };

  function connectorDescription(plan) {
    const providers = (plan.connector_providers || []).map((provider) => providerLabels[provider] || provider);
    const limit = Number(plan.connection_limit ?? 0);
    if (plan.id === 'free') return 'No live accounting connections.';
    if (plan.id === 'solo') return 'File exports only: generic CSV, QuickBooks CSV and Xero CSV.';
    if (plan.id === 'professional') {
      return `1 live connection to one Polish accounting tool (${providers.join(', ')}). Polish-tool CSV exports included.`;
    }
    if (plan.id === 'accountant') {
      return `Polish tools: ${providers.join(', ')}. Up to ${limit} live connections.`;
    }
    if (plan.id === 'accountant_plus') {
      return `All six integrations, including QuickBooks and Xero, plus the generic API adapter. Up to ${limit} live connections.`;
    }
    return 'Connector access and limits are custom.';
  }

  function render() {
    grid.replaceChildren();
    for (const plan of plans) {
      const card = document.createElement('article');
      card.className = 'card';

      const heading = document.createElement('h2');
      heading.textContent = plan.name;
      const price = document.createElement('p');
      price.className = 'stat';

      if (plan.id === 'free') {
        price.textContent = 'Free';
      } else if (plan.id === 'enterprise') {
        price.textContent = 'Custom';
      } else {
        const selected = (plan.prices || []).find((item) =>
          item.interval === interval &&
          item.pricing_group === pGroup &&
          item.currency === pCurrency
        );
        price.textContent = selected
          ? format(selected.amount_cents, selected.currency)
          : 'Regional price not configured';
      }
      card.append(heading, price);

      const period = document.createElement('p');
      period.className = 'muted';
      period.textContent = plan.id === 'free'
        ? 'No payment required'
        : plan.id === 'enterprise'
          ? 'Contact the VERALO team'
          : interval === 'month' ? 'Per month' : 'Per year';
      card.append(period);

      const list = document.createElement('ul');
      for (const [key, value] of Object.entries(plan.limits || {})) {
        if (value == null || key === 'connectors' || (key === 'max_upload_bytes' && Number(value) < 0)) continue;
        const item = document.createElement('li');
        item.textContent = `${limitNames[key] || key}: ${
          key === 'max_upload_bytes'
            ? `${Math.round(Number(value) / 1048576)} MB`
            : key === 'storage_bytes'
              ? `${(Number(value) / 1073741824).toFixed(1)} GB`
              : Number(value) < 0 ? 'Custom' : value
        }`;
        list.append(item);
      }
      card.append(list);

      const connectorNote = document.createElement('p');
      connectorNote.textContent = connectorDescription(plan);
      card.append(connectorNote);

      const button = document.createElement('button');
      button.className = 'btn';
      button.textContent = plan.id === 'free'
        ? 'Start free'
        : plan.id === 'enterprise' ? 'Contact us' : `Choose ${plan.name}`;
      button.disabled = plan.id !== 'free' && plan.id !== 'enterprise' && !selectedCountry;
      button.onclick = async () => {
        if (plan.id === 'free') {
          location.href = 'signup.html';
          return;
        }
        if (plan.id === 'enterprise') {
          location.href = 'contact.html';
          return;
        }
        if (!PZX.getToken()) {
          location.href = 'login.html?next=pricing.html';
          return;
        }
        try {
          const result = await PZX.api('/api/billing/checkout', {
            method: 'POST',
            body: JSON.stringify({
              plan_id: plan.id,
              interval,
              billing_country: selectedCountry
            })
          });
          if (result.url) location.href = result.url;
          else throw new Error('Checkout is not configured.');
        } catch (error) {
          note.textContent = error.message;
        }
      };
      card.append(button);
      grid.append(card);
    }
  }

  try {
    const [planData, packData] = await Promise.all([
      PZX.api('/api/plans'),
      PZX.api('/api/packs')
    ]);
    plans = planData.plans || [];
    for (const pack of packData.packs || []) {
      const option = document.createElement('option');
      option.value = pack.code;
      option.textContent = `${pack.name} (${pack.code})`;
      country.append(option);
    }

    note.textContent = `${planData.notes?.gov_einvoicing || 'Government e-invoicing is not available yet.'} Live sync availability is shown per integration on the Connectors page.`;

    country.onchange = async () => {
      selectedCountry = country.value;
      if (!selectedCountry) {
        pGroup = 'A';
        pCurrency = 'USD';
        note.textContent = 'Select your billing country to display the correct regional price.';
        render();
        return;
      }
      try {
        const result = await PZX.api(`/api/plans/pricing?country_code=${encodeURIComponent(selectedCountry)}`);
        pGroup = result.pricing_group;
        pCurrency = result.currency;
        note.textContent = `Regional price group ${pGroup}. Currency ${pCurrency}. Billing address is collected during checkout. Live sync availability is shown per integration on the Connectors page.`;
      } catch (error) {
        note.textContent = error.message;
      }
      render();
    };

    document.querySelectorAll('[data-interval]').forEach((button) => {
      button.onclick = () => {
        interval = button.dataset.interval;
        render();
      };
    });
    render();
  } catch {
    grid.textContent = 'Pricing data is temporarily unavailable. Prices are not hard-coded; contact the owner for current pricing.';
  }
});
