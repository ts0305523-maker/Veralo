const { getKey, markFailure, markSuccess } = require('./keys');
const { pool } = require('../db');
const { sendMail, emailStatus } = require('./email');

const DEFAULT_MODELS = {
  google: 'gemini-2.0-flash',
  groq: 'llama-3.3-70b-versatile',
  openrouter: 'openai/gpt-4o-mini',
  mistral: 'mistral-small-latest',
  cloudflare: '@cf/meta/llama-3.1-8b-instruct',
  openai: 'gpt-4o-mini'
};

const PROVIDER_ORDER = ['groq', 'google', 'mistral', 'openrouter', 'openai', 'cloudflare'];

async function invoke(provider, key, model, messages, maxTokens) {
  let url, headers = { 'Content-Type': 'application/json' }, body;
  if (provider === 'google') {
    url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
    body = {
      contents: messages.filter(m => m.role !== 'system').map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }]
      })),
      generationConfig: { maxOutputTokens: maxTokens }
    };
  } else if (provider === 'cloudflare') {
    if (!process.env.CLOUDFLARE_ACCOUNT_ID) throw Object.assign(new Error('CLOUDFLARE_ACCOUNT_ID missing'), { status: 500 });
    url = `https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/ai/run/${encodeURIComponent(model)}`;
    headers.Authorization = `Bearer ${key}`;
    body = { messages, max_tokens: maxTokens };
  } else {
    url = {
      groq: 'https://api.groq.com/openai/v1/chat/completions',
      openrouter: 'https://openrouter.ai/api/v1/chat/completions',
      mistral: 'https://api.mistral.ai/v1/chat/completions',
      openai: 'https://api.openai.com/v1/chat/completions'
    }[provider];
    headers.Authorization = `Bearer ${key}`;
    if (provider === 'openrouter') {
      headers['HTTP-Referer'] = process.env.FRONTEND_ORIGIN || 'https://project-zero-x.example';
      headers['X-Title'] = process.env.BRAND_NAME || 'VERALO';
    }
    body = { model, messages, max_tokens: maxTokens, temperature: 0.5 };
  }
  const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(90000) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(d?.error?.message || d?.errors?.[0]?.message || `Provider HTTP ${r.status}`);
    e.status = r.status;
    throw e;
  }
  if (provider === 'google') return d?.candidates?.[0]?.content?.parts?.map(x => x.text || '').join('') || '';
  if (provider === 'cloudflare') return d?.result?.response || d?.result?.output_text || '';
  return d?.choices?.[0]?.message?.content || '';
}

async function runAI({ user, provider, model, messages, maxTokens = 2048, allowFallback = true, task = 'chat' }) {
  const preferred = provider || PROVIDER_ORDER[0];
  const order = allowFallback
    ? [preferred, ...PROVIDER_ORDER.filter(p => p !== preferred)]
    : [preferred];

  let lastError = null;
  for (const p of order) {
    const credential = await getKey(p);
    if (!credential) continue;
    const cap=Number(process.env.AI_PROVIDER_MONTHLY_LIMIT||60000);
    const usage=await pool.query('SELECT COUNT(*)::int AS n FROM provider_requests WHERE provider=$1 AND created_at>=date_trunc(\'month\',NOW())',[p]).catch(()=>({rows:[{n:0}]}));
    const used=Number(usage.rows[0]?.n||0);
    for(const threshold of [60,80,95]) if(used/cap*100>=threshold){const alert=await pool.query('INSERT INTO ai_capacity_alerts(provider,period_ym,threshold) VALUES($1,to_char(NOW(),\'YYYY-MM\'),$2) ON CONFLICT DO NOTHING RETURNING id',[p,threshold]).catch(()=>({rowCount:0}));if(alert.rowCount){await pool.query(`INSERT INTO audit_events(action,entity_type,entity_id,evidence) VALUES('ai_capacity_threshold','provider',$1,$2)`,[p,JSON.stringify({threshold,used,cap})]).catch(()=>{});if(emailStatus().configured){const owners=await pool.query("SELECT email FROM users WHERE role='owner' AND email_verified=TRUE").catch(()=>({rows:[]}));for(const owner of owners.rows)await sendMail({to:owner.email,subject:`VERALO AI capacity alert: ${p} at ${threshold}%`,text:`Provider ${p} has used ${used} of ${cap} monthly requests (${threshold}%).`}).catch(()=>{});}}}
    if(used/cap>=0.95&&['free','trial'].includes(user.plan)) continue;
    const m = (p === preferred && model) ? model : DEFAULT_MODELS[p];
    try {
      const output = await invoke(p, credential.key, m, messages, maxTokens);
      await markSuccess(p, credential.slot).catch(() => {});
      await pool.query('INSERT INTO provider_requests(provider,key_slot,task,plan,user_id,success) VALUES($1,$2,$3,$4,$5,TRUE)',[p,credential.slot,task,user.plan,user.id]).catch(()=>{});
      await pool.query(
        `INSERT INTO usage_events(user_id, provider, model, task, success) VALUES($1,$2,$3,$4,TRUE)`,
        [user.id, p, m, 'chat']
      ).catch(() => {});
      return { output, provider: p, model: m };
    } catch (e) {
      lastError = e;
      await pool.query('INSERT INTO provider_requests(provider,key_slot,task,plan,user_id,success) VALUES($1,$2,$3,$4,$5,FALSE)',[p,credential.slot,task,user.plan,user.id]).catch(()=>{});
      await markFailure(p, credential.slot).catch(() => {});
      await pool.query(
        `INSERT INTO usage_events(user_id, provider, model, task, success, error_code) VALUES($1,$2,$3,$4,FALSE,$5)`,
        [user.id, p, m, 'chat', String(e.status || 'error').slice(0, 50)]
      ).catch(() => {});
    }
  }
  throw lastError || new Error('No AI provider keys configured or all providers failed');
}

module.exports = { runAI, DEFAULT_MODELS, PROVIDER_ORDER };
