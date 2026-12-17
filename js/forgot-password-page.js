document.getElementById('btn').addEventListener('click',async()=>{
  try {
    const r=await PZX.api('/api/auth/forgot-password',{method:'POST',body:JSON.stringify({email:document.getElementById('email').value})});
    PZX.message('message',r.message);
  } catch(e) { PZX.message('message',e.message,true); }
});
