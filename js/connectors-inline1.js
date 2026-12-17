document.addEventListener('DOMContentLoaded', async () => {
  if (!PZX.getToken()) return location.replace('login.html');

  const registry = document.getElementById('registry');
  const connections = document.getElementById('connections');
  const exportSelect = document.getElementById('exportProvider');

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  async function load() {
    try {
      const [providerData, connectionData] = await Promise.all([
        PZX.api('/api/connectors/providers'),
        PZX.api('/api/connectors')
      ]);

      registry.replaceChildren();
      const usage = element('p',
        `Connections used: ${providerData.connections_used} of ${
          providerData.connection_limit === 'custom' ? 'custom' : providerData.connection_limit
        }`);
      usage.className = 'muted';
      registry.append(usage);

      for (const provider of providerData.providers || []) {
        const card = element('article', undefined, 'card');
        const heading = element('h3', provider.label);
        const status = element('p', `Status: ${provider.status}`);
        const plan = element('p', provider.allowed
          ? 'Included in your current plan.'
          : `Available on ${provider.required_plan || 'a custom plan'}.`, 'muted');
        card.append(heading, status, plan);

        if (provider.website_url) {
          const link = element('a', 'Provider website');
          link.href = provider.website_url;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          card.append(link);
        }

        if (provider.allowed) {
          const button = element('button', 'Connect / register', 'btn secondary');
          button.type = 'button';
          button.addEventListener('click', async () => {
            try {
              const result = await PZX.api('/api/connectors/connect', {
                method: 'POST',
                body: JSON.stringify({ provider: provider.provider })
              });
              if (result.authorize_url) location.href = result.authorize_url;
              else alert(result.message || 'The integration is not operational yet.');
            } catch (error) {
              alert(error.message);
            }
          });
          card.append(button);
        } else {
          card.classList.add('muted');
          const upgrade = element('a', 'Upgrade plan');
          upgrade.href = 'pricing.html';
          card.append(upgrade);
        }
        registry.append(card);
      }

      connections.replaceChildren();
      if ((connectionData.connections || []).length) {
        for (const connection of connectionData.connections) {
          const card = element('article', undefined, 'card');
          card.append(element('strong', `${connection.provider} · ${
            connection.status === 'paused_not_in_plan'
              ? connection.meta?.paused_reason === 'connection_limit'
                ? 'Paused · plan connection limit reached'
                : 'Paused · not included in your plan'
              : connection.status
          }`));
          if (connection.last_error) card.append(element('p', connection.last_error, 'muted'));
          connections.append(card);
        }
      } else {
        connections.textContent = 'No connections yet.';
      }
    } catch (error) {
      registry.textContent = error.message;
    }
  }

  document.getElementById('exportBtn').addEventListener('click', async () => {
    const ids = document.getElementById('docIds').value.split(',').map((x) => x.trim()).filter(Boolean);
    const message = document.getElementById('exportMsg');
    if (!ids.length) {
      message.textContent = 'Enter document IDs.';
      return;
    }
    try {
      const provider = exportSelect.value;
      const blob = await PZX.apiBlob(`/api/delivery/export/${encodeURIComponent(provider)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ document_ids: ids })
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `veralo-${provider}-export.csv`;
      anchor.click();
      URL.revokeObjectURL(url);
      message.textContent = 'Download started.';
    } catch (error) {
      message.textContent = error.message;
    }
  });

  await load();
});
