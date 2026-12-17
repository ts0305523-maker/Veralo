document.addEventListener('DOMContentLoaded', async () => {
  if (!PZX.getToken()) return location.replace('login.html');
  try {
    const m = await PZX.api('/api/auth/me');
    const countries=await PZX.api('/api/packs');const country=document.getElementById('country');for(const p of countries.packs||[]){const o=document.createElement('option');o.value=p.code;o.textContent=`${p.name} (${p.code})`;country.append(o);}country.value=m.user.country_code || '';document.getElementById('phone').value='';
    document.getElementById('lang').value = m.user.language || 'en';
    document.getElementById('mfaDisablePanel').hidden = !m.user.mfa_enabled;
    document.getElementById('mfaStart').hidden = Boolean(m.user.mfa_enabled);
  } catch { return PZX.logout(); }

  document.getElementById('save').onclick = async () => {
    try {
      await PZX.api('/api/auth/settings', {
        method: 'PATCH',
        body: JSON.stringify({ country_code: document.getElementById('country').value, language: document.getElementById('lang').value })
      });
      localStorage.setItem('pzx_country', document.getElementById('country').value);
      PZX.message('msg', 'Saved');
    } catch (e) { PZX.message('msg', e.message, true); }
  };

  document.getElementById('portal').onclick = async () => {
    try {
      const r = await PZX.api('/api/billing/portal', { method: 'POST', body: '{}' });
      if (r.url) location.href = r.url;
    } catch (e) { alert(e.message); }
  };

  document.getElementById('phoneSend').onclick=async()=>{try{const r=await PZX.api('/api/auth/phone/send',{method:'POST',body:JSON.stringify({phone:document.getElementById('phone').value})});PZX.message('phoneMsg',`Code sent. Expires in ${r.expires_in_seconds/60} minutes.`);}catch(e){PZX.message('phoneMsg',e.message,true);}};
  document.getElementById('phoneVerify').onclick=async()=>{try{const r=await PZX.api('/api/auth/phone/verify',{method:'POST',body:JSON.stringify({code:document.getElementById('phoneCode').value})});PZX.message('phoneMsg',r.note||'Phone verified.');}catch(e){PZX.message('phoneMsg',e.message,true);}};

  document.getElementById('mfaStart').onclick = async () => {
    try {
      const r = await PZX.api('/api/auth/mfa/setup', { method: 'POST', body: '{}' });
      document.getElementById('mfaQr').src = r.qr_data_url;
      document.getElementById('mfaSetup').hidden = false;
      PZX.message('mfaMsg', 'Scan the QR code, then enter the current code from your authenticator app.');
    } catch (e) { PZX.message('mfaMsg', e.message, true); }
  };
  document.getElementById('mfaEnable').onclick = async () => {
    try {
      const r = await PZX.api('/api/auth/mfa/enable', { method: 'POST', body: JSON.stringify({ code: document.getElementById('mfaCode').value.trim() }) });
      const box = document.getElementById('backupCodes'); box.hidden = false;
      box.textContent = `Save these backup codes now. They will not be shown again: ${r.backup_codes.join(' · ')}`;
      document.getElementById('mfaSetup').hidden = true;
      PZX.message('mfaMsg', 'Two-factor authentication enabled.');
    } catch (e) { PZX.message('mfaMsg', e.message, true); }
  };

  document.getElementById('mfaDisable').onclick = async () => {
    try { await PZX.api('/api/auth/mfa/disable',{method:'POST',body:JSON.stringify({code:document.getElementById('mfaDisableCode').value.trim()})}); document.getElementById('mfaDisablePanel').hidden=true; document.getElementById('mfaStart').hidden=false; PZX.message('mfaMsg','Two-factor authentication disabled.'); } catch(e) { PZX.message('mfaMsg',e.message,true); }
  };

  async function loadSessions() {
    const host = document.getElementById('sessions'); host.replaceChildren();
    try {
      const r = await PZX.api('/api/auth/sessions');
      for (const session of r.sessions || []) {
        const row = document.createElement('div'); row.className = 'notice';
        const info = document.createElement('span');
        info.textContent = `${session.user_agent || 'Unknown device'} · last active ${new Date(session.last_seen_at).toLocaleString()}${session.current ? ' · THIS SESSION' : ''}`;
        const revoke = document.createElement('button'); revoke.className = 'btn secondary'; revoke.textContent = 'Revoke';
        revoke.addEventListener('click', async () => {
          try {
            await PZX.api(`/api/auth/sessions/${encodeURIComponent(session.token_id)}`, { method: 'DELETE' });
            if (session.current) return PZX.logout();
            await loadSessions();
          } catch (e) { PZX.message('privacyMsg', e.message, true); }
        });
        row.append(info, revoke); host.append(row);
      }
      if (!(r.sessions || []).length) host.textContent = 'No active sessions.';
    } catch (e) { host.textContent = e.message; }
  }
  document.getElementById('refreshSessions').onclick = loadSessions;
  await loadSessions();

  document.getElementById('deleteAccount').onclick = async () => {
    const confirmation=document.getElementById('deleteConfirm').value;
    const password=document.getElementById('deletePassword').value;
    if(confirmation!=='DELETE MY ACCOUNT'){PZX.message('deleteMsg','Type the exact confirmation text.',true);return;}
    if(!window.confirm('This action cannot be undone. Delete this account and its database-linked records?'))return;
    try { await PZX.api('/api/privacy/account',{method:'DELETE',body:JSON.stringify({confirmation,password})}); localStorage.removeItem('pzx_session_token'); location.href='index.html'; }
    catch(e){PZX.message('deleteMsg',e.message,true);}
  };

  document.getElementById('exportData').onclick = async () => {
    try {
      const data = await PZX.api('/api/privacy/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob); const a = document.createElement('a');
      a.href = url; a.download = 'project-zero-data-export.json'; a.click(); URL.revokeObjectURL(url);
      PZX.message('privacyMsg', 'Export prepared.');
    } catch (e) { PZX.message('privacyMsg', e.message, true); }
  };
});
