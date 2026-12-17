document.addEventListener('DOMContentLoaded', async () => {
  if (!PZX.getToken()) return location.replace('login.html');
  try {
    const m = await PZX.api('/api/auth/me');
    document.getElementById('welcome').textContent = `Signed in as ${m.user.email}`;
    document.getElementById('plan').textContent = (m.user.plan || 'free').toUpperCase();
    document.getElementById('status').textContent = m.user.subscription_status || '';
    document.getElementById('country').textContent = m.user.country_code || '—';
    if (m.user.role === 'owner') document.getElementById('ownerLink').hidden = false;
    const u = await PZX.api('/api/analytics/usage');
    document.getElementById('usage').textContent = `${u.requests} req (${u.successful} ok)`;
  } catch {
    return PZX.logout();
  }

  let defaultWorkspaceId = null;
  try { const ws = await PZX.api('/api/workspaces'); const select=document.getElementById('assistantWorkspace'); select.replaceChildren(); for(const item of (ws.workspaces||[])){const option=document.createElement('option');option.value=item.id;option.textContent=item.name;select.append(option);} defaultWorkspaceId=select.value||null; if(!defaultWorkspaceId) select.innerHTML='<option value="">Create a workspace first</option>'; } catch(e) { document.getElementById('assistantWorkspace').innerHTML='<option value="">Could not load workspaces</option>'; }

  async function loadExceptions() {
    try {
      const [summary, report] = await Promise.all([
        PZX.api('/api/documents/exceptions/summary'),
        PZX.api('/api/reconciliation/exceptions')
      ]);
      const host = document.getElementById('exceptionSummary');
      host.replaceChildren();
      const totals = [
        ['Open critical', report.critical || 0],
        ['Open warnings', (report.alerts || []).filter(x => x.severity === 'warning').length],
        ['Saved invoices', (summary.documents || []).reduce((n, x) => n + x.count, 0)]
      ];
      for (const [label, value] of totals) {
        const card = document.createElement('div');
        card.className = 'card';
        const h = document.createElement('h3');
        h.textContent = label;
        const v = document.createElement('div');
        v.className = 'stat';
        v.textContent = String(value);
        card.append(h, v);
        host.append(card);
      }
      const list = document.getElementById('exceptionList');
      list.replaceChildren();
      for (const alert of (report.alerts || []).slice(0, 10)) {
        const item = document.createElement('div');
        item.className = 'notice';
        const strong = document.createElement('strong');
        strong.textContent = `${String(alert.severity || '').toUpperCase()}: ${alert.title || alert.alert_type}`;
        const p = document.createElement('p');
        p.textContent = alert.message || '';
        const done = document.createElement('button');
        done.className = 'btn secondary';
        done.textContent = 'Resolve';
        done.addEventListener('click', async () => {
          try {
            await PZX.api(`/api/reconciliation/exceptions/${alert.id}/resolve`, {
              method: 'POST',
              body: JSON.stringify({ note: 'Resolved from dashboard' })
            });
            await loadExceptions();
            await loadRecommendations();
          } catch (e) {
            PZX.message('reconciliationStatus', e.message, true);
          }
        });
        item.append(strong, p, done);
        list.append(item);
      }
      if (!(report.alerts || []).length) list.textContent = 'No open exception alerts.';
    } catch (e) {
      PZX.message('reconciliationStatus', e.message, true);
    }
  }

  async function loadRecommendations() {
    const host = document.getElementById('recommendationList');
    if (!host) return;
    try {
      const r = await PZX.api('/api/reconciliation/recommendations');
      host.replaceChildren();
      for (const rec of (r.recommendations || []).slice(0, 8)) {
        const item = document.createElement('div');
        item.className = 'notice';
        const strong = document.createElement('strong');
        strong.textContent = rec.title;
        const p = document.createElement('p');
        p.textContent = rec.description;
        const dismiss = document.createElement('button');
        dismiss.className = 'btn secondary';
        dismiss.textContent = 'Dismiss';
        dismiss.addEventListener('click', async () => {
          try {
            await PZX.api(`/api/reconciliation/recommendations/${rec.id}/dismiss`, {
              method: 'POST',
              body: '{}'
            });
            await loadRecommendations();
          } catch (e) {
            PZX.message('reconciliationStatus', e.message, true);
          }
        });
        item.append(strong, p, dismiss);
        host.append(item);
      }
      if (!(r.recommendations || []).length) host.textContent = 'No active recommendations. Run reconciliation to refresh.';
    } catch (e) {
      host.textContent = e.message;
    }
  }

  await loadExceptions();
  await loadRecommendations();

  document.getElementById('runReconciliation').onclick = async () => {
    const button = document.getElementById('runReconciliation');
    button.disabled = true;
    PZX.message('reconciliationStatus', 'Checking saved invoices…');
    try {
      const result = await PZX.api('/api/reconciliation/run', { method: 'POST', body: '{}' });
      PZX.message(
        'reconciliationStatus',
        `Checked ${result.documents_scanned} invoices. Found ${result.issue_count} items requiring review.`
      );
      await loadExceptions();
      await loadRecommendations();
    } catch (e) {
      PZX.message('reconciliationStatus', e.message, true);
    } finally {
      button.disabled = false;
    }
  };

  const refreshRecBtn = document.getElementById('refreshRecommendations');
  if (refreshRecBtn) {
    refreshRecBtn.onclick = async () => {
      refreshRecBtn.disabled = true;
      try {
        await PZX.api('/api/reconciliation/recommendations/refresh', { method: 'POST', body: '{}' });
        await loadRecommendations();
      } catch (e) {
        PZX.message('reconciliationStatus', e.message, true);
      } finally {
        refreshRecBtn.disabled = false;
      }
    };
  }

  document.getElementById('send').onclick = async () => {
    const p = document.getElementById('prompt').value.trim();
    const workspaceId = document.getElementById('assistantWorkspace').value || defaultWorkspaceId;
    const task = document.getElementById('assistantTask').value;
    if (!p) return;
    if (!workspaceId) { PZX.message('chatlog','Create a workspace before using the workspace AI assistant.',true); return; }
    const log = document.getElementById('chatlog');
    const q = document.createElement('div'); q.className='bubble user'; q.textContent=p; log.append(q);
    const a = document.createElement('div'); a.className='bubble assistant'; a.textContent='Processing…'; log.append(a);
    const b=document.getElementById('send'); b.disabled=true;
    try {
      let endpoint='/api/assistant/chat'; let payload={workspace_id:workspaceId,messages:[{role:'user',content:p}]};
      if(task==='explain'||task==='summarise'||task==='report'){endpoint=`/api/assistant/${task}`;payload={workspace_id:workspaceId,question:p};}
      if(task==='search'){endpoint='/api/assistant/search';payload={workspace_id:workspaceId,query:p};}
      const result=await PZX.api(endpoint,{method:'POST',body:JSON.stringify(payload)});
      a.textContent=result.output||JSON.stringify(result.results||result,null,2);
    } catch(e) { a.textContent=e.message; } finally { b.disabled=false; }
  };
});
