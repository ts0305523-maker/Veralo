document.addEventListener('DOMContentLoaded', async () => {
  if (!PZX.getToken()) return location.replace('login.html');
  try {
    const m = await PZX.api('/api/auth/me');
    document.getElementById('info').textContent = `Plan: ${m.user.plan} · Status: ${m.user.subscription_status || '—'}`;
    const trial=document.getElementById('trialStatus');if(m.user.subscription_status==='trialing'){trial.textContent=`Trial ends: ${m.user.trial_ends_at?new Date(m.user.trial_ends_at).toLocaleString():'date unavailable'}`;document.getElementById('extendTrial').hidden=Boolean(m.user.trial_extension_used)||!m.user.phone_verified_at;}else{trial.textContent='No active trial.';document.getElementById('trialFeedback').hidden=!(m.user.trial_ends_at&&new Date(m.user.trial_ends_at)<=new Date());}
    const [usage,connectorUsage]=await Promise.all([PZX.api('/api/billing/usage'),PZX.api('/api/connectors/providers')]);const host=document.getElementById('usageMeters');if(host){host.replaceChildren();for(const key of ['documents','ai_messages','created_invoices','storage_bytes']){const used=Number(usage.usage[key]||0),limit=usage.limits[`${key}_per_month`]??usage.limits[key];const p=document.createElement('p');p.textContent=`${key.replaceAll('_',' ')}: ${used} / ${limit==null?'Not metered':limit<0?'Custom':limit}`;host.append(p);}const cp=document.createElement('p');cp.textContent=`Connections used: ${connectorUsage.connections_used} of ${connectorUsage.connection_limit==='custom'?'custom':connectorUsage.connection_limit}`;host.append(cp);}
  } catch { return PZX.logout(); }
  document.getElementById('extendTrial').onclick=async()=>{try{const r=await PZX.api('/api/auth/trial/extend',{method:'POST',body:'{}'});PZX.message('trialMsg',`Trial extended until ${new Date(r.trial_ends_at).toLocaleString()}`);document.getElementById('extendTrial').hidden=true;}catch(e){PZX.message('trialMsg',e.message,true);}};
  document.getElementById('sendFeedback').onclick=async()=>{try{const rating=Number(document.getElementById('rating').value);if(!rating)throw new Error('Choose a rating.');await PZX.api('/api/auth/trial/feedback',{method:'POST',body:JSON.stringify({rating,comment:document.getElementById('feedback').value})});PZX.message('trialMsg','Feedback saved.');document.getElementById('trialFeedback').hidden=true;}catch(e){PZX.message('trialMsg',e.message,true);}};
  document.getElementById('portal').onclick = async () => {
    try {
      const r = await PZX.api('/api/billing/portal', { method: 'POST', body: '{}' });
      if (r.url) location.href = r.url;
    } catch (e) { PZX.message('msg', e.message, true); }
  };
});
