document.getElementById('submit').addEventListener('click',async()=>{
  const token=new URLSearchParams(location.search).get('token')||'';
  try {
    const r=await PZX.api('/api/auth/reset-password',{method:'POST',body:JSON.stringify({token,password:document.getElementById('password').value})});
    PZX.message('message',r.message);
  } catch(e) { PZX.message('message',e.message,true); }
});
