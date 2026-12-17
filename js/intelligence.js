document.addEventListener('DOMContentLoaded', () => {
  if (!PZX.getToken()) return location.replace('login.html');
  const run = document.getElementById('run');
  const input = document.getElementById('input') || document.getElementById('idea');
  const out = document.getElementById('out');
  const moduleId = document.body.dataset.module;
  if (!run || !input || !out || !moduleId) return;
  run.addEventListener('click', async () => {
    const value = input.value.trim();
    if (value.length < 10) { out.textContent = 'Add at least 10 characters of useful context.'; return; }
    run.disabled = true;
    out.textContent = 'Analyzing…';
    try {
      const result = await PZX.api(`/api/intelligence/${encodeURIComponent(moduleId)}/run`, {
        method: 'POST', body: JSON.stringify({ input: value })
      });
      out.textContent = `${result.name}\nProvider: ${result.provider} · Model: ${result.model}\n\n${result.output}\n\n${result.disclaimer}`;
    } catch (e) { out.textContent = e.message; }
    finally { run.disabled = false; }
  });
});
