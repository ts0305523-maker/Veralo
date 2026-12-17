(async()=>{
  const token=new URLSearchParams(location.search).get('token')||'';
  try {
    const r=await PZX.api('/api/auth/verify-email',{method:'POST',body:JSON.stringify({token})});
    document.getElementById('message').textContent=r.message;
  } catch(e) { document.getElementById('message').textContent=e.message; }
})();
