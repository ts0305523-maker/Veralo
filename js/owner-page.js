document.addEventListener('DOMContentLoaded', async () => {
  if (!PZX.getToken()) return location.replace('login.html');
  try {
    const s = await PZX.api('/api/admin/stats');
    const stats=document.getElementById('stats'); stats.replaceChildren();
    for (const [label,value] of [['Users',s.users],['Documents',s.documents],['AI (30d)',s.usage_30d.requests]]) {
      const card=document.createElement('div'); card.className='card';
      const heading=document.createElement('h3'); heading.textContent=label;
      const stat=document.createElement('div'); stat.className='stat'; stat.textContent=String(value);
      card.append(heading,stat); stats.append(card);
    }
    const k = await PZX.api('/api/admin/keys');
    document.getElementById('keys').textContent = JSON.stringify(k.keys, null, 2);
  } catch (e) {
    document.getElementById('stats').textContent = e.message;
  }
  for (const [endpoint, id] of [
    ['/api/admin/ai/capacity', 'aiCapacity'],
    ['/api/admin/queues', 'queueHealth'],
    ['/api/admin/billing/overview', 'billingOverview']
  ]) {
    try {
      const data = await PZX.api(endpoint);
      document.getElementById(id).textContent = JSON.stringify(data, null, 2);
    } catch (error) {
      document.getElementById(id).textContent = error.message;
    }
  }

  try {
    const backendData = await PZX.api('/api/admin/instances');
    const host = document.getElementById('backendStatus');
    host.replaceChildren();
    for (const backend of backendData.instances || []) {
      const card = document.createElement('div');
      card.className = 'notice';
      const title = document.createElement('strong');
      title.textContent = `${backend.name}: ${backend.status || backend.status === '' ? backend.status : 'unknown'}`;
      card.append(title);
      const details = document.createElement('p');
      details.textContent = [
        `Role: ${backend.role || 'not reported'}`,
        `Version: ${backend.version || 'not reported'}`,
        `Schema: ${backend.schema_version || 'not reported'}`,
        `Status: ${backend.status || 'not reported'}`
      ].join(' · ');
      card.append(details);
      if (backend.components) {
        const components = document.createElement('pre');
        components.textContent = JSON.stringify(backend.components, null, 2);
        card.append(components);
      }
      host.append(card);
    }
    if (backendData.versions_differ) {
      const warning = document.createElement('p');
      warning.className = 'notice';
      warning.textContent = 'Warning: primary and backup are running different application versions.';
      host.append(warning);
    }
    const switchInfo = document.createElement('p');
    switchInfo.className = 'muted';
    switchInfo.textContent = 'Last proxy switch: not stored in the application database.';
    host.append(switchInfo);
  } catch (error) {
    document.getElementById('backendStatus').textContent = error.message;
  }
  async function loadUsers() {
    const host = document.getElementById('users'); host.replaceChildren();
    try {
      const [u, a] = await Promise.all([PZX.api('/api/admin/users'), PZX.api('/api/analytics/overview')]);
      const summary = document.getElementById('analyticsSummary'); summary.replaceChildren();
      for (const [label,value] of [['Active users (30d)',a.conversion.active_users],['Paying / trialing',a.conversion.paying_or_trialing],['Visitors (30d)',a.visitors]]) {
        const card=document.createElement('div');card.className='card';const h=document.createElement('h3');h.textContent=label;const v=document.createElement('div');v.className='stat';v.textContent=String(value);card.append(h,v);summary.append(card);
      }
      for (const user of u.users) {
        const row=document.createElement('div');row.className='notice';
        const label=document.createElement('strong');label.textContent=`${user.email} · ${user.plan} · ${user.subscription_status}${user.suspended_at?' · SUSPENDED':''}`;
        const select=document.createElement('select');select.className='input';
        for(const plan of ['free','solo','professional','accountant','accountant_plus','enterprise']){const o=document.createElement('option');o.value=plan;o.textContent=plan;select.append(o);} select.value=user.plan;
        const change=document.createElement('button');change.className='btn secondary';change.textContent='Update plan'; change.disabled=user.role==='owner';
        change.addEventListener('click',async()=>{try{await PZX.api(`/api/admin/users/${user.id}`,{method:'PATCH',body:JSON.stringify({plan:select.value})});await loadUsers();}catch(e){PZX.message('msg',e.message,true);}});
        const suspend=document.createElement('button');suspend.className='btn secondary';suspend.textContent=user.suspended_at?'Unsuspend':'Suspend'; suspend.disabled=user.role==='owner';
        suspend.addEventListener('click',async()=>{try{const suspended=!user.suspended_at;const reason=suspended?(prompt('Reason for suspension (optional)')||'') : '';await PZX.api(`/api/admin/users/${user.id}`,{method:'PATCH',body:JSON.stringify({suspended,reason})});await loadUsers();}catch(e){PZX.message('msg',e.message,true);}});
        row.append(label,select,change,suspend);host.append(row);
      }
    } catch(e) { host.textContent=e.message; }
  }
  await loadUsers();
  async function loadPackVersions() {
    const host=document.getElementById('packVersions');host.replaceChildren();
    try {
      const r=await PZX.api('/api/admin/country-pack-versions');
      for(const v of r.versions){const row=document.createElement('div');row.className='notice';row.textContent=`${v.country_code} · ${v.version} · ${v.status} · ${v.source_url}`;host.append(row);}
      if(!r.versions.length)host.textContent='No draft versions registered.';
    } catch(e){host.textContent=e.message;}
  }
  await loadPackVersions();
  document.getElementById('savePackDraft').onclick=async()=>{
    try {
      const body={country_code:document.getElementById('packCode').value.trim(),version:document.getElementById('packVersion').value.trim(),source_url:document.getElementById('packSource').value.trim()};
      const date=document.getElementById('packEffective').value;if(date)body.effective_from=date;
      const r=await PZX.api('/api/admin/country-pack-versions',{method:'POST',body:JSON.stringify(body)});
      PZX.message('packMsg',r.message);await loadPackVersions();
    } catch(e){PZX.message('packMsg',e.message,true);}
  };

  document.getElementById('saveKey').onclick = async () => {
    try {
      await PZX.api('/api/admin/keys', {
        method: 'POST',
        body: JSON.stringify({
          provider: document.getElementById('provider').value,
          slot: Number(document.getElementById('slot').value),
          key: document.getElementById('key').value
        })
      });
      PZX.message('msg', 'Key saved (encrypted)');
      document.getElementById('key').value = '';
    } catch (e) { PZX.message('msg', e.message, true); }
  };
});
