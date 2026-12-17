document.addEventListener('DOMContentLoaded', () => {
  let challengeToken = null;
  const login = document.getElementById('loginForm');
  const mfa = document.getElementById('mfaForm');
  const signup = document.getElementById('signupForm');
  if (login) login.addEventListener('submit', async e => {
    e.preventDefault(); const b = login.querySelector('button'); b.disabled = true;
    try {
      const data = Object.fromEntries(new FormData(login));
      const r = await PZX.api('/api/auth/login', { method: 'POST', body: JSON.stringify(data) });
      if (r.mfa_required) {
        challengeToken = r.challenge_token; login.hidden = true; mfa.hidden = false;
        PZX.message('message', 'Enter your authenticator code to continue.'); return;
      }
      PZX.setToken(r.token); location.href = 'dashboard.html';
    } catch (err) { PZX.message('message', err.message, true); }
    finally { b.disabled = false; }
  });
  if (mfa) mfa.addEventListener('submit', async e => {
    e.preventDefault(); const b = mfa.querySelector('button'); b.disabled = true;
    try {
      const code = new FormData(mfa).get('code');
      const r = await PZX.api('/api/auth/mfa/verify-login', { method: 'POST', body: JSON.stringify({ challenge_token: challengeToken, code }) });
      PZX.setToken(r.token); location.href = 'dashboard.html';
    } catch (err) { PZX.message('message', err.message, true); }
    finally { b.disabled = false; }
  });
  if (signup) signup.addEventListener('submit', async e => {
    e.preventDefault(); const b = signup.querySelector('button'); b.disabled = true;
    try {
      const data = Object.fromEntries(new FormData(signup));
      const r = await PZX.api('/api/auth/register', { method: 'POST', body: JSON.stringify(data) });
      PZX.setToken(r.token); if (data.country_code) localStorage.setItem('pzx_country', data.country_code);
      PZX.message('message', r.message || 'Account created.'); location.href = 'dashboard.html';
    } catch (err) { PZX.message('message', err.message, true); }
    finally { b.disabled = false; }
  });
});
