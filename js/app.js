const BASE = (window.PZX_CONFIG?.API_BASE_URL || '').replace(/\/$/, '');
const KEY = 'pzx_session_token';

const IDEMPOTENT_ACTIONS = [
  /^\/api\/invoices\/[^/]+\/issue(?:\/|$)/,
  /^\/api\/billing\/checkout(?:\/|$)/,
  /^\/api\/billing\/change-plan(?:\/|$)/,
  /^\/api\/fix-all\/proposals\/[^/]+\/review(?:\/|$)/,
  /^\/api\/p3\/bulk-fix\/[^/]+\/apply(?:\/|$)/,
  /^\/api\/p3\/upload-sessions\/[^/]+\/complete(?:\/|$)/,
  /^\/api\/delivery\/email(?:\/|$)/,
  /^\/api\/connectors\/connect(?:\/|$)/,
  /^\/api\/organisations\/[^/]+\/members(?:\/|$)/,
  /^\/api\/admin\/billing\/refund(?:\/|$)/
];
const idempotencyMemory = new Map();

function requestFingerprint(path, method, body) {
  return `${method}:${path}:${typeof body === 'string' ? body : ''}`;
}

function fingerprintHash(value) {
  let first = 2166136261;
  let second = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 16777619) >>> 0;
    second = Math.imul(second ^ (code + index), 2246822519) >>> 0;
  }
  return `${first.toString(16)}${second.toString(16)}`;
}

function idempotencyStorageKey(path, method, body) {
  const fingerprint = requestFingerprint(path, method, body);
  return `pzx_idempotency:${fingerprintHash(fingerprint)}`;
}

function getIdempotencyKey(path, method, body) {
  if (!IDEMPOTENT_ACTIONS.some((pattern) => pattern.test(path))) return null;
  const fingerprint = requestFingerprint(path, method, body);
  const storageKey = idempotencyStorageKey(path, method, body);
  const inMemory = idempotencyMemory.get(storageKey);
  if (inMemory?.fingerprint === fingerprint && inMemory.key) return inMemory.key;
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
    if (saved?.fingerprint === fingerprint && saved.key) return saved.key;
  } catch {}
  const key = crypto.randomUUID();
  idempotencyMemory.set(storageKey, { fingerprint, key });
  try {
    sessionStorage.setItem(storageKey, JSON.stringify({ fingerprint, key }));
  } catch {}
  return key;
}

function clearIdempotencyKey(path, method, body) {
  const storageKey = idempotencyStorageKey(path, method, body);
  idempotencyMemory.delete(storageKey);
  try { sessionStorage.removeItem(storageKey); } catch {}
}

function showReconnectBanner(visible) {
  let banner = document.getElementById('pzxReconnectBanner');
  if (visible && !banner) {
    banner = document.createElement('div');
    banner.id = 'pzxReconnectBanner';
    banner.textContent = 'Reconnecting…';
    banner.setAttribute('role', 'status');
    banner.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:9999;padding:9px 14px;border-radius:8px;background:#172033;color:#fff;font-size:13px;box-shadow:0 4px 16px rgba(0,0,0,.2)';
    document.body.append(banner);
  } else if (!visible && banner) {
    banner.remove();
  }
}

async function boundedFetch(url, options, retrySafe) {
  let reconnectTimer = setTimeout(() => showReconnectBanner(true), 3000);
  try {
    try {
      return await fetch(url, options);
    } catch (error) {
      if (!retrySafe) throw error;
      await new Promise((resolve) => setTimeout(resolve, 350));
      return await fetch(url, options);
    }
  } finally {
    clearTimeout(reconnectTimer);
    showReconnectBanner(false);
  }
}

async function api(path, opt = {}) {
  if (!BASE || BASE.includes('YOUR-DOMAIN')) throw new Error('Set API_BASE_URL in js/config.js');
  const method = (opt.method || 'GET').toUpperCase();
  const h = { 'Content-Type': 'application/json', ...(opt.headers || {}) };
  const t = localStorage.getItem(KEY);
  if (t && t !== 'cookie-session') h.Authorization = `Bearer ${t}`;
  const csrf = document.cookie.split('; ').find(x => x.startsWith('csrf_token='))?.split('=').slice(1).join('=');
  if (csrf && !['GET', 'HEAD', 'OPTIONS'].includes(method)) h['X-CSRF-Token'] = decodeURIComponent(csrf);

  const customIdempotencyKey = Boolean(h['Idempotency-Key']);
  let idempotencyKey = h['Idempotency-Key'] || getIdempotencyKey(path, method, opt.body);
  if (idempotencyKey) h['Idempotency-Key'] = idempotencyKey;
  const retrySafe = ['GET', 'HEAD', 'OPTIONS'].includes(method) || Boolean(idempotencyKey);
  const options = { ...opt, method, headers: h, credentials: 'include' };

  let r = await boundedFetch(BASE + path, options, retrySafe);
  if (r.status === 401 && !path.startsWith('/api/session/') &&
      !path.startsWith('/api/auth/login') && !path.startsWith('/api/auth/register')) {
    const csrfCookie = document.cookie.split('; ').find(x => x.startsWith('csrf_token='))?.split('=').slice(1).join('=');
    const refreshHeaders = { 'Content-Type': 'application/json' };
    if (csrfCookie) refreshHeaders['X-CSRF-Token'] = decodeURIComponent(csrfCookie);
    const refreshed = await fetch(BASE + '/api/session/refresh', {
      method: 'POST',
      headers: refreshHeaders,
      credentials: 'include',
      body: '{}'
    });
    if (refreshed.ok) {
      localStorage.removeItem(KEY);
      delete h.Authorization;
      if (idempotencyKey && !customIdempotencyKey) {
        clearIdempotencyKey(path, method, opt.body);
        delete h['Idempotency-Key'];
        idempotencyKey = getIdempotencyKey(path, method, opt.body);
        if (idempotencyKey) h['Idempotency-Key'] = idempotencyKey;
      }
      r = await boundedFetch(BASE + path, options, retrySafe);
    }
  }

  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status >= 400 && r.status < 500) clearIdempotencyKey(path, method, opt.body);
    throw new Error(data.error || `HTTP ${r.status}`);
  }
  clearIdempotencyKey(path, method, opt.body);
  return data;
}

function message(id, s, error = false) {
  const e = document.getElementById(id);
  if (e) { e.textContent = s; e.className = error ? 'notice error' : 'notice'; }
}

function anon() {
  let x = localStorage.getItem('pzx_anon');
  if (!x) { x = crypto.randomUUID(); localStorage.setItem('pzx_anon', x); }
  return x;
}

async function track(event) {
  try {
    const ua = navigator.userAgent;
    const device = /ipad|tablet/i.test(ua) ? 'tablet' : /mobile|android|iphone/i.test(ua) ? 'mobile' : 'desktop';
    await api('/api/analytics/event', {
      method: 'POST',
      body: JSON.stringify({ event, page: location.pathname, anonymousId: anon(), deviceClass: device, countryCode: localStorage.getItem('pzx_country') || 'KE' })
    });
  } catch {}
}

async function logout() {
  try { if ((localStorage.getItem(KEY) || document.cookie.includes('refresh_token=')) && BASE) await api('/api/session/logout',{method:'POST',body:'{}'}); } catch {}
  localStorage.removeItem(KEY);
  location.href = 'index.html';
}

function requireAuthPage() {
  if (!localStorage.getItem(KEY)) location.replace('login.html');
}

document.addEventListener('DOMContentLoaded', () => {
  track('page_view');
  document.querySelectorAll('[data-logout]').forEach(button => button.addEventListener('click', logout));
});

async function refreshCookieSession(){const csrf=document.cookie.split('; ').find(x=>x.startsWith('csrf_token='))?.split('=').slice(1).join('=');if(!csrf)return false;const h={'Content-Type':'application/json','X-CSRF-Token':decodeURIComponent(csrf)};const r=await fetch(BASE+'/api/session/refresh',{method:'POST',headers:h,credentials:'include',body:'{}'});if(r.ok){localStorage.removeItem(KEY);return true;}return false;}
async function apiForm(path, form, opt={}) { if(!BASE||BASE.includes('YOUR-DOMAIN'))throw new Error('Set API_BASE_URL in js/config.js'); const h={...(opt.headers||{})};const method=(opt.method||'POST').toUpperCase();const idem=h['Idempotency-Key']||getIdempotencyKey(path,method,'multipart');if(idem)h['Idempotency-Key']=idem;const t=localStorage.getItem(KEY);if(t)h.Authorization=`Bearer ${t}`;const csrf=document.cookie.split('; ').find(x=>x.startsWith('csrf_token='))?.split('=').slice(1).join('=');if(csrf)h['X-CSRF-Token']=decodeURIComponent(csrf);let r=await boundedFetch(BASE+path,{...opt,method,body:form,headers:h,credentials:'include'},Boolean(idem));if(r.status===401&&!path.startsWith('/api/session/')&&await refreshCookieSession()){delete h.Authorization;r=await boundedFetch(BASE+path,{...opt,method,body:form,headers:h,credentials:'include'},Boolean(idem));}const d=await r.json().catch(()=>({}));if(!r.ok){if(r.status>=400&&r.status<500&&r.status!==401)clearIdempotencyKey(path,method,'multipart');throw new Error(d.error||`HTTP ${r.status}`);}clearIdempotencyKey(path,method,'multipart');return d;}
async function apiBlob(path,opt={}){if(!BASE||BASE.includes('YOUR-DOMAIN'))throw new Error('Set API_BASE_URL in js/config.js');const h={...(opt.headers||{})};const method=(opt.method||'GET').toUpperCase();const idem=h['Idempotency-Key']||getIdempotencyKey(path,method,opt.body);if(idem)h['Idempotency-Key']=idem;const t=localStorage.getItem(KEY);if(t)h.Authorization=`Bearer ${t}`;const csrf=document.cookie.split('; ').find(x=>x.startsWith('csrf_token='))?.split('=').slice(1).join('=');if(csrf&&['POST','PATCH','DELETE','PUT'].includes((opt.method||'GET').toUpperCase()))h['X-CSRF-Token']=decodeURIComponent(csrf);let r=await boundedFetch(BASE+path,{...opt,method,headers:h,credentials:'include'},['GET','HEAD','OPTIONS'].includes(method)||Boolean(idem));if(r.status===401&&!path.startsWith('/api/session/')&&await refreshCookieSession()){delete h.Authorization;r=await boundedFetch(BASE+path,{...opt,method,headers:h,credentials:'include'},['GET','HEAD','OPTIONS'].includes(method)||Boolean(idem));}if(!r.ok){const d=await r.json().catch(()=>({}));if(r.status>=400&&r.status<500&&r.status!==401)clearIdempotencyKey(path,method,opt.body);throw new Error(d.error||`HTTP ${r.status}`);}clearIdempotencyKey(path,method,opt.body);return r.blob();}

window.PZX = {
  api, apiForm, apiBlob, message, logout, track, requireAuthPage,
  getToken: () => localStorage.getItem(KEY) || (document.cookie.includes('csrf_token=') ? 'cookie-session' : null),
  setToken: x => { if (x) localStorage.setItem(KEY, x); else localStorage.removeItem(KEY); }
};
